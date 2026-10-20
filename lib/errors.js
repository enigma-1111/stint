// Structured JSON errors for every /api route.
// Shape: { ok: false, error, code, resolution, ...extra }. `error` is kept as the
// human-readable message existing CLI and agent clients already read.
const DOCS = "https://stint-tau.vercel.app/openapi.json";

function sendError(res, status, error, code, resolution, extra) {
  if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "no-store");
  res.status(status).json(Object.assign({ ok: false, error, code, resolution }, extra || {}));
}

// Wrap a handler so an uncaught throw becomes a JSON 500 instead of the
// platform's HTML/text error page.
function withJsonErrors(handler) {
  return async function wrapped(req, res) {
    try {
      return await handler(req, res);
    } catch (err) {
      if (res.headersSent) return undefined;
      sendError(res, 500, (err && err.message) || "Internal error.", "internal_error",
        "Retry in a few seconds. If it keeps failing, check /api/health and " + DOCS + ".");
      return undefined;
    }
  };
}

module.exports = { sendError, withJsonErrors, DOCS };
