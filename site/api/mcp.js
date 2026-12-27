// Vercel serverless function: DroneSizer's public MCP endpoint at /api/mcp.
import { handleBody } from "../js/mcp-core.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

export default function handler(req, res) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    // Stateless server: no server-to-client stream to open.
    res.setHeader("Allow", "POST, OPTIONS");
    res.status(405).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST with a JSON-RPC message. This MCP server is stateless and read-only." } });
    return;
  }
  const { status, body } = handleBody(req.body ?? "");
  if (body === null) {
    res.status(status).end();
    return;
  }
  res.status(status).json(body);
}
