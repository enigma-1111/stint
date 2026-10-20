// Offline tests for the payment-integrity fixes. No network: fetch is mocked.
// Run: node --test test/
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GITHUB_TOKEN = "test-token";
const rails = require("../lib/rails");
const lib = require("../lib/lib");
const contribute = require("../api/contribute");
const quoteHandler = require("../api/quote");

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".toLowerCase();
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (h) => "0x" + h.replace(/^0x/, "").padStart(64, "0");

function mockRes() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}

// A fake GitHub contents store + fake Base RPC.
function installFetch(opts = {}) {
  const store = { chapters: (opts.chapters || []).slice(), sha: "sha0", puts: 0, conflicts: opts.conflicts || 0, failPut: opts.failPut || 0 };
  const txs = opts.txs || {};
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    const json = (code, body) => ({ ok: code >= 200 && code < 300, status: code, json: async () => body });
    if (u.startsWith("https://api.github.com/repos/enigma-1111/stint/contents/chapters.json")) {
      if (opts.readFail) return json(500, {});
      if ((init.method || "GET") === "GET") {
        const content = Buffer.from(JSON.stringify({ chapters: store.chapters })).toString("base64");
        return json(200, { content, sha: store.sha });
      }
      store.puts++;
      if (store.failPut) { store.failPut--; return json(403, { message: "forbidden" }); }
      const body = JSON.parse(init.body);
      if (store.conflicts) {
        // Simulate another writer landing first.
        store.conflicts--;
        store.chapters.push({ text: "someone else wrote a line while we waited", hash: "0x" + "e".repeat(64), rail: "base" });
        store.sha = "sha" + store.puts;
        return json(409, { message: "conflict" });
      }
      if (body.sha !== store.sha) return json(409, { message: "sha mismatch" });
      store.chapters = JSON.parse(Buffer.from(body.content, "base64").toString("utf8")).chapters;
      store.sha = "sha" + store.puts;
      return json(201, { content: { sha: store.sha } });
    }
    if (u.includes("mainnet.base.org") || u.includes("base.publicnode.com")) {
      const req = JSON.parse(init.body);
      const tx = txs[String(req.params[0]).toLowerCase()];
      return json(200, { jsonrpc: "2.0", id: 1, result: tx ? tx.receipt : null });
    }
    if (u.includes("rpc.mainnet.chain.robinhood.com")) {
      return json(200, { jsonrpc: "2.0", id: 1, result: "0x0" });
    }
    throw new Error("unexpected fetch " + u);
  };
  return store;
}

function usdcTx(hash, cents) {
  return {
    [hash.toLowerCase()]: {
      receipt: {
        status: "0x1",
        blockNumber: "0x10",
        logs: [{
          address: BASE_USDC,
          topics: [TRANSFER, pad("0x1111111111111111111111111111111111111111"), pad(rails.EVM_PAYOUT)],
          data: "0x" + (BigInt(cents) * 10000n).toString(16), // 6 decimals: 1 cent = 10000 units
        }],
      },
    },
  };
}

async function post(body) {
  const res = mockRes();
  await contribute({ method: "POST", body, headers: { "user-agent": "test" } }, res);
  return res;
}

test("normalizeHash is rail-appropriate", () => {
  const h = "0x" + "AbCd".repeat(16);
  assert.equal(rails.normalizeHash("  " + h + " ", "base"), h.toLowerCase());
  assert.equal(rails.normalizeHash("ABCD".repeat(16), "ethereum"), "0x" + "abcd".repeat(16));
  assert.equal(rails.normalizeHash("0x" + "F".repeat(64), "bitcoin"), "f".repeat(64));
  assert.equal(rails.normalizeHash("F".repeat(64), "btc"), "f".repeat(64));
  const sig = "5sHDF1RBd2RQtiqeDFkPC24b1KgLPBJkyNugGCvth7vZafddSD83eqmZbvtm5HA6Gx66MkADbhgyH1Mr2ef3fh92";
  assert.equal(rails.normalizeHash(" " + sig + "\n", "solana"), sig);
  assert.equal(rails.hashKey("0xABC"), rails.hashKey("abc"));
});

test("findUsed catches case and 0x variants", () => {
  const rows = [{ hash: "0x" + "a".repeat(64), text: "x" }];
  assert.ok(lib.findUsed(rows, "0x" + "A".repeat(64)));
  assert.ok(lib.findUsed(rows, "A".repeat(64)));
  assert.equal(lib.findUsed(rows, "0x" + "b".repeat(64)), null);
});

test("charsOf trims and counts code points", () => {
  assert.equal(rails.charsOf("   hello   "), 5);
  assert.equal(rails.charsOf("😀😀"), 2);
  assert.equal(rails.validChars(19), false);
  assert.equal(rails.validChars(20), true);
  assert.equal(rails.validChars(800), true);
  assert.equal(rails.validChars(801), false);
});

test("quote caps 20..800 (handler and function)", async () => {
  for (const [chars, code] of [[5, 400], [19, 400], [20, 200], [800, 200], [801, 400], [5000, 400]]) {
    const res = mockRes();
    await quoteHandler({ method: "GET", url: "/api/quote?chars=" + chars + "&rail=base&asset=USDC", query: { chars: String(chars), rail: "base", asset: "USDC" } }, res);
    assert.equal(res.code, code, "chars=" + chars);
    if (code === 200) assert.equal(res.body.units, String(chars * 10000));
  }
  await assert.rejects(() => rails.quote(801, "base", "USDC"), /20 to 800/);
  const q = await rails.quote(100, "base", "USDC");
  assert.equal(q.usd, 1); // price unchanged: 1 cent per character
  assert.equal(q.payout, rails.EVM_PAYOUT);
});

