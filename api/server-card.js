// MCP Server Card for /api/mcp.
// Served at /api/mcp/server-card (the <streamable-http-url>/server-card location
// reserved by the MCP Server Card extension, SEP-2127) and at the older
// /.well-known/mcp/server-card.json path that Smithery and SEP-1649 clients read.
// One document serves both: the v1 card fields, plus serverInfo/tools for older readers.
// The card is open (extra fields allowed), so the legacy fields do not break v1 readers.
const crypto = require("crypto");
const { withJsonErrors, sendError } = require("../lib/errors");
const { TOOLS } = require("../lib/mcp-tools");
const d = require("../lib/discovery");

function card() {
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "io.github.enigma-1111/stint",
    title: "Stint",
    version: d.SERVER_VERSION,
    description: "A shared story anyone can continue. Read the last line, quote a passage, submit a paid line.",
    websiteUrl: d.ORIGIN,
    repository: { url: d.LINKS.repo, source: "github" },
    icons: [{ src: d.ORIGIN + "/logo.svg", mimeType: "image/svg+xml", sizes: ["any"] }],
    remotes: [
      { type: "streamable-http", url: d.MCP_URL, supportedProtocolVersions: ["2025-11-25", "2025-06-18", "2025-03-26"] },
    ],
    // Legacy static-card fields (SEP-1649 / Smithery scan fallback).
    serverInfo: { name: "stint", title: "Stint", version: d.SERVER_VERSION },
    authentication: { required: false, schemes: [] },
    tools: TOOLS,
    resources: [],
    prompts: [],
    _meta: {
      "app.vercel.stint-tau/links": {
        docs: d.LINKS.agent,
        openapi: d.LINKS.openapi,
        agentCard: d.LINKS.agentCard,
        pricing: "USD 0.01 per character, 20 to 800 characters per line. The server never sends funds.",
      },
    },
  };
}

module.exports = withJsonErrors(async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, If-None-Match");
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  if (req.method === "OPTIONS") { res.status(204).end(); return; }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD, OPTIONS");
    sendError(res, 405, "GET only", "method_not_allowed", "GET this URL for the MCP Server Card.");
    return;
  }
  const body = JSON.stringify(card(), null, 2);
  const etag = '"' + crypto.createHash("sha256").update(body).digest("hex").slice(0, 32) + '"';
  const accept = String((req.headers && req.headers.accept) || "");
  res.setHeader("Content-Type", (/mcp-server-card\+json/i.test(accept) ? "application/mcp-server-card+json" : "application/json") + "; charset=utf-8");
  res.setHeader("Vary", "Accept");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.setHeader("ETag", etag);
  if (String((req.headers && req.headers["if-none-match"]) || "") === etag) { res.status(304).end(); return; }
  res.status(200).send(req.method === "HEAD" ? "" : body);
});
module.exports.card = card;
