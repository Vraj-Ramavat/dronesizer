// The planner page. One page object (App.page) that the page's own forms and the
// assistant's actions both call, so a build checked in the chat is the same as one
// checked with the form.
import { checkBuild, suggestBuilds, listMotors, methodNotes, motorIds } from "./engine.js";

const CHECK_FIELDS = [
  ["motor_id", "text"], ["motor_count", "int"], ["cells", "int"], ["chemistry", "text"],
  ["battery_mah", "num"], ["battery_c", "num"], ["battery_mass_g", "num"],
  ["frame_mass_g", "num"], ["payload_g", "num"], ["esc_current_a", "num"],
  ["frame_wheelbase_mm", "num"], ["altitude_m", "num"], ["avionics_power_w", "num"],
  ["custom_kv", "num"], ["custom_motor_mass_g", "num"], ["custom_prop_diameter_in", "num"],
  ["custom_prop_pitch_in", "num"], ["custom_max_current_a", "num"],
];
const SUGGEST_FIELDS = [
  ["frame_mass_g", "num"], ["payload_g", "num"], ["motor_count", "int"], ["cells", "int"],
  ["frame_wheelbase_mm", "num"], ["max_prop_in", "num"], ["min_thrust_to_weight", "num"],
  ["target_flight_min", "num"], ["chemistry", "text"], ["made_in_india", "bool"],
];

// The page renders only in a browser; under Node tests the page object keeps its state
// and results but leaves the DOM stand-in alone.
const HAS_DOM = typeof window !== "undefined" && typeof document !== "undefined";

/** Formats a number with thousands separators. */
function fmt(value, unit = "") {
  if (value === null || value === undefined) return "n/a";
  return `${Number(value).toLocaleString("en-IN")}${unit}`;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "href") node.href = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === "object" ? child : String(child));
  }
  return node;
}

export class PlannerPage {
  constructor() {
    this.version = 0;
    this.lastCheck = null;
    this.lastSuggest = null;
    this.pendingCheck = null;
    this.pendingSuggest = null;
  }

  /** The page's state as plain JSON: forms, latest results and the tested motors. */
  getState() {
    return JSON.parse(JSON.stringify({
      version: this.version,
      check_form: this.readForm("check-form", CHECK_FIELDS),
      latest_check: this.lastCheck,
      suggest_form: this.readForm("suggest-form", SUGGEST_FIELDS),
      latest_suggestion: this.lastSuggest ? { input: this.lastSuggest.input, builds: this.lastSuggest.result.builds } : null,
      tested_motor_count: motorIds().length,
    }));
  }

  /** Reads a form's filled fields into engine input names. */
  readForm(id, fields) {
    if (!HAS_DOM) return {};
    const form = typeof document !== "undefined" ? document.getElementById(id) : null;
    const out = {};
    if (!form) return out;
    for (const [name, kind] of fields) {
      const input = form.querySelector(`[name="${name}"]`);
      if (!input) continue;
      if (kind === "bool") {
        if (input.checked) out[name] = true;
        continue;
      }
      const raw = String(input.value ?? "").trim();
      if (raw === "") continue;
      if (kind === "text") out[name] = raw;
      else {
        const n = Number(raw);
        if (Number.isFinite(n)) out[name] = kind === "int" ? Math.round(n) : n;
      }
    }
    return out;
  }

  /** Writes engine inputs into a form, clearing fields not given. */
  writeForm(id, fields, values) {
    if (!HAS_DOM) return;
    const form = document.getElementById(id);
    if (!form) return;
    for (const [name, kind] of fields) {
      const input = form.querySelector(`[name="${name}"]`);
      if (!input) continue;
      if (kind === "bool") input.checked = Boolean(values[name]);
      else input.value = values[name] === undefined || values[name] === null ? "" : String(values[name]);
    }
    if (id === "check-form") this.toggleCustom();
  }

  /** Shows the custom motor fields only for the custom choice. */
  toggleCustom() {
    if (!HAS_DOM) return;
    const form = document.getElementById("check-form");
    const custom = document.getElementById("custom-motor");
    if (form && custom) custom.hidden = form.querySelector('[name="motor_id"]').value !== "custom";
  }

  /** Checks a build without touching the page, and keeps it for showLatest(). */
  previewCheck(input) {
    const result = checkBuild(input);
    if (result.ok) this.pendingCheck = input;
    return result;
  }

  /** Searches without touching the page, and keeps it for showLatest(). */
  previewSuggest(input) {
    const result = suggestBuilds(input);
    if (result.ok) this.pendingSuggest = input;
    return result;
  }