test("contribute rejects short-after-trim text before touching payments", async () => {
  installFetch();
  const res = await post({ text: "short" + " ".repeat(30), hash: "0x" + "1".repeat(64), rail: "base", asset: "USDC" });
  assert.equal(res.code, 400);
  assert.match(res.body.error, /20 to 800/);
});

test("contribute happy path persists, then case-variant replay is refused", async () => {
  lib.extras().length = 0;
  const hash = "0x" + "AB".repeat(32);
  const text = "  The lantern swung once and the road went quiet.  ";
  const store = installFetch({ txs: usdcTx(hash, 49) });
  const r1 = await post({ text, hash, rail: "base", asset: "USDC" });
  assert.equal(r1.code, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.persisted, true);
  assert.equal(store.chapters.length, 1);
  assert.equal(store.chapters[0].hash, hash.toLowerCase());
  assert.equal(store.chapters[0].text, text.trim());
  assert.equal(store.chapters[0].chars, rails.charsOf(text));

  // Same tx, different line, different casing / no 0x: refused (memory).
  const r2 = await post({ text: "A completely different line reusing that payment.", hash: hash.slice(2).toUpperCase(), rail: "base", asset: "USDC" });
  assert.equal(r2.code, 409);

  // Durable: clear memory (cold start) and try again; the store still refuses.
  lib.extras().length = 0;
  const r3 = await post({ text: "A completely different line reusing that payment.", hash: hash.toUpperCase().replace("0X", "0x"), rail: "base", asset: "USDC" });
  assert.equal(r3.code, 409);
  assert.equal(store.chapters.length, 1);

  // Identical retry is idempotent, not a second row.
  const r4 = await post({ text, hash, rail: "base", asset: "USDC" });
  assert.equal(r4.code, 200);
  assert.equal(r4.body.deduped, true);
  assert.equal(store.chapters.length, 1);
});

test("persist conflict is retried with re-read and keeps both writers' rows", async () => {
  lib.extras().length = 0;
  const hash = "0x" + "cd".repeat(32);
  const text = "Two writers paid at once and both lines stayed.";
  const store = installFetch({ txs: usdcTx(hash, rails.charsOf(text)), conflicts: 2 });
  const r = await post({ text, hash, rail: "base", asset: "USDC" });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(store.chapters.length, 3); // 2 concurrent rows + ours, none lost
  assert.equal(store.chapters.filter((c) => c.hash === hash).length, 1);
});

test("persist failure returns an error, not success", async () => {
  lib.extras().length = 0;
  const hash = "0x" + "ef".repeat(32);
  const text = "This line pays but the store refuses the write.";
  installFetch({ txs: usdcTx(hash, rails.charsOf(text)), failPut: 1 });
  const r = await post({ text, hash, rail: "base", asset: "USDC" });
  assert.notEqual(r.code, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.persisted, false);
  assert.equal(lib.extras().length, 0);
});

test("store read failure fails closed", async () => {
  lib.extras().length = 0;
  installFetch({ readFail: true });
  const r = await post({ text: "The store cannot be read so nothing is accepted.", hash: "0x" + "12".repeat(32), rail: "base", asset: "USDC" });
  assert.equal(r.code, 503);
});

test("underpayment still rejected", async () => {
  lib.extras().length = 0;
  const hash = "0x" + "34".repeat(32);
  installFetch({ txs: usdcTx(hash, 10) });
  const r = await post({ text: "This line has forty-ish chars but paid ten.", hash, rail: "base", asset: "USDC" });
  assert.equal(r.code, 400);
});

test("solana token delta: missing pre-balance counts as 0; multiple accounts summed", async () => {
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const mk = (pre, post) => ({ slot: 5, meta: { err: null, preTokenBalances: pre, postTokenBalances: post }, transaction: { message: { accountKeys: [] } } });
  const bal = (amount, owner = rails.SOL_PAYOUT, mint = USDC, idx = 1) => ({ accountIndex: idx, mint, owner, uiTokenAmount: { amount: String(amount) } });
  const cases = [
    { tx: mk([], [bal(500000)]), ok: true },                         // new ATA, 0.50 USDC for 50 chars
    { tx: mk([bal(100)], [bal(500100)]), ok: true },                 // existing ATA
    { tx: mk([bal(0, rails.SOL_PAYOUT, USDC, 1)], [bal(250000, rails.SOL_PAYOUT, USDC, 1), bal(250000, rails.SOL_PAYOUT, USDC, 2)]), ok: true }, // two accounts
    { tx: mk([], [bal(499999)]), ok: false },                        // 1 unit short
    { tx: mk([], [bal(500000, "SomeoneElse1111111111111111111111111111111")]), ok: false }, // wrong owner
    { tx: mk([], [bal(500000, rails.SOL_PAYOUT, "OtherMint11111111111111111111111111111111111")]), ok: false }, // wrong mint
  ];
  for (const [i, c] of cases.entries()) {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: 1, result: c.tx }) });
    const got = await rails.verifyPay("5sHDF1RBd2RQtiqeDFkPC24b1KgLPBJkyNugGCvth7vZafddSD83eqmZbvtm5HA6Gx66MkADbhgyH1Mr2ef3fh92", 50, "solana", "USDC");
    assert.equal(Boolean(got), c.ok, "case " + i);
  }
});

test("every api endpoint module still loads and exports a handler", () => {
  const fs = require("fs");
  const path = require("path");
  const dir = path.join(__dirname, "..", "api");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(!files.includes("lib.js") && !files.includes("rails.js"));
  for (const f of files) {
    const mod = require(path.join(dir, f));
    assert.equal(typeof mod, "function", f + " should export a handler");
  }
});
