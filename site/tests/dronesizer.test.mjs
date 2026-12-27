// DroneSizer tests: the engine against the makers' own test rows, the MCP server, and the
// site's actions through the real browser runtime with a scripted model (no LLM calls).
// Run from the site folder: node --test "tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { buildToolTable, dispatchToolCall, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { ScriptedModel } from "./scripted_model.mjs";
import { MOTORS, CALIBRATION } from "../js/catalog.js";
import { checkBuild, suggestBuilds, listMotors, airDensity, escSizeFor, maxPropForFrame } from "../js/engine.js";
import { handleBody } from "../js/mcp-core.js";

const NETWORK_NAME = "drone_build_planner";
const BASE = "http://localhost:8080";
const CALL_BUDGET = 16000;

globalThis.document = StubDocument.fromHtml(await readFile(new URL("../index.html", import.meta.url), "utf8"), `${BASE}/`);
globalThis.Option = StubOption;
const { registerActions } = await import("../site-actions.js");
const { AssistantMount } = await import("../site.js");

const RD = "reflexdrive-rd5008-kv340-p18x6.1";
const base = { motor_id: RD, motor_count: 4, cells: 6, battery_mah: 22000, battery_mass_g: 2900, frame_mass_g: 2500, payload_g: 1000, prop_mass_g: 30, esc_mass_g: 25, avionics_power_w: 10 };

// ---------- Engine ----------