  /** Puts the latest previewed check or search on the page, filling its form. */
  showLatest(kind) {
    const input = kind === "search" ? this.pendingSuggest : this.pendingCheck;
    if (!input) {
      return { ok: false, reason: kind === "search" ? "No search to show yet. Call suggest_builds first." : "No build to show yet. Call check_build first." };
    }
    const out = kind === "search" ? this.suggest(input, { fillForm: true }) : this.check(input, { fillForm: true });
    return out.ok ? { ok: true, shown: kind, page_version: this.version, input } : out;
  }

  /** Checks a build, shows it on the page and keeps it as the latest result. */
  check(input, { fillForm = false } = {}) {
    const result = checkBuild(input);
    if (!result.ok) {
      this.renderError("check-result", result.reason);
      return result;
    }
    if (fillForm) this.writeForm("check-form", CHECK_FIELDS, input);
    this.version += 1;
    this.lastCheck = { input, result };
    this.renderCheck(result);
    return { ...result, page_version: this.version };
  }

  /** Searches for builds, shows them on the page and keeps them. */
  suggest(input, { fillForm = false } = {}) {
    const result = suggestBuilds(input);
    if (!result.ok) {
      this.renderError("suggest-result", result.reason);
      return result;
    }
    if (fillForm) this.writeForm("suggest-form", SUGGEST_FIELDS, input);
    this.version += 1;
    this.lastSuggest = { input, result };
    this.renderSuggest(result);
    return { ...result, page_version: this.version };
  }

  renderError(id, reason) {
    if (!HAS_DOM) return;
    const box = document.getElementById(id);
    if (!box) return;
    box.replaceChildren(el("p", { class: "result-error", role: "alert" }, reason));
  }

  renderCheck(res) {
    if (!HAS_DOM) return;
    const box = document.getElementById("check-result");
    if (!box) return;
    const v = res.verdict;
    const stat = (label, value, note) => el("div", { class: "stat" }, el("span", { class: "stat-label" }, label), el("span", { class: "stat-value" }, value), note ? el("span", { class: "stat-note" }, note) : null);
    const grid = el("div", { class: "stats" },
      stat("Hover time", res.flight_time_min ? `${res.flight_time_min.hover} min` : "can't hover", res.flight_time_min ? `mixed flying ${res.flight_time_min.mixed_flying_estimate[0]}-${res.flight_time_min.mixed_flying_estimate[1]} min` : null),
      stat("Thrust-to-weight", `${res.thrust.thrust_to_weight}:1`, `${fmt(res.thrust.max_total_g)} g max thrust`),
      stat("All-up weight", fmt(res.all_up_weight_g, " g"), `${fmt(res.thrust.hover_thrust_per_motor_g)} g per motor to hover`),
      stat("Hover throttle", res.hover ? `${res.hover.throttle_pct}%` : "n/a", res.hover ? `${res.hover.current_per_motor_a} A per motor` : null),
      stat("Max current", fmt(res.current.max_total_a, " A"), `${res.current.max_per_motor_a} A per motor`),
      stat("ESC", res.esc.integrated ? "built in" : `${res.esc.recommended_a} A`, "recommended size"),
    );
    const masses = el("table", { class: "mass-table" }, el("caption", {}, "Weight breakdown"),
      ...Object.entries(res.masses_g).map(([k, g]) => el("tr", {}, el("th", { scope: "row" }, k.replace(/_g$/, "").replaceAll("_", " ")), el("td", {}, fmt(g, " g")))),
      el("tr", { class: "total" }, el("th", { scope: "row" }, "all-up weight"), el("td", {}, fmt(res.all_up_weight_g, " g"))));
    const warn = res.warnings.length ? el("ul", { class: "warnings" }, ...res.warnings.map((w) => el("li", {}, w))) : el("p", { class: "ok-line" }, "No warnings.");
    const assume = el("details", { class: "assumptions" }, el("summary", {}, "Assumptions behind these numbers"), el("ul", {}, ...res.assumptions.map((a) => el("li", {}, a))));
    const basis = el("p", { class: `basis basis-${res.basis}` }, res.basis === "measured" ? "Measured: from the maker's test table. " : "Estimate: from KV and prop size, not a test. ",
      res.source ? el("a", { href: res.source.url, target: "_blank", rel: "noopener" }, "Test source") : null);
    box.replaceChildren(
      el("p", { class: `verdict verdict-${v.status}` }, v.summary),
      el("p", { class: "build-line" }, `${res.build.motor_count} x ${res.build.propulsion}, ${res.build.cells}S ${res.build.chemistry === "lipo" ? "LiPo" : "Li-ion"} ${fmt(res.build.battery_mah)} mAh`),
      basis, grid, el("h4", {}, "Warnings"), warn, masses, assume,
    );
  }

