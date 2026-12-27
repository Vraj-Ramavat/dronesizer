// Input schemas and descriptions shared by the page's actions, the action bridge and the
// MCP endpoint, so every caller sees the same tools. Only the JSON Schema keywords the
// agentic-web runtime accepts are used.
import { motorIds } from "./engine.js";

const num = (description, minimum, maximum) => ({ type: "number", minimum, maximum, description });
const int = (description, minimum, maximum) => ({ type: "integer", minimum, maximum, description });

export const CHECK_BUILD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["motor_id", "motor_count", "battery_mah", "frame_mass_g"],
  properties: {
    motor_id: { type: "string", enum: [...motorIds(), "custom"], description: "A tested motor+prop id from list_motors, or custom for any other motor (then give the custom_* fields)." },
    motor_count: int("Number of motors, such as 4 for a quad, 6 for a hexa, 8 for an octo.", 3, 16),
    cells: int("Battery cells in series, such as 6 for 6S. Defaults to the motor's test cells.", 1, 14),
    chemistry: { type: "string", enum: ["lipo", "liion"], description: "Battery chemistry. Default lipo." },
    battery_mah: num("Battery capacity in mAh.", 100, 100000),
    battery_c: num("Battery continuous C rating, if known.", 1, 200),
    battery_mass_g: num("Real battery mass in grams, if known. Otherwise estimated from its energy.", 1, 40000),
    frame_mass_g: num("Frame with flight controller, GPS, receiver, camera and wiring, in grams, without motors, props, ESCs and battery.", 1, 100000),
    payload_g: num("Payload in grams. Default 0.", 0, 100000),
    esc_current_a: num("ESC continuous rating in amps, if already chosen.", 1, 300),
    esc_mass_g: num("Mass of one ESC in grams, if known.", 0, 2000),
    prop_mass_g: num("Mass of one prop in grams, if known.", 0, 2000),
    usable_fraction: num("Share of the battery's energy to use, 0.5 to 0.95. Default 0.8.", 0.5, 0.95),
    avionics_power_w: num("Power drawn by everything except the motors, in watts. Default 5 W for props up to 7 inches, else 10 W.", 0, 2000),
    frame_wheelbase_mm: num("Motor-to-motor diagonal of the frame in mm, to check that the props fit.", 50, 3000),
    altitude_m: num("Flying altitude above sea level in metres. Default 0.", 0, 6000),
    temp_c: num("Air temperature in Celsius. Default 25.", -30, 55),
    custom_kv: num("Custom motor KV (rpm per volt).", 20, 5000),
    custom_motor_mass_g: num("Custom motor mass in grams.", 1, 3000),
    custom_prop_diameter_in: num("Custom prop diameter in inches.", 2, 40),
    custom_prop_pitch_in: num("Custom prop pitch in inches.", 1, 20),
    custom_prop_blades: int("Custom prop blade count. Default 2.", 2, 3),
    custom_max_current_a: num("Custom motor max current from its spec sheet, in amps.", 1, 300),
  },
};

export const SUGGEST_BUILDS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["frame_mass_g"],
  properties: {
    frame_mass_g: CHECK_BUILD_SCHEMA.properties.frame_mass_g,
    payload_g: CHECK_BUILD_SCHEMA.properties.payload_g,
    motor_count: int("Number of motors. Default 4.", 3, 16),
    cells: int("Only motors tested at this cell count, such as 6. Leave out to search all.", 1, 14),
    chemistry: CHECK_BUILD_SCHEMA.properties.chemistry,
    frame_wheelbase_mm: num("Frame motor-to-motor diagonal in mm. Limits prop size to what fits.", 50, 3000),
    max_prop_in: num("Largest prop in inches.", 2, 40),
    min_prop_in: num("Smallest prop in inches.", 2, 40),
    min_thrust_to_weight: num("Minimum thrust-to-weight ratio. Default 2.", 1.2, 15),
    target_flight_min: num("Flight time the visitor wants, in minutes, for the meets_target flag.", 1, 120),
    made_in_india: { type: "boolean", description: "Only motors made in India." },
    avionics_power_w: CHECK_BUILD_SCHEMA.properties.avionics_power_w,
    altitude_m: CHECK_BUILD_SCHEMA.properties.altitude_m,
    limit: int("How many builds to return. Default 5.", 1, 10),
  },
};

export const LIST_MOTORS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    min_prop_in: num("Smallest prop in inches.", 2, 40),
    max_prop_in: num("Largest prop in inches.", 2, 40),
    cells: int("Only tests at this cell count.", 1, 14),
    made_in_india: { type: "boolean", description: "Only motors made in India." },
  },
};

export const EMPTY_SCHEMA = { type: "object", additionalProperties: false, properties: {} };

export const DESCRIPTIONS = {
  list_motors: "List the tested motor and prop combinations: KV, motor mass, prop, test cells, max thrust and current from the maker's own test table, and a source link. Changes nothing. Call it to find motor_id values, or when the visitor asks which motors are covered.",
  check_build: "Check one multirotor build: all-up weight, max thrust, thrust-to-weight, hover throttle, power and current, flight time, ESC size, battery C rating, prop fit and warnings, each marked measured or estimate, with its assumptions and test source. Changes nothing on the page. Returns ok false with a reason when an input is missing.",
  suggest_builds: "Search the tested motors and battery sizes for builds that carry a frame and payload with a minimum thrust-to-weight, ranked by hover time, with battery capacity, C rating and ESC size. Changes nothing on the page.",
  get_method_notes: "Explain how the numbers are worked out, the formulas, the fitted coefficients and the limits of the model. Changes nothing. Call it when the visitor asks how accurate the numbers are or how they are calculated.",
};