test("every catalog motor has a source, sorted rows and positive values", () => {
  assert.ok(MOTORS.length >= 15);
  for (const m of MOTORS) {
    assert.match(m.source_url, /^https:\/\//, m.id);
    assert.ok(m.rows.length >= 5, m.id);
    for (let i = 1; i < m.rows.length; i += 1) assert.ok(m.rows[i].thrust_g >= m.rows[i - 1].thrust_g, m.id);
    for (const r of m.rows) assert.ok(r.current_a > 0 && r.power_w > 0 && r.thrust_g > 0, m.id);
  }
});

test("hover power equals the maker's row when hover thrust lands on a row", () => {
  // Pick the P18x6.1 row at 1836.01 g, 201.1 W. Make the all-up weight 4 x 1836.01 g at
  // the test air density and test voltage cells (6S at 3.7 V scales throttle, not power).
  const row = MOTORS.find((m) => m.id === RD).rows.find((r) => r.thrust_g === 1836.01);
  const fixed = 4 * (135 + 30 + 25) + 2900 + 1000;
  // altitude chosen so density is 1.2 kg/m3 at 25 C, so no air correction applies.
  let alt = 0;
  while (airDensity(alt, 25) > 1.2) alt += 1;
  const res = checkBuild({ ...base, frame_mass_g: 4 * row.thrust_g - fixed, temp_c: 25, altitude_m: alt });
  assert.ok(Math.abs(res.hover.power_per_motor_w - row.power_w) / row.power_w < 0.01, `${res.hover.power_per_motor_w} vs ${row.power_w}`);
});

test("weights add up and flight time follows energy / power", () => {
  const res = checkBuild(base);
  const sum = Object.values(res.masses_g).reduce((a, b) => a + b, 0);
  assert.equal(res.all_up_weight_g, sum);
  assert.equal(res.all_up_weight_g, 2500 + 4 * 135 + 4 * 30 + 4 * 25 + 2900 + 1000);
  const wh = 22 * 6 * 3.7 * 0.8;
  assert.ok(Math.abs(res.flight_time_min.hover - (wh / res.hover.total_power_w) * 60) < 0.2);
  assert.equal(res.basis, "measured");
  assert.equal(res.source.url, "https://reflexdrive.in/product/rd5008-340kv/");
});

test("more payload means less flight time and lower thrust-to-weight", () => {
  const light = checkBuild(base);
  const heavy = checkBuild({ ...base, payload_g: 2500 });
  assert.ok(heavy.flight_time_min.hover < light.flight_time_min.hover);
  assert.ok(heavy.thrust.thrust_to_weight < light.thrust.thrust_to_weight);
});

test("a build too heavy to hover fails with a clear warning", () => {
  const res = checkBuild({ ...base, payload_g: 20000 });
  assert.equal(res.verdict.status, "fail");
  assert.equal(res.hover, null);
  assert.ok(res.warnings.some((w) => /cannot fly/.test(w)));
});

test("an undersized ESC, a weak battery and a prop that doesn't fit are flagged", () => {
  const res = checkBuild({ ...base, esc_current_a: 20, battery_c: 3, frame_wheelbase_mm: 600 });
  assert.ok(res.warnings.some((w) => /ESC is below/.test(w)));
  assert.ok(res.warnings.some((w) => /more than the pack/.test(w)));
  assert.ok(res.warnings.some((w) => /does not fit/.test(w)));
  assert.equal(res.verdict.status, "warn");
});

test("thin air lowers thrust and raises hover power", () => {
  const sea = checkBuild(base);
  const high = checkBuild({ ...base, altitude_m: 3500 });
  assert.ok(high.thrust.max_total_g < sea.thrust.max_total_g);
  assert.ok(high.hover.power_per_motor_w > sea.hover.power_per_motor_w);
});

test("the custom estimate lands near the measured result for the same motor", () => {
  const measured = checkBuild(base);
  const est = checkBuild({ ...base, motor_id: "custom", custom_kv: 340, custom_motor_mass_g: 135, custom_prop_diameter_in: 18, custom_prop_pitch_in: 6.1, custom_max_current_a: 30 });
  assert.equal(est.basis, "estimate");
  const err = Math.abs(est.hover.power_per_motor_w / measured.hover.power_per_motor_w - 1);
  assert.ok(err < 0.15, `hover power differs by ${err}`);
  assert.ok(CALIBRATION.median_error_ct < 0.1 && CALIBRATION.median_error_cp < 0.1);
});

test("missing inputs are refused with a reason and a field", () => {
  for (const [args, field] of [
    [{ ...base, motor_count: 2 }, "motor_count"],
    [{ ...base, frame_mass_g: 0 }, "frame_mass_g"],
    [{ ...base, motor_id: "nope" }, "motor_id"],
    [{ ...base, motor_id: "custom" }, "custom_kv"],
    [{ ...base, battery_mah: 0 }, "battery_mah"],
  ]) {
    const res = checkBuild(args);
    assert.equal(res.ok, false);
    assert.equal(res.field, field);
    assert.ok(res.reason.length > 10);
  }
});

test("ESC sizing and prop fit rules", () => {
  assert.equal(escSizeFor(22.4), 30);
  assert.equal(escSizeFor(32), 40);
  const quad = maxPropForFrame(750, 4);
  assert.equal(quad.adjacent_motor_gap_mm, 530);
  assert.ok(quad.max_prop_in > 18 && quad.max_prop_in < 19);
  assert.equal(maxPropForFrame(1000, 6).adjacent_motor_gap_mm, 500);
});

test("suggestions meet the target, fit the frame and are ranked by hover time", () => {
  const res = suggestBuilds({ frame_mass_g: 2500, payload_g: 1000, motor_count: 4, frame_wheelbase_mm: 750 });
  assert.ok(res.builds.length >= 3);
  for (let i = 0; i < res.builds.length; i += 1) {
    const b = res.builds[i];
    assert.ok(b.thrust_to_weight >= 1.995);
    assert.ok(MOTORS.find((m) => m.id === b.motor_id).prop.diameter_in <= res.searched.max_prop_in);
    if (i) assert.ok(b.hover_min <= res.builds[i - 1].hover_min);
  }
  const india = suggestBuilds({ frame_mass_g: 2500, payload_g: 1000, made_in_india: true });
  assert.ok(india.builds.every((b) => b.made_in_india));
});

test("list_motors filters by prop size", () => {
  const big = listMotors({ min_prop_in: 17 });
  assert.ok(big.motors.every((m) => m.prop_diameter_in >= 17));
  assert.ok(big.count < MOTORS.length);
});

// ---------- MCP ----------

test("MCP: initialize, list and call tools", () => {
  const init = handleBody({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.equal(handleBody({ jsonrpc: "2.0", method: "notifications/initialized" }).status, 202);
  const list = handleBody({ jsonrpc: "2.0", id: 2, method: "tools/list" }).body.result.tools;
  assert.deepEqual(list.map((t) => t.name), ["list_motors", "check_build", "suggest_builds", "get_method_notes"]);
  const call = handleBody(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "check_build", arguments: base } })).body.result;
  assert.equal(call.isError, false);
  assert.deepEqual(call.structuredContent, checkBuild(base));
  const bad = handleBody({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "check_build", arguments: { ...base, motor_count: 1.5 } } }).body.result;
  assert.equal(bad.isError, true);
  assert.equal(handleBody("{nope").status, 400);
  assert.equal(handleBody({ jsonrpc: "2.0", id: 5, method: "resources/list" }).body.error.code, -32601);
});

