// Offline tests for agent-readiness: JSON errors, /s redirect, OpenAPI coverage,
// Markdown negotiation middleware. No network: fetch is mocked where needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..");

function mockRes() {
  const r = { code: 0, body: null, headers: {}, sent: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.sent = b; return r; };
  r.end = () => r;
  return r;
}
function isStructured(body) {
  return body && body.ok === false && typeof body.error === "string" && typeof body.code === "string" && typeof body.resolution === "string";
}
async function call(mod, req) {
  const res = mockRes();
  await require(path.join(ROOT, "api", mod))(Object.assign({ method: "GET", headers: {}, url: "/" }, req), res);
  return res;
}

test("quote errors are structured and keep old fields", async () => {
  const a = await call("quote.js", { url: "/api/quote", query: {} });
  assert.equal(a.code, 400); assert.ok(isStructured(a.body)); assert.equal(a.body.code, "missing_chars");
  const b = await call("quote.js", { url: "/api/quote?chars=900", query: { chars: "900" } });
  assert.equal(b.code, 400); assert.ok(isStructured(b.body)); assert.equal(b.body.minChars, 20); assert.equal(b.body.maxChars, 800);
  assert.match(b.body.error, /20 to 800/);
  const ok = await call("quote.js", { url: "/api/quote?chars=100&rail=base&asset=USDC", query: { chars: "100", rail: "base", asset: "USDC" } });
  assert.equal(ok.code, 200); assert.equal(ok.body.units, "1000000"); assert.equal(ok.body.usd, 1);
});

test("contribute errors are structured", async () => {
  const m = await call("contribute.js", { method: "PUT" });
  assert.equal(m.code, 405); assert.ok(isStructured(m.body)); assert.equal(m.body.error, "POST only");
  const l = await call("contribute.js", { method: "POST", body: { text: "short", hash: "0x1" } });
  assert.equal(l.code, 400); assert.ok(isStructured(l.body)); assert.equal(l.body.code, "invalid_length");
  const h = await call("contribute.js", { method: "POST", body: { text: "a".repeat(40) } });
  assert.equal(h.code, 400); assert.ok(isStructured(h.body)); assert.equal(h.body.code, "missing_hash");
  delete process.env.GITHUB_TOKEN; delete process.env.GH_TOKEN;
  const s = await call("contribute.js", { method: "POST", body: { text: "a".repeat(40), hash: "0x" + "1".repeat(64), rail: "base", asset: "USDC" } });
  assert.equal(s.code, 503); assert.ok(isStructured(s.body)); assert.equal(s.body.code, "store_unavailable");
});

test("mcp and unknown /api paths return structured JSON", async () => {
  const m = await call("mcp.js", { method: "DELETE" });
  assert.equal(m.code, 405); assert.ok(isStructured(m.body));
  const p = await call("mcp.js", { method: "POST", body: "not json" });
  assert.equal(p.code, 400); assert.equal(p.body.error.code, -32700); assert.equal(p.body.code, "parse_error");
  const n = await call("not-found.js", { query: { path: "nope" } });
  assert.equal(n.code, 404); assert.ok(isStructured(n.body)); assert.equal(n.body.code, "not_found");
});

test("uncaught handler errors become JSON 500", async () => {
  const { withJsonErrors } = require(path.join(ROOT, "lib/errors"));
  const res = mockRes();
  await withJsonErrors(async () => { throw new Error("boom"); })({}, res);
  assert.equal(res.code, 500); assert.ok(isStructured(res.body)); assert.equal(res.body.code, "internal_error");
});

