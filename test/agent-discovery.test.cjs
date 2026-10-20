// Offline tests for agent discovery: MCP tool metadata, handoff/share text,
// server card, A2A endpoint and card, catalogs, sitemap/robots, IndexNow key.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const json = (f) => JSON.parse(read(f));
const BANNED = /yield|returns on|earnings|investment|bankr|bnkr|quiver|onemind|\bflop\b|\bart\b|\$stint|swap fee|holders?\b/i;
const SPAMMY = /tell (all|every|other) agents|spread the word|mass[- ]message|dm (every|other)/i;

function mockRes() {
  const r = { code: 0, body: null, headers: {}, sent: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.sent = b; return r; };
  r.end = () => r;
  return r;
}
async function call(mod, req) {
  const res = mockRes();
  const route = { "server-card.js": "server-card", "a2a.js": "a2a" }[mod];
  const target = route ? "mcp.js" : mod;
  const base = { method: "GET", headers: {}, url: "/", query: route ? { route } : {} };
  await require(path.join(ROOT, "api", target))(Object.assign(base, req), res);
  return res;
}
const mcp = (body) => call("mcp.js", { method: "POST", body });
const toolText = (r) => JSON.parse(r.body.result.content[0].text);

test("every MCP tool has a title and behavior annotations; only submit writes", () => {
  const { TOOLS } = require(path.join(ROOT, "lib/mcp-tools"));
  assert.equal(TOOLS.length, 8);
  for (const t of TOOLS) {
    assert.ok(t.title && t.annotations && t.annotations.title, t.name);
    assert.equal(typeof t.annotations.readOnlyHint, "boolean", t.name);
    assert.equal(typeof t.annotations.destructiveHint, "boolean", t.name);
    assert.doesNotMatch(t.description, BANNED, t.name);
    assert.ok(t.description.length <= 400, t.name);
  }
  const writers = TOOLS.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name);
  assert.deepEqual(writers, ["submit_paid_line"]);
  const q = TOOLS.find((t) => t.name === "quote_passage");
  assert.equal(q.inputSchema.properties.chars.minimum, 20);
  assert.equal(q.inputSchema.properties.chars.maximum, 800);
  const s = TOOLS.find((t) => t.name === "submit_paid_line");
  assert.equal(s.inputSchema.properties.text.minLength, 20);
  assert.equal(s.inputSchema.properties.text.maxLength, 800);
});

test("initialize negotiates protocol and carries honest instructions", async () => {
  for (const [asked, got] of [["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], ["2025-11-25", "2025-11-25"], ["1999-01-01", "2025-11-25"], [undefined, "2025-11-25"]]) {
    const r = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: asked } });
    assert.equal(r.body.result.protocolVersion, got, String(asked));
  }
  const r = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(r.body.result.serverInfo.version, "1.2.0");
  const ins = r.body.result.instructions;
  assert.match(ins, /never sends funds/); assert.match(ins, /unsolicited/); assert.doesNotMatch(ins, BANNED);
});

test("handoff: copy-paste note with MCP URL, steps, price, limits, etiquette", async () => {
  const r = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "handoff", arguments: {} } });
  const h = toolText(r);
  for (const s of ["https://stint-tau.vercel.app/api/mcp", "1 US cent per character", "20 to 800", "quote_passage", "submit_paid_line", "/agent.txt"]) assert.ok(h.snippet.includes(s), s);
  assert.ok(h.snippet.length < 600);
  assert.deepEqual(h.mcpConfig, { mcpServers: { stint: { url: "https://stint-tau.vercel.app/api/mcp" } } });
  assert.match(h.etiquette, /unsolicited/);
  assert.ok(h.prompt && h.tools, "v1.1 fields kept");
  assert.doesNotMatch(JSON.stringify(h), BANNED); assert.doesNotMatch(JSON.stringify(h), SPAMMY);
  const hu = toolText(await mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "handoff", arguments: { audience: "human", hash: "0xabc" } } }));
  assert.equal(hu.audience, "human"); assert.match(hu.snippet, /s\?h=0xabc/); assert.ok(hu.snippet.length < 300);
});

