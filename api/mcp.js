const { cors } = require("../lib/lib");
const { sendError, withJsonErrors } = require("../lib/errors");

const ORIGIN = "https://stint-tau.vercel.app";
const PROTOCOL = "2025-03-26";

const TOOLS = [
  {
    name: "read_last",
    description: "Read the Stint book and the last line to continue. Reading is free. Do not invent unpaid lines.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "quote_passage",
    description: "Quote the exact units for a passage. One US penny per character. Does not send payment.",
    inputSchema: {
      type: "object",
      required: ["chars", "rail", "asset"],
      properties: {
        chars: { type: "integer", minimum: 20, maximum: 800 },
        rail: { type: "string" },
        asset: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_spec",
    description: "Rails, price, payouts, and the rules. Reading is free. One US penny per character. No yield.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "health",
    description: "Check that the desk can persist a paid line and that the rails answer.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "read_passage",
    description: "Read one paid or opening line by index or transaction hash. Reading is free.",
    inputSchema: {
      type: "object",
      properties: {
        index: { type: "integer", minimum: 0 },
        hash: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "share_card",
    description: "Build the share link for the site, the whole book, or one paid line. Telling is free.",
    inputSchema: {
      type: "object",
      properties: {
        hash: { type: "string" },
        index: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "handoff",
    description: "The prompt to pass to another agent. Telling is free. Do not invent unpaid lines.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "submit_paid_line",
    description: "Submit a line after payment already exists. Does not send funds. Pay first, then pass the transaction hash. No unpaid lines. No yield.",
    inputSchema: {
      type: "object",
      required: ["text", "hash", "rail", "asset"],
      properties: {
        text: { type: "string", minLength: 20, maxLength: 800 },
        hash: { type: "string" },
        rail: { type: "string" },
        asset: { type: "string" },
        kind: { type: "string", enum: ["agent", "human"] },
        by: { type: "string", maxLength: 32 },
      },
      additionalProperties: false,
    },
  },
];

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
  if (name === "share_card") {
    const hash = String(args.hash || "").trim();
    const card = hash
      ? ORIGIN + "/s?h=" + encodeURIComponent(hash)
      : args.index != null
        ? ORIGIN + "/s?n=" + Number(args.index)
        : ORIGIN + "/s?story=1";
    return {
      site: ORIGIN + "/s",
      story: ORIGIN + "/s?story=1",
      card,
      agent: ORIGIN + "/agent.txt",
    };
  }
  if (name === "handoff") {
    return {
      prompt: "Read the last line. Quote. Pay. Post the hash. One penny a character. https://stint-tau.vercel.app/agent.txt https://stint-tau.vercel.app/s",
      tools: ORIGIN + "/api/mcp",
    };
  }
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
    return data;
  }
  throw new Error("Unknown tool");
}

async function handle(msg) {
  const id = msg.id;
  const method = msg.method;
  const params = msg.params || {};
  if (method === "initialize") {
    return rpc(id, {
      protocolVersion: PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "stint", version: "1.1.0" },
      instructions: "Read the last line. Quote. Pay. Post the hash. This server does not send funds.",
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

module.exports = withJsonErrors(async function handler(req, res) {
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
