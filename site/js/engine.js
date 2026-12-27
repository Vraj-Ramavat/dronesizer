// DroneSizer sizing engine. Pure functions, no DOM: the page, the agent actions, the
// action bridge and the MCP endpoint all call this one module, so every answer comes
// from the same rules.
//
// Two ways to get propulsion numbers:
//  - "measured": a motor and prop from MOTORS, read from the maker's published test
//    table and interpolated between its rows.
//  - "estimate": any other motor, from its KV and prop size, using thrust and power
//    coefficients fitted on the same published tables (CALIBRATION).
// Everything else (battery mass, flight time, ESC size) is a stated rule of thumb.

import { MOTORS, CALIBRATION } from "./catalog.js";

const G = 9.80665;
const CELL_NOMINAL_V = { lipo: 3.7, liion: 3.6 };
const SPECIFIC_ENERGY_WH_PER_KG = { lipo: 160, liion: 220 };
const ESC_SIZES_A = [10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 100, 120, 150, 200];
const MIXED_FLIGHT_FACTOR = { low: 0.7, high: 0.85 };

/** Round to a number of decimals. */
function r(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Air density from altitude (ISA pressure) and temperature, kg/m3. */
export function airDensity(altitudeM = 0, tempC = 25) {
  const p = 101325 * (1 - 2.25577e-5 * altitudeM) ** 5.25588;
  return p / (287.05 * (tempC + 273.15));
}

/** One catalog entry by id, or null. */
export function findMotor(id) {
  return MOTORS.find((m) => m.id === id) || null;
}

/** The ids the agent may pass, for schema enums. */
export function motorIds() {
  return MOTORS.map((m) => m.id);
}

/** Short public summary of each tested motor and prop, filtered. */
export function listMotors(filter = {}) {
  const out = [];
  for (const m of MOTORS) {
    const d = m.prop.diameter_in;
    if (filter.min_prop_in && d < filter.min_prop_in) continue;
    if (filter.max_prop_in && d > filter.max_prop_in) continue;
    if (filter.cells && m.test_cells !== filter.cells) continue;
    if (filter.made_in_india && !m.made_in_india) continue;
    const top = maxRow(m);
    out.push({
      id: m.id,
      motor: `${m.brand} ${m.model}`,
      kv: m.kv,
      motor_mass_g: m.motor_mass_g,
      integrated_esc: m.integrated_esc,
      prop: m.prop.name,
      prop_diameter_in: d,
      prop_pitch_in: m.prop.pitch_in,
      test_cells: m.test_cells,
      test_voltage_v: m.test_voltage_v,
      max_thrust_g: r(top.thrust_g),
      current_at_max_a: r(top.current_a, 1),
      peak_current_rating_a: m.peak_current_a,
      made_in_india: m.made_in_india,
      test_rows: m.rows.length,
      source_url: m.source_url,
    });
  }
  return { count: out.length, motors: out, note: "Max thrust is the top row of the maker's own test table, at its test voltage. Prices are not included." };
}

function maxRow(m) {
  return m.rows.reduce((a, row) => (row.thrust_g > a.thrust_g ? row : a), m.rows[0]);
}

/** Log-log interpolation of y over x between two points. */
function logInterp(x, x0, y0, x1, y1) {
  if (x0 <= 0 || y0 <= 0 || x1 <= 0 || y1 <= 0 || x0 === x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
  const k = Math.log(y1 / y0) / Math.log(x1 / x0);
  return y0 * (x / x0) ** k;
}

/**
 * Electric power, current and throttle for one motor at a thrust, from its test table,
 * at the table's own voltage and air. Returns null above the table's top row.
 */
function fromTable(m, thrustG) {
  const rows = m.rows;
  if (thrustG > rows[rows.length - 1].thrust_g * 1.0001) return null;
  let i = rows.findIndex((row) => row.thrust_g >= thrustG);
  if (i <= 0) {
    // Below the first row: power grows as thrust^1.5 (momentum theory).
    const a = rows[0];
    const s = (thrustG / a.thrust_g) ** 1.5;
    return { power_w: a.power_w * s, throttle_pct: a.throttle_pct * Math.sqrt(thrustG / a.thrust_g), extrapolated: true };
  }
  const a = rows[i - 1];
  const b = rows[i];
  const t = (thrustG - a.thrust_g) / (b.thrust_g - a.thrust_g || 1);
  return {
    power_w: logInterp(thrustG, a.thrust_g, a.power_w, b.thrust_g, b.power_w),
    throttle_pct: a.throttle_pct + t * (b.throttle_pct - a.throttle_pct),
    extrapolated: false,
  };
}

function propCoefficients(pitchIn, diameterIn, blades) {
  const pd = pitchIn / diameterIn;
  const c = CALIBRATION;
  const extra = (blades || 2) - 2;
  return {
    pd,
    ct: Math.max(0.03, c.ct.a + c.ct.b * pd + c.ct.c_per_extra_blade * extra),
    cpe: Math.max(0.01, c.cp_electric.a + c.cp_electric.b * pd + c.cp_electric.c_per_extra_blade * extra),
  };
}

/**
 * Builds a propulsion model for one motor+prop: hover(thrust) and max at a voltage and
 * air density. Measured entries use the table; custom ones use the calibrated model.
 */
function propulsion(spec, packVoltageLoaded, rho, warnings, assumptions) {
  const rhoRatio = rho / CALIBRATION.rho_test;
  if (spec.measured) {
    const m = spec.motor;
    const vRatio = packVoltageLoaded / m.test_voltage_v;
    const top = maxRow(m);
    if (m.test_cells !== spec.cells) {
      warnings.push(`The ${m.brand} ${m.model} test was on ${m.test_cells}S, and you chose ${spec.cells}S. Max thrust and current are scaled from that test (thrust by voltage squared, power by voltage cubed), so treat them as estimates and check the maker's rating for ${spec.cells}S.`);
    }
    // At a lower voltage the same throttle spins the prop slower: rpm ~ V, thrust ~ V^2,
    // power ~ V^3. Thin air lowers thrust at the same rpm.
    let maxThrust = top.thrust_g * vRatio ** 2 * rhoRatio;
    let maxPower = top.power_w * vRatio ** 3 * rhoRatio;
    if (m.max_power_w && maxPower > m.max_power_w * 1.05) {
      const s = m.max_power_w / maxPower;
      maxPower = m.max_power_w;
      maxThrust *= s ** (2 / 3);
      warnings.push(`At ${spec.cells}S the ${m.model} would pass its ${m.max_power_w} W rating, so max thrust is limited to that power.`);
    }
    assumptions.push(`Propulsion for ${m.brand} ${m.model} with ${m.prop.name} is measured: interpolated between rows of the maker's test table (${m.rows.length} rows at ${m.test_voltage_v} V).`);
    return {
      basis: "measured",
      hover(thrustG) {
        // Hover power at the same thrust barely depends on voltage; thin air needs more
        // power for the same thrust (power ~ 1/sqrt(rho)).
        const atTable = fromTable(m, thrustG);
        if (!atTable) return null;
        const power = atTable.power_w / Math.sqrt(rhoRatio);
        const throttle = Math.min(100, atTable.throttle_pct / vRatio);
        return { power_w: power, throttle_pct: throttle, extrapolated: atTable.extrapolated };
      },
      max_thrust_g: maxThrust,
      max_power_w: maxPower,
      max_thrust_at_test_g: top.thrust_g,
      current_rating_a: m.peak_current_a,
    };
  }
  const c = propCoefficients(spec.pitch_in, spec.diameter_in, spec.blades);
  const D = spec.diameter_in * 0.0254;
  if (c.pd < CALIBRATION.pitch_ratio_range[0] - 0.05 || c.pd > CALIBRATION.pitch_ratio_range[1] + 0.05) {
    warnings.push(`A pitch-to-diameter ratio of ${r(c.pd, 2)} is outside the ${CALIBRATION.pitch_ratio_range[0]}-${CALIBRATION.pitch_ratio_range[1]} range the model was fitted on, so this estimate is less reliable.`);
  }
  // Loaded rpm at full throttle: KV x voltage x load factor fitted on the tests.
  let nMax = (spec.kv * packVoltageLoaded * CALIBRATION.load_factor) / 60;
  let maxPower = c.cpe * rho * nMax ** 3 * D ** 5;
  if (spec.max_current_a) {
    const limit = spec.max_current_a * packVoltageLoaded;
    if (maxPower > limit) {
      nMax *= (limit / maxPower) ** (1 / 3);
      maxPower = limit;
      warnings.push(`At full throttle this prop would need more than the motor's ${spec.max_current_a} A rating, so the model caps it there. The prop may be too big for this motor on ${spec.cells}S.`);
    }
  } else {
    warnings.push("No current rating was given for the custom motor, so the model cannot tell whether the prop overloads it. Add max_current_a from the motor's spec sheet.");
  }
  const maxThrust = (c.ct * rho * nMax ** 2 * D ** 4 * 1000) / G;
  assumptions.push(`Propulsion for the custom motor is an estimate: thrust and power coefficients fitted on ${CALIBRATION.fitted_on} published tests (median error ${r(CALIBRATION.median_error_ct * 100)}% on thrust and ${r(CALIBRATION.median_error_cp * 100)}% on power, worst ${r(CALIBRATION.max_error_ct * 100)}% and ${r(CALIBRATION.max_error_cp * 100)}%), and a full-throttle speed of ${CALIBRATION.load_factor} x KV x voltage. An untested motor and prop can be further off.`);
  return {
    basis: "estimate",
    hover(thrustG) {
      const T = (thrustG * G) / 1000;
      const n = Math.sqrt(T / (c.ct * rho * D ** 4));
      if (n > nMax) return null;
      const power = c.cpe * rho * n ** 3 * D ** 5;
      return { power_w: power, throttle_pct: Math.min(100, (100 * n) / nMax), extrapolated: false };
    },
    max_thrust_g: maxThrust,
    max_power_w: maxPower,
    max_thrust_at_test_g: null,
    current_rating_a: spec.max_current_a || null,
  };
}

function propMassEstimate(diameterIn) {
  return 0.11 * diameterIn * diameterIn;
}

/** Smallest common ESC size with 25% headroom over a current. */
export function escSizeFor(currentA) {
  const need = currentA * 1.25;
  return ESC_SIZES_A.find((s) => s >= need) || Math.ceil(need / 10) * 10;
}

/** Largest prop that fits a symmetric frame, from the gap between adjacent motors. */
export function maxPropForFrame(wheelbaseMm, motorCount) {
  const adjacent = wheelbaseMm * Math.sin(Math.PI / motorCount);
  return { adjacent_motor_gap_mm: r(adjacent), max_prop_in: r((adjacent * 0.9) / 25.4, 1) };
}

/** Fills defaults and checks the input. Returns {ok:false, reason, field} or {ok:true, spec}. */
function normalize(input) {
  const i = { ...input };
  const chemistry = i.chemistry || "lipo";
  if (!CELL_NOMINAL_V[chemistry]) return { ok: false, reason: "chemistry must be lipo or liion.", field: "chemistry" };
  const n = i.motor_count;
  if (!Number.isInteger(n) || n < 3 || n > 16) return { ok: false, reason: "motor_count must be a whole number from 3 to 16.", field: "motor_count" };
  if (!(i.frame_mass_g > 0)) return { ok: false, reason: "frame_mass_g is needed: the frame with flight controller, GPS, receiver and wiring, without motors, props, ESCs and battery.", field: "frame_mass_g" };
  let spec;
  if (i.motor_id && i.motor_id !== "custom") {
    const m = findMotor(i.motor_id);
    if (!m) return { ok: false, reason: `Unknown motor_id ${i.motor_id}. Call list_motors for the ids, or use "custom".`, field: "motor_id" };
    spec = {
      measured: true,
      motor: m,
      cells: i.cells || m.test_cells,
      diameter_in: m.prop.diameter_in,
      label: `${m.brand} ${m.model} + ${m.prop.name}`,
      motor_mass_g: m.motor_mass_g,
      integrated_esc: m.integrated_esc,
    };
  } else {
    const need = ["custom_kv", "custom_motor_mass_g", "custom_prop_diameter_in", "custom_prop_pitch_in"];
    for (const f of need) {
      if (!(i[f] > 0)) return { ok: false, reason: `For a custom motor, ${need.join(", ")} are needed. Missing: ${f}.`, field: f };
    }
    if (!(i.cells > 0)) return { ok: false, reason: "cells is needed for a custom motor.", field: "cells" };
    spec = {
      measured: false,
      cells: i.cells,
      kv: i.custom_kv,
      diameter_in: i.custom_prop_diameter_in,
      pitch_in: i.custom_prop_pitch_in,
      blades: i.custom_prop_blades || 2,
      max_current_a: i.custom_max_current_a || null,
      label: `Custom ${i.custom_kv}KV motor + ${i.custom_prop_diameter_in}x${i.custom_prop_pitch_in} prop`,
      motor_mass_g: i.custom_motor_mass_g,
      integrated_esc: false,
    };
  }
  if (!(spec.cells >= 1 && spec.cells <= 14)) return { ok: false, reason: "cells must be from 1 to 14.", field: "cells" };
  if (!(i.battery_mah >= 100)) return { ok: false, reason: "battery_mah is needed (100 or more).", field: "battery_mah" };
  return { ok: true, spec, chemistry, i };
}

/**
 * Full check of one build. Every number says whether it is measured or estimated, and
 * the result lists its warnings and assumptions.
 */
export function checkBuild(input) {
  const norm = normalize(input);
  if (!norm.ok) return norm;
  const { spec, chemistry, i } = norm;
  const warnings = [];
  const assumptions = [];
  const n = i.motor_count;
  const rho = airDensity(i.altitude_m || 0, i.temp_c ?? 25);
  const vNominal = spec.cells * CELL_NOMINAL_V[chemistry];
  const wh = (i.battery_mah / 1000) * vNominal;
  const usable = i.usable_fraction || 0.8;

  const batteryMass = i.battery_mass_g || (wh / SPECIFIC_ENERGY_WH_PER_KG[chemistry]) * 1000;
  if (!i.battery_mass_g) assumptions.push(`Battery mass is estimated at ${SPECIFIC_ENERGY_WH_PER_KG[chemistry]} Wh/kg for ${chemistry === "lipo" ? "LiPo" : "Li-ion"}. Enter the real pack mass for a better answer.`);
  const propMass = i.prop_mass_g ?? propMassEstimate(spec.diameter_in);
  if (i.prop_mass_g === undefined) assumptions.push(`Prop mass is estimated at ${r(propMass)} g each from its diameter.`);

  // ESC current is sized after the max current is known; first pass uses the mass given
  // or an estimate of 0.6 g per amp.
  const pre = propulsion(spec, vNominal, rho, [], []);
  const maxCurrentPre = pre.max_power_w / vNominal;
  const escRecommended = escSizeFor(maxCurrentPre);
  const escMass = spec.integrated_esc ? 0 : (i.esc_mass_g ?? Math.max(6, 0.6 * (i.esc_current_a || escRecommended)));
  if (!spec.integrated_esc && i.esc_mass_g === undefined) assumptions.push(`ESC mass is estimated at ${r(escMass)} g each (0.6 g per amp of rating).`);

  const masses = {
    frame_and_electronics_g: r(i.frame_mass_g),
    motors_g: r(spec.motor_mass_g * n),
    props_g: r(propMass * n),
    escs_g: r(escMass * n),
    battery_g: r(batteryMass),
    payload_g: r(i.payload_g || 0),
  };
  const auw = Object.values(masses).reduce((a, b) => a + (b || 0), 0);

  const prop = propulsion(spec, vNominal, rho, warnings, assumptions);
  const hoverThrust = auw / n;
  const hover = prop.hover(hoverThrust);
  const avionicsW = i.avionics_power_w ?? (spec.diameter_in <= 7 ? 5 : 10);
  if (i.avionics_power_w === undefined) assumptions.push(`Flight controller, receiver, GPS and video draw ${avionicsW} W. Set avionics_power_w for cameras, companion computers or lights.`);
  const maxThrustTotal = prop.max_thrust_g * n;
  const twr = maxThrustTotal / auw;
  const maxCurrentPerMotor = prop.max_power_w / vNominal;
  const maxCurrentTotal = maxCurrentPerMotor * n + avionicsW / vNominal;

  const result = {
    ok: true,
    build: {
      propulsion: spec.label,
      motor_count: n,
      cells: spec.cells,
      chemistry,
      battery_mah: i.battery_mah,
      pack_nominal_v: r(vNominal, 1),
      pack_energy_wh: r(wh, 1),
      air_density_kg_m3: r(rho, 3),
    },
    basis: prop.basis,
    masses_g: masses,
    all_up_weight_g: r(auw),
    thrust: {
      max_total_g: r(maxThrustTotal),
      max_per_motor_g: r(prop.max_thrust_g),
      max_per_motor_at_test_voltage_g: r(prop.max_thrust_at_test_g),
      thrust_to_weight: r(twr, 2),
      hover_thrust_per_motor_g: r(hoverThrust),
    },
    hover: null,
    flight_time_min: null,
    current: {
      max_per_motor_a: r(maxCurrentPerMotor, 1),
      max_total_a: r(maxCurrentTotal, 1),
    },
    esc: {
      recommended_a: escSizeFor(maxCurrentPerMotor),
      given_a: i.esc_current_a || null,
      integrated: spec.integrated_esc,
    },
    battery: {
      capacity_ah: r(i.battery_mah / 1000, 2),
      c_rating_given: i.battery_c || null,
      c_needed_at_full_throttle: r(maxCurrentTotal / (i.battery_mah / 1000), 1),
    },
    frame: null,
    verdict: null,
    warnings,
    assumptions,
    source: spec.measured ? { url: spec.motor.source_url, title: spec.motor.source_title, accessed: spec.motor.accessed } : null,
  };

  if (!hover) {
    warnings.push(`Each motor would need ${r(hoverThrust)} g to hover, more than this setup can make${spec.measured ? " in its test table" : ""}. It cannot fly at this weight.`);
  } else {
    const hoverPowerTotal = hover.power_w * n + avionicsW;
    const hoverCurrent = hoverPowerTotal / vNominal;
    const hoverMin = ((wh * usable) / hoverPowerTotal) * 60;
    result.hover = {
      throttle_pct: r(hover.throttle_pct),
      power_per_motor_w: r(hover.power_w, 1),
      current_per_motor_a: r(hover.power_w / vNominal, 1),
      total_power_w: r(hoverPowerTotal),
      total_current_a: r(hoverCurrent, 1),
      efficiency_g_per_w: r((hoverThrust * n) / (hover.power_w * n), 2),
    };
    result.flight_time_min = {
      hover: r(hoverMin, 1),
      mixed_flying_estimate: [r(hoverMin * MIXED_FLIGHT_FACTOR.low, 1), r(hoverMin * MIXED_FLIGHT_FACTOR.high, 1)],
      usable_fraction: usable,
    };
    assumptions.push(`Flight time uses ${r(usable * 100)}% of the pack's energy at its nominal ${r(vNominal, 1)} V. Hover time is the best case; mixed flying is taken as ${MIXED_FLIGHT_FACTOR.low * 100}-${MIXED_FLIGHT_FACTOR.high * 100}% of it.`);
    if (hover.throttle_pct > 70) warnings.push(`Hover throttle is about ${r(hover.throttle_pct)}%, which leaves little control margin. Aim for 40-60%.`);
    if (hover.throttle_pct < 25) warnings.push(`Hover throttle is only about ${r(hover.throttle_pct)}%. The motors are oversized for this weight unless you want a racer; a bigger battery or lighter motors may fly longer.`);
    if (hover.extrapolated) warnings.push("Hover thrust is below the first row of the test table, so hover power is extrapolated.");
    if (hoverCurrent / (i.battery_mah / 1000) > 3 && chemistry === "liion") warnings.push("Hover current is above 3C, which most Li-ion packs can't hold for long. LiPo or a bigger pack suits this better.");
  }

  // Thrust-to-weight.
  if (twr < 1.5) warnings.push(`Thrust-to-weight is ${r(twr, 2)}:1. Below 1.5:1 a multirotor can't climb or hold position in wind safely.`);
  else if (twr < 2) warnings.push(`Thrust-to-weight is ${r(twr, 2)}:1. 2:1 is the usual minimum for stable control; heavy-lift builds sometimes accept 1.7-2 with careful tuning.`);
  if (spec.diameter_in <= 7 && twr < 4) warnings.push("For an FPV quad on props of 7 inches or less, 4:1 or more is normal for freestyle.");

  // ESC.
  if (!spec.integrated_esc && i.esc_current_a) {
    if (i.esc_current_a < maxCurrentPerMotor) warnings.push(`The ${i.esc_current_a} A ESC is below the ${r(maxCurrentPerMotor, 1)} A each motor can draw at full throttle. Use ${result.esc.recommended_a} A or more.`);
    else if (i.esc_current_a < maxCurrentPerMotor * 1.2) warnings.push(`The ${i.esc_current_a} A ESC has less than 20% headroom over ${r(maxCurrentPerMotor, 1)} A. ${result.esc.recommended_a} A is safer.`);
  }
  if (prop.current_rating_a && maxCurrentPerMotor > prop.current_rating_a * 1.02) {
    warnings.push(`Full throttle draws about ${r(maxCurrentPerMotor, 1)} A per motor, over its ${prop.current_rating_a} A rating. Keep full-throttle bursts short or use a smaller prop.`);
  }

  // Battery current.
  if (i.battery_c) {
    const available = (i.battery_mah / 1000) * i.battery_c;
    const ratio = maxCurrentTotal / available;
    result.battery.max_continuous_a = r(available);
    if (ratio > 1) warnings.push(`Full throttle draws ${r(maxCurrentTotal)} A, more than the pack's ${r(available)} A (${i.battery_c}C) rating. Voltage will sag hard; use a higher C rating or bigger pack.`);
    else if (ratio > 0.8) warnings.push(`Full throttle uses ${r(ratio * 100)}% of the pack's rated ${r(available)} A. C ratings are often optimistic, so leave more margin.`);
  } else {
    assumptions.push(`No C rating was given. The pack must supply about ${r(maxCurrentTotal)} A at full throttle, which is ${r(result.battery.c_needed_at_full_throttle, 1)}C for this capacity.`);
  }

  // Frame fit.
  if (i.frame_wheelbase_mm) {
    const fit = maxPropForFrame(i.frame_wheelbase_mm, n);
    result.frame = { wheelbase_mm: i.frame_wheelbase_mm, ...fit, prop_in: spec.diameter_in, fits: spec.diameter_in <= fit.max_prop_in };
    if (!result.frame.fits) warnings.push(`A ${spec.diameter_in} inch prop does not fit a ${i.frame_wheelbase_mm} mm ${n}-motor frame: adjacent motors are ${fit.adjacent_motor_gap_mm} mm apart, so ${fit.max_prop_in} inch is the largest with 10% clearance.`);
  }

  result.verdict = verdict(result, twr, hover);
  return result;
}

function verdict(result, twr, hover) {
  if (!hover || twr < 1.5) return { status: "fail", summary: "This build can't fly safely as specified." };
  const serious = result.warnings.some((w) => /more than the pack|below the .* A each motor|does not fit|over its .* A rating/.test(w));
  if (serious || twr < 2 || hover.throttle_pct > 70) return { status: "warn", summary: `It can hover for about ${result.flight_time_min.hover} minutes, but fix the warnings before you build it.` };
  return { status: "ok", summary: `It can hover for about ${result.flight_time_min.hover} minutes at ${result.thrust.thrust_to_weight}:1 thrust-to-weight.` };
}

/**
 * Searches the tested motors and a range of battery sizes for builds that meet a
 * minimum thrust-to-weight, and ranks them by hover time.
 */
export function suggestBuilds(input) {
  const i = { ...input };
  const n = i.motor_count || 4;
  if (!Number.isInteger(n) || n < 3 || n > 16) return { ok: false, reason: "motor_count must be a whole number from 3 to 16.", field: "motor_count" };
  if (!(i.frame_mass_g > 0)) return { ok: false, reason: "frame_mass_g is needed: the frame with flight controller, GPS, receiver and wiring, without motors, props, ESCs and battery.", field: "frame_mass_g" };
  const minTwr = i.min_thrust_to_weight || 2;
  const chemistry = i.chemistry || "lipo";
  let maxProp = i.max_prop_in || 99;
  if (i.frame_wheelbase_mm) maxProp = Math.min(maxProp, maxPropForFrame(i.frame_wheelbase_mm, n).max_prop_in);
  const capacities = [];
  for (let c = 450; c <= 60000; c *= 1.08) capacities.push(Math.round(c / 50) * 50);
  const results = [];
  let skipped = 0;
  for (const m of MOTORS) {
    if (m.prop.diameter_in > maxProp || (i.min_prop_in && m.prop.diameter_in < i.min_prop_in)) continue;
    if (i.cells && m.test_cells !== i.cells) { skipped += 1; continue; }
    if (i.made_in_india && !m.made_in_india) continue;
    let best = null;
    for (const mah of capacities) {
      const res = checkBuild({ ...i, motor_id: m.id, motor_count: n, cells: m.test_cells, battery_mah: mah, chemistry, battery_mass_g: undefined, battery_c: undefined });
      if (!res.ok || !res.hover || res.thrust.max_total_g / res.all_up_weight_g < minTwr || res.hover.throttle_pct > 65) continue;
      if (!best || res.flight_time_min.hover > best.flight_time_min.hover) best = res;
    }
    if (!best) continue;
    results.push({
      motor_id: m.id,
      propulsion: best.build.propulsion,
      made_in_india: m.made_in_india,
      cells: best.build.cells,
      battery_mah: best.build.battery_mah,
      battery_c_needed: Math.ceil(best.battery.c_needed_at_full_throttle * 1.25),
      battery_mass_estimate_g: best.masses_g.battery_g,
      esc_a: best.esc.integrated ? "integrated" : best.esc.recommended_a,
      all_up_weight_g: best.all_up_weight_g,
      thrust_to_weight: best.thrust.thrust_to_weight,
      hover_throttle_pct: best.hover.throttle_pct,
      hover_min: best.flight_time_min.hover,
      mixed_flying_min: best.flight_time_min.mixed_flying_estimate,
      meets_target: i.target_flight_min ? best.flight_time_min.hover * MIXED_FLIGHT_FACTOR.low >= i.target_flight_min : null,
      source_url: m.source_url,
    });
  }
  results.sort((a, b) => b.hover_min - a.hover_min);
  const top = results.slice(0, i.limit || 5);
  return {
    ok: true,
    searched: { tested_motors: MOTORS.length, motor_count: n, cells: i.cells || "each motor's test voltage", max_prop_in: maxProp === 99 ? null : maxProp, min_thrust_to_weight: minTwr, battery_sizes: `${capacities[0]}-${capacities[capacities.length - 1]} mAh`, chemistry },
    builds: top,
    found: results.length,
    skipped_other_cell_counts: skipped,
    note: "Each build uses the battery size that gives the longest hover while keeping the thrust-to-weight target and hover throttle at 65% or less. Battery mass is estimated from energy, so check the real pack's weight with check_build. Only tested motors are searched.",
  };
}

/** How the numbers are made, for the method page and the agents. */
export function methodNotes() {
  return {
    measured: "For a motor and prop in the catalog, power and throttle at hover come from the maker's published test table, interpolated between the two nearest rows (power on a log-log scale). Max thrust is the table's top row, scaled to your pack's nominal voltage (thrust by voltage squared) and air density.",
    estimate: `For a custom motor, thrust T = CT x rho x n^2 x D^4 and electric power P = CPe x rho x n^3 x D^5, with CT and CPe fitted on ${CALIBRATION.fitted_on} published tests as straight lines in pitch/diameter (median error ${r(CALIBRATION.median_error_ct * 100)}% thrust, ${r(CALIBRATION.median_error_cp * 100)}% power; worst ${r(CALIBRATION.max_error_ct * 100)}% and ${r(CALIBRATION.max_error_cp * 100)}%). Full-throttle speed is ${CALIBRATION.load_factor} x KV x voltage, the median of the tests.`,
    flight_time: "Hover time = usable energy (80% of capacity x nominal voltage by default) / (hover power of all motors + avionics). Mixed flying is 70-85% of hover time.",
    battery: "Nominal 3.7 V per LiPo cell and 3.6 V per Li-ion cell. Mass, when not given, is estimated at 160 Wh/kg (LiPo) or 220 Wh/kg (Li-ion). The C rating check compares full-throttle current with capacity x C.",
    esc: "Recommended ESC rating is the next standard size above 1.25 x the full-throttle current per motor.",
    frame: "The largest prop is 90% of the gap between adjacent motors on a symmetric frame: wheelbase x sin(180 / motors).",
    air: "Air density comes from altitude (standard atmosphere) and temperature. Tests are taken as at 1.2 kg/m3. Thinner air lowers max thrust and raises hover power.",
    limits: "Coaxial layouts, frame drag, forward-flight power, wind, battery voltage sag and temperature limits are not modelled. Test tables are the makers' own and were copied from their pages on the date listed with each motor. Nothing here replaces a bench test.",
    calibration: CALIBRATION,
  };
}