// ---------- Network and page actions through the runtime ----------

async function load() {
  const config = JSON.parse(await readFile(new URL(`../${NETWORK_NAME}.network.json`, import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  return { config, manifest, network: new AgentNetwork(config, NETWORK_NAME) };
}
async function registry() {
  const r = new ActionRegistry();
  await registerActions({ register: r.register.bind(r, { base: BASE, network: NETWORK_NAME }) });
  return r;
}
function context(loaded, reg, model) {
  return { network: loaded.network, manifest: loaded.manifest, actions: reg, baseOrigin: BASE, displayOrigin: new URL(BASE).host, trace: new TraceBus(), isTop: true, frontMan: loaded.network.findFrontMan(), history: [], llm: model, confirmWebsiteActions: async () => true };
}

test("network is valid and every agentTools action is registered as a local read or write", async () => {
  const loaded = await load();
  assert.deepEqual(validateNetwork(loaded.network).errors, []);
  assert.ok(!JSON.stringify(loaded.config).includes("demo_mode"));
  const reg = await registry();
  const names = reg.catalog({ base: BASE, network: NETWORK_NAME }).map((e) => e.name);
  for (const name of loaded.manifest.actions.agentTools) assert.ok(names.includes(name), name);
  for (const e of reg.catalog({ base: BASE, network: NETWORK_NAME })) assert.ok(["read", "write"].includes(e.effect), e.name);
  assert.ok(!AssistantMount.GREETING.includes("TODO"));
  assert.deepEqual(AssistantMount.DIALOGS, {});
});

test("the front agent offers the sizer, and the sizer checks a build through website_check_build, within the call budget", async (t) => {
  const loaded = await load();
  const reg = await registry();
  const front = await buildToolTable(context(loaded, reg, new ScriptedModel([])), loaded.network.getAgentSpec(loaded.network.findFrontMan()), [], null);
  assert.ok(front.toolByName.has("propulsion_sizer"));
  const model = new ScriptedModel([{ tool: "website_check_build", arguments: base }, { text: "It hovers for about 28 minutes." }]);
  const ctx = context(loaded, reg, model);
  const result = await runAgent(ctx, "propulsion_sizer", "Check my build", null, []);
  assert.ok(model.toolNames(0).includes("website_check_build"));
  const receipt = model.toolResults(1)[0];
  assert.equal(receipt.status, "succeeded");
  assert.equal(receipt.result.all_up_weight_g, checkBuild(base).all_up_weight_g);
  assert.match(result.text, /28 minutes/);
  const sent = model.calls[0];
  const size = sent.messages[0].content.length + JSON.stringify(sent.tools).length;
  t.diagnostic(`Each model call sends ${size} characters of prompt and tool definitions.`);
  assert.ok(size <= CALL_BUDGET, `${size} > ${CALL_BUDGET}`);
});

test("check_build leaves the page alone, and show_on_page then fills it", async () => {
  const loaded = await load();
  const reg = await registry();
  const ctx = context(loaded, reg, new ScriptedModel([]));
  const table = await buildToolTable(ctx, loaded.network.getAgentSpec(loaded.network.findFrontMan()), [], null);
  const sizer = await buildToolTable(ctx, loaded.network.getAgentSpec("propulsion_sizer"), [], null);
  const { App } = await import("../js/planner-page.js");
  const before = App.page.version;
  const noShow = await dispatchToolCall(ctx, table.toolByName.get("website_show_on_page"), { what: "search" });
  assert.equal(noShow.result.ok, false);
  await dispatchToolCall(ctx, sizer.toolByName.get("website_check_build"), base);
  assert.equal(App.page.version, before);
  const shown = await dispatchToolCall(ctx, table.toolByName.get("website_show_on_page"), { what: "build" });
  assert.equal(shown.status, "succeeded");
  assert.equal(shown.result.ok, true);
  assert.equal(App.page.version, before + 1);
  assert.deepEqual(App.page.lastCheck.input, base);
});
