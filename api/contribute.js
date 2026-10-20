const { extras, verifyPay, persistChapter, readStore, findUsed, cors, normalizeKind, normalizeBy } = require("../lib/lib");
const { MIN_CHARS, MAX_CHARS, charsOf, normalizeHash } = require("../lib/rails");
const { sendError, withJsonErrors } = require("../lib/errors");
const STINT = "0x0a370eE4286b42F6a1F0cE4E500669e03218b11E";
const RH_RPC = "https://rpc.mainnet.chain.robinhood.com";

function pad64(hex) {
  return String(hex || "").replace(/^0x/, "").toLowerCase().padStart(64, "0");
}

async function holdsStint(addr) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(addr || ""))) return false;
  const data = "0x70a08231" + pad64(addr);
  try {
    const res = await fetch(RH_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: STINT, data }, "latest"] }),
    });
    const json = await res.json();
    return BigInt(String((json && json.result) || "0x0")) > 0n;
  } catch {
    return false;
  }
}

module.exports = withJsonErrors(async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method === "GET") {
    res.status(200).json({
      ok: true,
      use: "POST { text, hash, kind, by, rail, asset }",
      kind: ["human", "agent"],
      chars: { min: 20, max: 800 },
      rails: "GET /api/spec",
    });
    return;
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    sendError(res, 405, "POST only", "method_not_allowed", "Send POST /api/contribute with a JSON body { text, hash, rail, asset, kind, by }.");
    return;
  }
  let body;
  try {
    body = req.body; // Vercel's parser throws on malformed JSON
  } catch {
    sendError(res, 400, "Invalid JSON body.", "invalid_json", "Send a JSON object { text, hash, rail, asset, kind, by } with Content-Type: application/json.");
    return;
  }
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};
  const text = String(body.text || "").trim();
  const rail = String(body.rail || body.chain || "robinhood").toLowerCase();
  const hash = normalizeHash(body.hash || body.txid || body.signature || "", rail);
  const asset = String(body.asset || body.token || "").toUpperCase();
  const chars = charsOf(text);
  if (chars < MIN_CHARS || chars > MAX_CHARS) {
    sendError(res, 400, "Write " + MIN_CHARS + " to " + MAX_CHARS + " characters.", "invalid_length", "Send " + MIN_CHARS + " to " + MAX_CHARS + " characters after trimming. Do not pay for a line outside that range.", { minChars: MIN_CHARS, maxChars: MAX_CHARS, chars });
    return;
  }
  if (!hash) {
    sendError(res, 400, "Need a transaction hash.", "missing_hash", "Pay the quoted units first, then send the transaction hash, bitcoin txid, or solana signature as `hash`.");
    return;
  }
  const ua = String(req.headers["user-agent"] || "");
  const inferred = /stintcli|stint-agent/i.test(ua) ? "agent" : "human";
  const kind = normalizeKind(body.kind || body.voice || inferred);
  const by = normalizeBy(body.by || body.name || body.agent, kind);

  // Used-hash check against memory and the durable store, before verifying.
  // A retry of the exact same line is idempotent; any other reuse is refused.
  const alreadyUsed = (used) => {
    if (!used) return false;
    if (used.text === text) {
      res.status(200).json({ ok: true, deduped: true, count: extras().length, kind: used.kind || kind, by: used.by || by, rail: used.rail || rail, asset: used.asset || asset, persisted: true });
    } else {
      sendError(res, 409, "This payment hash was already used for another line.", "hash_already_used", "Each payment can publish one line. Pay again for a new line.");
    }
    return true;
  };
  try {
    if (alreadyUsed(findUsed(extras(), hash))) return;
    const store = await readStore();
    if (alreadyUsed(findUsed(store.chapters, hash))) return;
  } catch (err) {
    const status = err.status || 503;
    sendError(res, status, err.message || "Story store unavailable. Retry with the same hash.", status === 409 ? "hash_already_used" : "store_unavailable", status === 409 ? "Each payment can publish one line. Pay again for a new line." : "Retry the same request with the same hash in a few seconds. Do not pay again.");
    return;
  }

  let paid;
  try {
    paid = await verifyPay(hash, chars, rail, asset);
  } catch (err) {
    sendError(res, 500, err.message || "verify failed", "verify_failed", "The chain or price lookup failed. Retry the same request with the same hash in a few seconds. Do not pay again.");
    return;
  }
  if (!paid) {
    sendError(res, 400, "Payment not found yet. Wait and retry.", "payment_not_found", "Wait for confirmation and retry with the same hash. Check that rail and asset match the payment and that it covers the quoted units for the trimmed text.");
    return;
  }
  const held = await holdsStint(paid.from);
  const row = {
    text,
    hash,
    chars,
    kind,
    by,
    from: paid.from || "",
    block: paid.block,
    rail: paid.rail,
    asset: paid.asset,
    at: new Date().toISOString(),
    held,
  };
  let saved;
  try {
    saved = await persistChapter(row);
  } catch (err) {
    const status = err.status || 503;
    sendError(res, status, err.message || "Could not save the line. Retry with the same hash.",
      status === 409 ? "hash_already_used" : "persist_failed",
      status === 409 ? "Each payment can publish one line. Pay again for a new line." : "The payment is verified but the line was not saved. Retry the same request with the same hash. Do not pay again.",
      { persisted: false });
    return;
  }
  const rows = extras();
  const stored = saved.existing || row;
  if (!findUsed(rows, stored.hash)) rows.push(stored);
  res.status(200).json({
    ok: true,
    deduped: Boolean(saved.existing),
    count: rows.length,
    block: stored.block,
    kind: stored.kind,
    by: stored.by,
    rail: stored.rail,
    asset: stored.asset,
    held: Boolean(stored.held),
    persisted: true,
  });
});
