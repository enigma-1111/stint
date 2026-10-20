const { cors } = require("../lib/lib");
const { sendError, withJsonErrors } = require("../lib/errors");

// Catch-all for unknown /api/* paths (wired by a rewrite in vercel.json, which
// only applies when no real function or file matches). Returns JSON, not HTML.
module.exports = withJsonErrors(async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  const path = String((req.query && req.query.path) || "");
  sendError(res, 404, "No such endpoint" + (path ? ": /api/" + path : "") + ".", "not_found",
    "See https://stint-tau.vercel.app/openapi.json for every endpoint. Start with GET /api/spec.");
});
