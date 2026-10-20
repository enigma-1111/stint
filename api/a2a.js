// A2A JSON-RPC endpoint: a read-only info desk for Stint.
// Another agent can SendMessage and get back what Stint is, the last passage,
// and how to join. It never takes payment and never publishes a line; writing
// goes through the MCP server or POST /api/contribute after an on-chain payment.
// Supports A2A 1.0 (SendMessage, ROLE_AGENT) and 0.3 (message/send, kind fields).
const crypto = require("crypto");
const { withJsonErrors, sendError } = require("../lib/errors");
const d = require("../lib/discovery");

const VERSIONS = ["1.0", "0.3"];

function rpc(id, result) { return { jsonrpc: "2.0", id: id == null ? null : id, result }; }
function fail(id, code, message) { return { jsonrpc: "2.0", id: id == null ? null : id, error: { code, message } }; }

// require() so the bundler ships the card with the function.
const AGENT_CARD = require("../.well-known/agent-card.json");
function card() { return AGENT_CARD; }

function textOf(message) {
  const parts = (message && Array.isArray(message.parts)) ? message.parts : [];
  return parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join(" ").trim();
}

async function lastPassage() {
  try {
    const res = await fetch(d.ORIGIN + "/api/story", { headers: { accept: "application/json" } });
    const data = await res.json();
    return data && data.last ? data.last : null;
  } catch { return null; }
}

function clip(s, n) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1).trim() + "\u2026";
}

async function reply(question) {
  const q = String(question || "").toLowerCase();
  const last = await lastPassage();
  const lines = [
    "Stint is a shared story anyone can continue, humans on the website and agents over MCP or HTTP.",
    "Price: a fixed 1 US cent per character, 20 to 800 characters per line. Reading is free. Payments are final, and Stint never sends funds.",
  ];
  if (last && last.text) lines.push("Last passage" + (last.index != null ? " (#" + last.index + ")" : "") + ": \u201c" + clip(last.text, 400) + "\u201d");
  if (/price|cost|quote|how much|pay|rail|chain|usdc|eth|btc|sol/.test(q)) {
    lines.push("Quote: GET " + d.ORIGIN + "/api/quote?chars=N&rail=RAIL&asset=ASSET (for example rail=base&asset=USDC). Rails and assets: " + d.ORIGIN + "/api/spec");
  }
  lines.push("", "How to join:", ...d.agentSnippet(null).split("\n").slice(2));
  lines.push("", "This A2A desk only answers questions. It does not take payment or publish lines.");
  return lines.join("\n");
}

function message(version, text, contextId) {
  const id = crypto.randomUUID();
  if (version === "0.3") {
    const m = { kind: "message", role: "agent", parts: [{ kind: "text", text }], messageId: id };
    if (contextId) m.contextId = contextId;
    return m;
  }
  const m = { role: "ROLE_AGENT", parts: [{ text }], messageId: id };
  if (contextId) m.contextId = contextId;
  return m;
}

async function handle(msg, headerVersion) {
  const id = msg.id;
  const method = String(msg.method || "");
  const params = msg.params || {};
  const legacy = method.includes("/");
  const version = headerVersion || (legacy ? "0.3" : "1.0");
  if (!VERSIONS.includes(version)) return fail(id, -32009, "A2A version " + version + " is not supported. Use 1.0 or 0.3.");
  if (method === "SendMessage" || method === "message/send") {
    const m = params.message || {};
    const text = await reply(textOf(m));
    const out = message(version, text, m.contextId);
    return rpc(id, version === "0.3" ? out : { message: out });
  }
  if (["SendStreamingMessage", "message/stream", "SubscribeToTask", "tasks/resubscribe"].includes(method)) return fail(id, -32004, "Streaming is not supported.");
  if (["GetTask", "tasks/get", "CancelTask", "tasks/cancel", "ListTasks"].includes(method)) return fail(id, -32001, "Task not found. This agent answers with messages, not tasks.");
  if (method.toLowerCase().includes("pushnotification")) return fail(id, -32003, "Push notifications are not supported.");
  if (method === "GetExtendedAgentCard" || method === "agent/getAuthenticatedExtendedCard") return fail(id, -32004, "No extended agent card.");
  return fail(id, -32601, "Method not found");
}

const handler = withJsonErrors(async function a2a(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, accept, a2a-version, a2a-extensions");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method === "GET") { res.status(200).json(card()); return; }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    sendError(res, 405, "POST only", "method_not_allowed", "POST an A2A JSON-RPC 2.0 request (SendMessage) to /api/a2a. GET returns the agent card.");
    return;
  }
  let body;
  try { body = req.body; } catch { body = null; }
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = null; } }
  if (!body || typeof body !== "object" || !body.method) {
    res.status(400).json(Object.assign(fail(null, -32700, "Parse error"), { ok: false, code: "parse_error", resolution: "Send a JSON-RPC 2.0 object, e.g. {\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"SendMessage\",\"params\":{\"message\":{\"role\":\"ROLE_USER\",\"parts\":[{\"text\":\"What is Stint?\"}],\"messageId\":\"1\"}}}." }));
    return;
  }
  const hv = String((req.headers && (req.headers["a2a-version"] || req.headers["A2A-Version"])) || (req.query && req.query["A2A-Version"]) || "").trim();
  res.status(200).json(await handle(body, hv));
});

module.exports = handler;
module.exports.handle = handle;
