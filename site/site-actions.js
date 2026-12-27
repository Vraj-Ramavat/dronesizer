// Registers DroneSizer's operations with the agent runtime. agent-manifest.json loads this
// module through "actions.module"; the names in "actions.agentTools" become website_* tools.
// Every action wraps the page object or the shared engine, so the chat and the page's
// own forms follow one set of rules.
import { App } from "./js/planner-page.js";
import { listMotors, methodNotes } from "./js/engine.js";
import { CHECK_BUILD_SCHEMA, SUGGEST_BUILDS_SCHEMA, LIST_MOTORS_SCHEMA, EMPTY_SCHEMA, DESCRIPTIONS } from "./js/tool-schemas.js";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_planner_state",
      description: "Read what the page's two forms hold now and the latest build check and search shown on the page, with the page version. Changes nothing. Call it when the visitor refers to the build or results on the page.",
      effect: "read",
      inputSchema: EMPTY_SCHEMA,
      execute: () => App.page.getState(),
    });
    actions.register({
      name: "list_motors",
      description: DESCRIPTIONS.list_motors,
      effect: "read",
      inputSchema: LIST_MOTORS_SCHEMA,
      execute: (args) => listMotors(args),
    });
    actions.register({
      name: "check_build",
      description: DESCRIPTIONS.check_build,
      effect: "read",
      inputSchema: CHECK_BUILD_SCHEMA,
      execute: (args) => App.page.previewCheck(args),
    });
    actions.register({
      name: "suggest_builds",
      description: DESCRIPTIONS.suggest_builds,
      effect: "read",
      inputSchema: SUGGEST_BUILDS_SCHEMA,
      execute: (args) => App.page.previewSuggest(args),
    });
    actions.register({
      name: "get_method_notes",
      description: DESCRIPTIONS.get_method_notes,
      effect: "read",
      inputSchema: EMPTY_SCHEMA,
      execute: () => methodNotes(),
    });
    actions.register({
      name: "show_on_page",
      description: "Put the latest build from check_build, or the latest search from suggest_builds, on the page: it fills that form and shows the full result there, replacing what it held. Call it only when the visitor asks to see or keep it on the page.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["what"],
        properties: { what: { type: "string", enum: ["build", "search"], description: "build for the latest check_build, search for the latest suggest_builds." } },
      },
      execute: (args) => App.page.showLatest(args.what),
    });
  }
}

export const registerActions = SiteActions.registerActions;
