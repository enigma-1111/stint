const { extras, verifyPay, persistChapter, readStore, findUsed, cors, normalizeKind, normalizeBy } = require("../lib/lib");
const { MIN_CHARS, MAX_CHARS, charsOf, normalizeHash } = require("../lib/rails");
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

module.exports = async function handler(req, res) {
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
    res.status(405).json({ ok: false, error: "POST only" });
    return;
  }
  let body = req.body;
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
    res.status(400).json({ ok: false, error: "Write " + MIN_CHARS + " to " + MAX_CHARS + " characters." });
    return;
  }
  if (!hash) {
    res.status(400).json({ ok: false, error: "Need a transaction hash." });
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
      res.status(409).json({ ok: false, error: "This payment hash was already used for another line." });
    }
    return true;
  };
  try {
    if (alreadyUsed(findUsed(extras(), hash))) return;
    const store = await readStore();
    if (alreadyUsed(findUsed(store.chapters, hash))) return;
  } catch (err) {
    res.status(err.status || 503).json({ ok: false, error: err.message || "Story store unavailable. Retry with the same hash." });
    return;
  }

  let paid;
  try {
    paid = await verifyPay(hash, chars, rail, asset);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || "verify failed" });
    return;
  }
  if (!paid) {
    res.status(400).json({ ok: false, error: "Payment not found yet. Wait and retry." });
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
    res.status(status).json({
      ok: false,
      error: err.message || "Could not save the line. Retry with the same hash.",
      persisted: false,
    });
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
};