  renderSuggest(res) {
    if (!HAS_DOM) return;
    const box = document.getElementById("suggest-result");
    if (!box) return;
    if (!res.builds.length) {
      box.replaceChildren(el("p", { class: "result-error" }, "No tested motor meets these limits. Try a lower thrust-to-weight target, a lighter frame or payload, more motors, or a bigger prop limit."));
      return;
    }
    const head = el("tr", {}, ...["Motor and prop", "Battery", "ESC", "All-up weight", "T/W", "Hover", ""].map((h) => el("th", { scope: "col" }, h)));
    const rows = res.builds.map((b) => {
      const button = el("button", { type: "button", class: "small" }, "Check this build");
      button.addEventListener("click", () => {
        const base = this.lastSuggest ? this.lastSuggest.input : {};
        this.check({ motor_id: b.motor_id, motor_count: base.motor_count || 4, cells: b.cells, chemistry: base.chemistry || "lipo", battery_mah: b.battery_mah, frame_mass_g: base.frame_mass_g, payload_g: base.payload_g, frame_wheelbase_mm: base.frame_wheelbase_mm }, { fillForm: true });
        const target = document.getElementById("check");
        if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: "smooth" });
      });
      return el("tr", {},
        el("td", {}, b.propulsion, b.made_in_india ? el("span", { class: "tag" }, "Made in India") : null),
        el("td", {}, `${b.cells}S ${fmt(b.battery_mah)} mAh, ${b.battery_c_needed}C+`),
        el("td", {}, b.esc_a === "integrated" ? "built in" : `${b.esc_a} A`),
        el("td", {}, fmt(b.all_up_weight_g, " g")),
        el("td", {}, `${b.thrust_to_weight}:1`),
        el("td", {}, `${b.hover_min} min`),
        el("td", {}, button));
    });
    box.replaceChildren(
      el("p", { class: "build-line" }, `${res.found} of ${res.searched.tested_motors} tested setups meet the limits. Best ${res.builds.length}:`),
      el("div", { class: "table-wrap" }, el("table", { class: "suggest-table" }, el("thead", {}, head), el("tbody", {}, ...rows))),
      el("p", { class: "fine" }, res.note));
  }

  renderCatalog() {
    if (!HAS_DOM) return;
    const body = document.getElementById("catalog-body");
    if (!body) return;
    const list = listMotors().motors;
    body.replaceChildren(...list.map((m) => el("tr", {},
      el("td", {}, m.motor, m.made_in_india ? el("span", { class: "tag" }, "Made in India") : null),
      el("td", {}, m.prop),
      el("td", {}, `${m.test_cells}S`),
      el("td", {}, fmt(m.max_thrust_g, " g")),
      el("td", {}, `${m.current_at_max_a} A`),
      el("td", {}, fmt(m.motor_mass_g, " g")),
      el("td", {}, el("a", { href: m.source_url, target: "_blank", rel: "noopener" }, "source")))));
    const select = document.querySelector('#check-form [name="motor_id"]');
    if (select && select.options.length <= 1) {
      for (const m of list) select.append(el("option", { value: m.id }, `${m.motor} + ${m.prop} (${m.test_cells}S)`));
      select.append(el("option", { value: "custom" }, "Another motor (estimate from KV and prop)"));
    }
    const notes = methodNotes();
    const method = document.getElementById("method-list");
    if (method) {
      method.replaceChildren(...["measured", "estimate", "flight_time", "battery", "esc", "frame", "air", "limits"].map((k) => el("li", {}, el("strong", {}, `${k.replace("_", " ")}: `), notes[k])));
    }
  }

  /** Wires the page's own forms to the same methods the assistant calls. */
  mount() {
    this.renderCatalog();
    const checkForm = document.getElementById("check-form");
    checkForm?.querySelector('[name="motor_id"]').addEventListener("change", () => this.toggleCustom());
    checkForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.check(this.readForm("check-form", CHECK_FIELDS));
    });
    const suggestForm = document.getElementById("suggest-form");
    suggestForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      this.suggest(this.readForm("suggest-form", SUGGEST_FIELDS));
    });
    this.toggleCustom();
    const base = new URL("../", import.meta.url);
    const net = document.getElementById("network-url");
    const mcp = document.getElementById("mcp-url");
    if (net) net.textContent = new URL("drone_build_planner", base).href;
    if (mcp) mcp.textContent = new URL("api/mcp", base).href;
  }
}

export class App {
  static page = new PlannerPage();
}

if (HAS_DOM && document.getElementById("check-form")) {
  App.page.mount();
}