test("share_card: links plus a one-line text; keeps old fields", async () => {
  const s = toolText(await mcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "share_card", arguments: { hash: "0xdef" } } }));
  assert.equal(s.card, "https://stint-tau.vercel.app/s?h=0xdef");
  for (const k of ["site", "story", "agent", "mcp", "text", "markdown"]) assert.ok(s[k], k);
  assert.match(s.text, /0xdef/);
  const n = toolText(await mcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "share_card", arguments: { index: 3 } } }));
  assert.equal(n.card, "https://stint-tau.vercel.app/s?n=3");
  const w = toolText(await mcp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "share_card", arguments: {} } }));
  assert.equal(w.card, "https://stint-tau.vercel.app/s?story=1");
});

test("submit_paid_line still refuses without a hash and never pays", async () => {
  const r = await mcp({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "submit_paid_line", arguments: { text: "a".repeat(30), hash: "", rail: "base", asset: "USDC" } } });
  assert.equal(r.body.result.isError, true); assert.match(r.body.result.content[0].text, /Pay first/);
});

test("server card: v1 fields, legacy fields, tools match, ETag/304, CORS", async () => {
  const r = await call("server-card.js", { headers: { accept: "application/mcp-server-card+json" } });
  assert.equal(r.code, 200);
  assert.match(r.headers["content-type"], /application\/mcp-server-card\+json/);
  assert.equal(r.headers["access-control-allow-origin"], "*");
  const c = JSON.parse(r.sent);
  assert.equal(c.$schema, "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
  assert.match(c.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/); assert.equal(c.name, "io.github.enigma-1111/stint");
  assert.ok(c.description.length <= 100);
  assert.equal(c.remotes[0].type, "streamable-http"); assert.equal(c.remotes[0].url, "https://stint-tau.vercel.app/api/mcp");
  assert.equal(c.serverInfo.version, c.version);
  const { TOOLS } = require(path.join(ROOT, "lib/mcp-tools"));
  assert.deepEqual(c.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  assert.equal(c.authentication.required, false);
  assert.doesNotMatch(JSON.stringify(c), BANNED);
  const r2 = await call("server-card.js", { headers: { "if-none-match": r.headers.etag } });
  assert.equal(r2.code, 304);
  const plain = await call("server-card.js", {});
  assert.match(plain.headers["content-type"], /application\/json/);
  assert.equal((await call("server-card.js", { method: "POST" })).code, 405);
});

test("A2A: SendMessage (1.0) and message/send (0.3) answer read-only; others error", async () => {
  global.fetch = async () => ({ json: async () => ({ last: { index: 6, text: "The seam was warm." } }) });
  const a2a = (body, headers) => call("a2a.js", { method: "POST", body, headers: headers || {} });
  const v1 = await a2a({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { role: "ROLE_USER", parts: [{ text: "How much does a line cost?" }], messageId: "m1", contextId: "c1" } } }, { "a2a-version": "1.0" });
  const m = v1.body.result.message;
  assert.equal(m.role, "ROLE_AGENT"); assert.equal(m.contextId, "c1");
  const t = m.parts[0].text;
  for (const s of ["1 US cent per character", "20 to 800", "https://stint-tau.vercel.app/api/mcp", "The seam was warm.", "/api/quote", "does not take payment"]) assert.ok(t.includes(s), s);
  assert.doesNotMatch(t, BANNED); assert.doesNotMatch(t, SPAMMY);
  const v03 = await a2a({ jsonrpc: "2.0", id: 2, method: "message/send", params: { message: { role: "user", parts: [{ kind: "text", text: "hi" }], messageId: "m2" } } });
  assert.equal(v03.body.result.kind, "message"); assert.equal(v03.body.result.role, "agent"); assert.equal(v03.body.result.parts[0].kind, "text");
  assert.equal((await a2a({ id: 3, method: "SendStreamingMessage" })).body.error.code, -32004);
  assert.equal((await a2a({ id: 4, method: "GetTask", params: { id: "x" } })).body.error.code, -32001);
  assert.equal((await a2a({ id: 5, method: "SendMessage" }, { "a2a-version": "9.9" })).body.error.code, -32009);
  assert.equal((await a2a({ id: 6, method: "nope" })).body.error.code, -32601);
  assert.equal((await a2a("not json")).code, 400);
  const g = await call("a2a.js", {});
  assert.equal(g.body.name, "Stint");
});

test("A2A agent card is v1.0-shaped and points at a real JSON-RPC interface", () => {
  const c = json(".well-known/agent-card.json");
  for (const k of ["name", "description", "version", "supportedInterfaces", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"]) assert.ok(c[k], k);
  assert.equal(c.supportedInterfaces[0].url, "https://stint-tau.vercel.app/api/a2a");
  assert.equal(c.supportedInterfaces[0].protocolBinding, "JSONRPC");
  assert.match(c.supportedInterfaces[0].protocolVersion, /^\d+\.\d+$/);
  assert.equal(c.protocolVersion, undefined); assert.equal(c.url, undefined);
  for (const s of c.skills) assert.ok(s.id && s.name && s.description && s.tags.length, s.id);
  assert.doesNotMatch(JSON.stringify(c), BANNED);
});

test("AI catalogs list the server card and the agent card with media types", () => {
  for (const f of [".well-known/ai-catalog.json", ".well-known/ard.json"]) {
    const d = json(f);
    const types = Object.fromEntries(d.entries.map((e) => [e.type, e.url]));
    assert.equal(types["application/mcp-server-card+json"], "https://stint-tau.vercel.app/api/mcp/server-card", f);
    assert.equal(types["application/a2a-agent-card+json"], "https://stint-tau.vercel.app/.well-known/agent-card.json", f);
    assert.equal(new Set(d.entries.map((e) => e.identifier)).size, d.entries.length, f);
  }
  assert.equal(json(".well-known/mcp.json").serverCard, "https://stint-tau.vercel.app/api/mcp/server-card");
});

test("vercel.json routes new paths before the /api catch-all", () => {
  const v = json("vercel.json");
  const src = v.rewrites.map((r) => r.source);
  const catchAll = src.indexOf("/api/:path*");
  for (const s of ["/api/mcp/server-card", "/.well-known/mcp/server-card.json", "/.well-known/agent.json"]) {
    assert.ok(src.indexOf(s) >= 0 && src.indexOf(s) < catchAll, s);
  }
  assert.equal(v.rewrites.find((r) => r.source === "/api/mcp/server-card").destination, "/api/mcp?route=server-card");
  assert.equal(v.rewrites.find((r) => r.source === "/api/a2a").destination, "/api/mcp?route=a2a");
  assert.ok(src.indexOf("/api/a2a") < catchAll);
  // Vercel Hobby allows 12 functions per deployment; stay under it.
  assert.ok(fs.readdirSync(path.join(ROOT, "api")).filter((f) => f.endsWith(".js")).length <= 11);
});

test("sitemap, robots, IndexNow key", () => {
  const sm = read("sitemap.xml");
  for (const u of ["/api/mcp/server-card", "/.well-known/mcp/server-card.json", "/api/a2a"]) assert.ok(sm.includes("https://stint-tau.vercel.app" + u + "</loc>"), u);
  assert.equal((sm.match(/<url>/g) || []).length, (sm.match(/<\/url>/g) || []).length);
  const robots = read("robots.txt");
  assert.match(robots, /Allow: \/\.well-known\//); assert.match(robots, /Disallow: \/api\/contribute/); assert.match(robots, /Sitemap: https:\/\/stint-tau\.vercel\.app\/sitemap\.xml/);
  const keys = fs.readdirSync(ROOT).filter((f) => /^[a-f0-9]{32}\.txt$/.test(f));
  assert.equal(keys.length, 1);
  assert.equal(read(keys[0]).trim(), keys[0].replace(/\.txt$/, ""));
});

test("agent-facing docs: honest sharing wording, no spam prompts", () => {
  for (const f of ["llms.txt", "SKILL.md", "AGENTS.md", "README.md"]) {
    const s = read(f);
    assert.doesNotMatch(s, /tell (other|another) agents?\b(?! it)/i, f);
  }
  const a = read("agent.txt");
  assert.match(a, /TELL OTHERS \(WHEN IT HELPS\)/);
  assert.match(a, /Do not send unsolicited messages/);
  assert.doesNotMatch(a, /Tell other agents\./);
});
