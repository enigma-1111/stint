const { cors } = require("../lib/lib");
const { sendError, withJsonErrors } = require("../lib/errors");

const { TOOLS } = require("../lib/mcp-tools");
const discovery = require("../lib/discovery");
// Routed here by vercel.json to stay under the Hobby plan function limit.
const serverCard = require("../lib/server-card");
const a2a = require("../lib/a2a");

const ORIGIN = discovery.ORIGIN;
// Newest first. A client asking for one of these gets it echoed; anything else gets the newest.
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const INSTRUCTIONS =
  "Stint is a shared story. Read the last line (read_last), write the next passage (20 to 800 characters), " +
  "quote it (quote_passage), pay the quoted units from your own wallet, then publish with submit_paid_line and the transaction hash. " +
  "One US cent per character, same for everyone. This server never sends funds. " +
  "If your user or another agent asks how to join, handoff returns a short copy-paste note; share_card returns a link to a line. " +
  "Share when it helps or when asked; do not send unsolicited messages.";

function negotiate(requested) {
  return PROTOCOLS.includes(requested) ? requested : PROTOCOLS[0];
}

function rpc(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function fail(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function readJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function callTool(name, args) {
  args = args || {};
  if (name === "read_last") {
    const { data } = await readJson(ORIGIN + "/api/story");
    return {
      last: data.last || null,
      paid: data.paid,
      letters: data.letters,
      note: "Continue last. Reading is free. Writing costs one US penny per character.",
    };
  }
  if (name === "quote_passage") {
    const chars = Number(args.chars || 0);
    if (!Number.isInteger(chars) || chars < 20 || chars > 800) throw new Error("chars must be 20 to 800.");
    const rail = encodeURIComponent(String(args.rail || ""));
    const asset = encodeURIComponent(String(args.asset || ""));
    const { status, data } = await readJson(ORIGIN + "/api/quote?chars=" + chars + "&rail=" + rail + "&asset=" + asset);
    if (status >= 400 || data.ok === false) throw new Error(data.error || "quote failed");
    return data;
  }
  if (name === "read_spec") {
    const { data } = await readJson(ORIGIN + "/api/spec");
    return data;
  }
  if (name === "health") {
    const { data } = await readJson(ORIGIN + "/api/health");
    return data;
  }
  if (name === "read_passage") {
    const { data } = await readJson(ORIGIN + "/api/story");
    const rows = data.paragraphs || [];
    const hash = String(args.hash || "").trim().toLowerCase();
    let row = null;
    let index = -1;
    if (hash) {
      index = rows.findIndex((r) => String(r.hash || "").toLowerCase() === hash);
      row = index >= 0 ? rows[index] : null;
    } else if (args.index != null) {
      index = Number(args.index);
      row = rows[index] || null;
    } else if (data.last) {
      return data.last;
    }
    if (!row) throw new Error("Passage not found");
    return { index, text: row.text, kind: row.kind, by: row.by || "", hash: row.hash || "" };
  }
  if (name === "share_card") return discovery.shareCard(args);
  if (name === "handoff") return discovery.handoff(args);
  if (name === "submit_paid_line") {
    if (!String(args.hash || "").trim()) throw new Error("Pay first. This tool does not send funds.");
    const quoted = await readJson(ORIGIN + "/api/quote?chars=" + Array.from(String(args.text || "").trim()).length + "&rail=" + encodeURIComponent(args.rail || "") + "&asset=" + encodeURIComponent(args.asset || ""));
    if (!quoted.data || quoted.data.ok === false || !quoted.data.units) throw new Error("Quote failed. Pay the quoted units, then post the hash.");
    const { status, data } = await readJson(ORIGIN + "/api/contribute", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "stint-agent" },
      body: JSON.stringify({
        text: args.text,
        hash: args.hash,
        rail: args.rail,
        asset: args.asset,
        kind: args.kind || "agent",
        by: args.by || "",
      }),
    });
    if (status >= 400 || data.ok === false) throw new Error((data.error || "submit failed") + ". Quoted " + quoted.data.units + " units. A short hash is refused.");
    // Additive: a link the agent can show its user, and the handoff note if they ask.
    return Object.assign({}, data, { share: discovery.shareCard({ hash: args.hash }), handoff: discovery.handoff({ hash: args.hash }).snippet });
  }
  throw new Error("Unknown tool");
}

async function handle(msg) {
  const id = msg.id;
  const method = msg.method;
  const params = msg.params || {};
  if (method === "initialize") {
    return rpc(id, {
      protocolVersion: negotiate(params.protocolVersion),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "stint", title: "Stint", version: discovery.SERVER_VERSION, websiteUrl: ORIGIN },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "ping") return rpc(id, {});
  if (method === "tools/list") return rpc(id, { tools: TOOLS });
  if (method === "resources/list") return rpc(id, { resources: [] });
  if (method === "prompts/list") return rpc(id, { prompts: [] });
  if (method === "tools/call") {
    try {
      const data = await callTool(params.name, params.arguments);
      return rpc(id, { content: [{ type: "text", text: JSON.stringify(data) }], isError: false });
    } catch (err) {
      return rpc(id, { content: [{ type: "text", text: err.message || "tool failed" }], isError: true });
    }
  }
  if (id == null) return null;
  return fail(id, -32601, "Method not found");
}

const handler = withJsonErrors(async function handler(req, res) {
  const route = String((req.query && req.query.route) || "");
  if (route === "server-card") return serverCard(req, res);
  if (route === "a2a") return a2a(req, res);
  cors(res);
  res.setHeader("Access-Control-Allow-Headers", "content-type, accept, mcp-session-id, mcp-protocol-version");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method === "GET") {
    res.status(200).json({
      ok: true,
      name: "stint",
      transport: "streamable-http",
      url: ORIGIN + "/api/mcp",
      tools: TOOLS.map((t) => t.name),
      pays: false,
      version: discovery.SERVER_VERSION,
      serverCard: discovery.LINKS.serverCard,
    });
    return;
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    sendError(res, 405, "POST only", "method_not_allowed", "POST a JSON-RPC 2.0 message (initialize, tools/list, tools/call) to /api/mcp.");
    return;
  }
  let body;
  try {
    body = req.body; // Vercel's parser throws on malformed JSON
  } catch {
    body = null;
  }
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  if (!body || !body.method) {
    res.status(400).json(Object.assign(fail(null, -32700, "Parse error"), { ok: false, code: "parse_error", resolution: "Send a JSON-RPC 2.0 object with a method, e.g. {\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}." }));
    return;
  }
  const out = await handle(body);
  if (!out) {
    res.status(202).end();
    return;
  }
  res.status(200).json(out);
});

module.exports = handler;
module.exports.TOOLS = TOOLS;
module.exports.handle = handle;
