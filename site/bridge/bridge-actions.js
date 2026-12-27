// The reads DroneSizer shares with every other agent site, through its action bridge.
// They return only public data and engine results (no page state, nothing about a
// visitor), so every origin may call them.
import { listMotors, methodNotes, suggestBuilds, checkBuild } from "../js/engine.js";
import { CHECK_BUILD_SCHEMA, SUGGEST_BUILDS_SCHEMA, LIST_MOTORS_SCHEMA, EMPTY_SCHEMA, DESCRIPTIONS } from "../js/tool-schemas.js";

class BridgeActions {
  static EVERY_SITE = ["*"];

  static registerActions(actions) {
    const shared = (name, inputSchema, execute) => actions.register({
      name,
      description: DESCRIPTIONS[name],
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema,
      execute,
    });
    shared("list_motors", LIST_MOTORS_SCHEMA, (args) => listMotors(args));
    shared("check_build", CHECK_BUILD_SCHEMA, (args) => checkBuild(args));
    shared("suggest_builds", SUGGEST_BUILDS_SCHEMA, (args) => suggestBuilds(args));
    shared("get_method_notes", EMPTY_SCHEMA, () => methodNotes());
  }
}

export const registerActions = BridgeActions.registerActions;
