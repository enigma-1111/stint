const { cors } = require("../lib/lib");
const { quote, MIN_CHARS, MAX_CHARS } = require("../lib/rails");
const { sendError, withJsonErrors } = require("../lib/errors");

function param(req, url, key, fallback) {
  const q = req.query && req.query[key];
  if (q != null && String(q)) return String(q);
  return url.searchParams.get(key) || fallback;
}

module.exports = withJsonErrors(async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  const url = new URL(req.url, "https://stint-tau.vercel.app");
  const chars = Math.max(0, parseInt(param(req, url, "chars", "0"), 10) || 0);
  const rail = param(req, url, "rail", "robinhood");
  const asset = param(req, url, "asset", "");
  if (chars < 1) {
    sendError(res, 400, "chars required", "missing_chars", "Pass chars as an integer from " + MIN_CHARS + " to " + MAX_CHARS + ", e.g. /api/quote?chars=120&rail=base&asset=USDC.", { minChars: MIN_CHARS, maxChars: MAX_CHARS });
    return;
  }
  if (chars < MIN_CHARS || chars > MAX_CHARS) {
    sendError(res, 400, "Write " + MIN_CHARS + " to " + MAX_CHARS + " characters.", "invalid_length", "Count the trimmed passage in characters (code points) and quote " + MIN_CHARS + " to " + MAX_CHARS + ".", { minChars: MIN_CHARS, maxChars: MAX_CHARS });
    return;
  }
  try {
    const q = await quote(chars, rail, asset);
    res.status(200).json({ ok: true, ...q });
  } catch (err) {
    const msg = (err && err.message) || "quote failed";
    const priceFeed = /price|feed/i.test(msg);
    sendError(res, 400, msg, priceFeed ? "price_unavailable" : "quote_failed", priceFeed ? "The live price feed is down. Retry shortly or pay with a stablecoin (USDC, USDT, USDG)." : "Check rail and asset against GET /api/spec, then retry.");
  }
});