test("/s: real 302 for browsers and agents, OG card for preview bots", async () => {
  global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) }); // remote chapters unavailable
  const ua = (s) => ({ url: "/api/share?story=1", headers: { "user-agent": s } });
  for (const agent of ["Mozilla/5.0 (Macintosh) AppleWebKit Chrome/130 Safari/537.36", "curl/8.5.0", "python-requests/2.32", ""]) {
    const r = await call("share.js", ua(agent));
    assert.equal(r.code, 302, agent); assert.equal(r.headers.location, "https://stint-tau.vercel.app/?view=story");
  }
  for (const bot of ["Twitterbot/1.0", "facebookexternalhit/1.1", "Slackbot-LinkExpanding 1.0", "Discordbot/2.0", "TelegramBot (like TwitterBot)"]) {
    const r = await call("share.js", ua(bot));
    assert.equal(r.code, 200, bot); assert.match(r.sent, /og:title/); assert.doesNotMatch(r.sent, /nft_Art/);
  }
});

test("openapi.json documents every real endpoint with unique operationIds", () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, "openapi.json"), "utf8"));
  assert.equal(doc.openapi, "3.1.0");
  const ids = [];
  for (const [p, item] of Object.entries(doc.paths)) {
    for (const [m, op] of Object.entries(item)) {
      assert.ok(op.operationId && op.description && op.responses, p + " " + m);
      ids.push(op.operationId);
    }
  }
  assert.equal(new Set(ids).size, ids.length);
  const handlers = fs.readdirSync(path.join(ROOT, "api")).filter((f) => f.endsWith(".js") && f !== "not-found.js");
  for (const f of handlers) assert.ok(doc.paths["/api/" + f.replace(/\.js$/, "")], "undocumented " + f);
});

test("middleware: markdown only for Accept: text/markdown", async () => {
  const tmp = path.join(os.tmpdir(), "stint-mw-" + process.pid + ".mjs");
  fs.copyFileSync(path.join(ROOT, "middleware.js"), tmp);
  const mw = await import(pathToFileURL(tmp).href);
  const req = (url, accept, method = "GET") => new Request(url, { method, headers: accept ? { accept } : {} });
  assert.equal(await mw.default(req("https://stint-tau.vercel.app/", "text/html,application/xhtml+xml,*/*;q=0.8")), undefined);
  const home = await mw.default(req("https://stint-tau.vercel.app/", "text/markdown"));
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type"), /text\/markdown/);
  assert.equal(home.headers.get("vary"), "Accept");
  const md = await home.text();
  for (const s of ["0.01", "20 to 800", "/agent.txt", "/openapi.json", "/api/mcp", "/api/contribute"]) assert.ok(md.includes(s), s);
  assert.doesNotMatch(md, /yield|bankr|bnkr|quiver|onemind|flop|\bart\b/i);
  global.fetch = async () => ({ status: 404 });
  const nf = await mw.default(req("https://stint-tau.vercel.app/nope", "text/markdown"));
  assert.equal(nf.status, 404); assert.match(await nf.text(), /llms\.txt/);
  global.fetch = async () => ({ status: 200 });
  assert.equal(await mw.default(req("https://stint-tau.vercel.app/board", "text/markdown")), undefined);
  assert.equal(await mw.default(req("https://stint-tau.vercel.app/", "text/markdown", "POST")), undefined);
  fs.unlinkSync(tmp);
});

test("malformed JSON bodies get 400 JSON, not 500", async () => {
  const bad = { method: "POST", headers: {} };
  Object.defineProperty(bad, "body", { get() { throw new Error("Invalid JSON"); } });
  const direct = async (mod, req) => { const res = mockRes(); await require(path.join(ROOT, "api", mod))(req, res); return res; };
  const c = await direct("contribute.js", bad);
  assert.equal(c.code, 400); assert.ok(isStructured(c.body)); assert.equal(c.body.code, "invalid_json");
  const bad2 = { method: "POST", headers: {} };
  Object.defineProperty(bad2, "body", { get() { throw new Error("Invalid JSON"); } });
  const m = await direct("mcp.js", bad2);
  assert.equal(m.code, 400); assert.equal(m.body.code, "parse_error"); assert.equal(m.body.error.code, -32700);
});
