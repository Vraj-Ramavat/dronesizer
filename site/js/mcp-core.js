// A stateless, read-only MCP server (Streamable HTTP, JSON responses) over the sizing
// engine. api/mcp.js serves it; tests call handleRpc() directly.
import { listMotors, checkBuild, suggestBuilds, methodNotes } from "./engine.js";
import { CHECK_BUILD_SCHEMA, SUGGEST_BUILDS_SCHEMA, LIST_MOTORS_SCHEMA, EMPTY_SCHEMA, DESCRIPTIONS } from "./tool-schemas.js";

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "dronesizer", title: "DroneSizer drone build planner", version: "1.0.0" };

const TOOLS = {
  list_motors: { schema: LIST_MOTORS_SCHEMA, run: listMotors },
  check_build: { schema: CHECK_BUILD_SCHEMA, run: checkBuild },
  suggest_builds: { schema: SUGGEST_BUILDS_SCHEMA, run: suggestBuilds },
  get_method_notes: { schema: EMPTY_SCHEMA, run: () => methodNotes() },
};

/** Checks arguments against the small schema subset the tools use. */
export function validate(schema, args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  for (const key of Object.keys(args)) {
    if (!schema.properties[key]) return `unknown argument ${key}`;
  }
  for (const key of schema.required || []) {
    if (args[key] === undefined) return `missing required argument ${key}`;
  }
  for (const [key, value] of Object.entries(args)) {
    const p = schema.properties[key];
    if (p.type === "number" || p.type === "integer") {
      if (typeof value !== "number" || !Number.isFinite(value)) return `${key} must be a number`;
      if (p.type === "integer" && !Number.isInteger(value)) return `${key} must be a whole number`;
      if (p.minimum !== undefined && value < p.minimum) return `${key} must be at least ${p.minimum}`;
      if (p.maximum !== undefined && value > p.maximum) return `${key} must be at most ${p.maximum}`;
    } else if (p.type === "string") {
      if (typeof value !== "string") return `${key} must be a string`;
      if (p.enum && !p.enum.includes(value)) return `${key} must be one of the listed values`;
    } else if (p.type === "boolean" && typeof value !== "boolean") {
      return `${key} must be true or false`;
    }
  }
  return null;
}

function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function fail(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

/** Answers one JSON-RPC message, or returns null for a notification. */
export function handleRpc(msg) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id, -32600, "Invalid request");
  const isNotification = msg.id === undefined;
  if (isNotification) return null;
  const { id, method, params = {} } = msg;
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return ok(id, {
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER,
        instructions: "Read-only drone propulsion sizing. Call list_motors for motor_id values, check_build for one build, suggest_builds to search. Every result says whether it is measured from a maker's test table or an estimate.",
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: Object.entries(TOOLS).map(([name, t]) => ({
          name,
          description: DESCRIPTIONS[name],
          inputSchema: t.schema,
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const tool = TOOLS[params.name];
      if (!tool) return fail(id, -32602, `Unknown tool ${params.name}`);
      const args = params.arguments ?? {};
      const problem = validate(tool.schema, args);
      if (problem) return ok(id, { isError: true, content: [{ type: "text", text: `Invalid arguments: ${problem}` }] });
      const out = tool.run(args);
      return ok(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: out && out.ok === false });
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

/** Answers a POST body (one message or a batch). Returns {status, body}. */
export function handleBody(body) {
  let parsed = body;
  if (typeof body === "string") {
    try { parsed = JSON.parse(body); } catch { return { status: 400, body: fail(null, -32700, "Parse error") }; }
  }
  if (Array.isArray(parsed)) {
    const out = parsed.map(handleRpc).filter(Boolean);
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const one = handleRpc(parsed);
  return one ? { status: 200, body: one } : { status: 202, body: null };
}
