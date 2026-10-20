const STORE = "stint.story.v2";
const PENNY = 0.01;
const MIN_CHARS = 20;
const MAX_CHARS = 800;
const SOL_RPC = "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const HERE = location.origin + location.pathname.replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
let account = "";
let provider = null;
let btcWallet = null;
let solWallet = null;
let discovered = new Map();
let paying = false;
let spec = null;
let evmMap = {};

function setStatus(text, ok) {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("ok", Boolean(ok));
}
function shortAddr(addr) {
  if (!addr) return "";
  if (addr.length < 12) return addr;
  return addr.slice(0, 6) + "\u2026" + addr.slice(-4);
}
function charsOf(text) { return Array.from(text).length; }
function pennies(text) { return charsOf(text) * PENNY; }
function pad64(hex) { return hex.replace(/^0x/, "").toLowerCase().padStart(64, "0"); }
function selectedRail() { return $("rail").value || "robinhood"; }
function selectedAsset() { return $("asset").value || "USDG"; }
function railFamily(id) {
  if (id === "bitcoin") return "bitcoin";
  if (id === "solana") return "solana";
  return "evm";
}
function evmOf(id) { return evmMap[id] || evmMap.robinhood; }
function connectedLabel() {
  const family = railFamily(selectedRail());
  if (family === "bitcoin" && btcWallet && btcWallet.address) return btcWallet.address;
  if (family === "solana" && solWallet && solWallet.address) return solWallet.address;
  if (family === "evm") return account;
  return "";
}
function paintWallet() {
  const addr = connectedLabel();
  $("wallet-label").textContent = addr ? "Connected " + shortAddr(addr) : "";
  $("connect").textContent = addr ? "Connected" : "Connect";
  $("connect").disabled = paying;
  $("pay").disabled = paying;
  $("pay").textContent = "Pay " + selectedAsset();
}
function railHint() {
  const family = railFamily(selectedRail());
  if (family === "bitcoin") return "Connect UniSat, Xverse, Leather, OKX, or Phantom. Confirm the Bitcoin send here.";
  if (family === "solana") return "Connect Phantom, Solflare, or Backpack. Confirm the Solana send here.";
  return "Connect a wallet. Stables are $1. Gas tokens use a live dollar price.";
}
function localRows() {
  try { return JSON.parse(localStorage.getItem(STORE) || "[]"); } catch { return []; }
}
function saveLocal(rows) { localStorage.setItem(STORE, JSON.stringify(rows)); }
async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("bad " + url);
  return res.json();
}
function fillRails() {
  const rails = (spec && spec.rails) || {};
  const evm = rails.evm || [];
  evmMap = {};
  evm.forEach((c) => { evmMap[c.id] = c; });
  const sel = $("rail");
  const keep = sel.value;
  sel.innerHTML = "";
  evm.forEach((c) => {
    const o = document.createElement("option");
    o.value = c.id;
    o.textContent = c.name;
    sel.appendChild(o);
  });
  [["bitcoin", "Bitcoin"], ["solana", "Solana"]].forEach(([id, name]) => {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = name;
    sel.appendChild(o);
  });
  sel.value = (keep && (evmMap[keep] || keep === "bitcoin" || keep === "solana")) ? keep : "ethereum";
  fillAssets();
}
function fillAssets() {
  const id = selectedRail();
  const family = railFamily(id);
  const asset = $("asset");
  const keep = asset.value;
  asset.innerHTML = "";
  const add = (sym) => {
    const o = document.createElement("option");
    o.value = sym;
    o.textContent = sym;
    asset.appendChild(o);
  };
  if (family === "bitcoin") add("BTC");
  else if (family === "solana") {
    add("SOL"); add("USDC"); add("USDT");
  } else {
    const chain = evmOf(id);
    (chain && chain.stables || []).forEach(add);
    (chain && chain.coins || []).forEach(add);
    if (chain && chain.gas) add(chain.gas);
  }
  if ([].some.call(asset.options, (o) => o.value === keep)) asset.value = keep;
  if ($("rail-hint")) $("rail-hint").textContent = railHint();
  paintWallet();
  refreshMeter();
}
function unitsOf(q) {
  if (!q || q.units == null || q.decimals == null) return "";
  const n = Number(q.units) / Math.pow(10, q.decimals);
  if (!Number.isFinite(n) || n <= 0) return "";
  return n >= 100 ? n.toLocaleString("en-US", { maximumFractionDigits: 2 }) : n.toPrecision(4);
}
async function refreshMeter() {
  const n = charsOf($("line").value);
  const usd = (n * PENNY).toFixed(2);
  if (n < 1) {
    $("meter").textContent = "0 characters \u00b7 $0.00";
    return;
  }
  try {
    const rail = selectedRail();
    const asset = selectedAsset();
    const q = await fetchJson("/api/quote?chars=" + n + "&rail=" + encodeURIComponent(rail) + "&asset=" + encodeURIComponent(asset));
    const shown = unitsOf(q);
    let line = n + " characters \u00b7 $" + usd;
    if (shown) line += " \u00b7 " + shown + " " + (q.asset || asset);
    $("meter").textContent = line;
  } catch {
    $("meter").textContent = n + " characters \u00b7 $" + usd;
  }
}
async function ensureChain(eth, chain) {
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chain.hex }] });
  } catch (err) {
    if (err && (err.code === 4902 || /unrecognized/i.test(String(err.message || "")))) {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: chain.hex,
          chainName: chain.name,
          nativeCurrency: { name: chain.gas, symbol: chain.gas, decimals: 18 },
          rpcUrls: chain.rpc || [],
          blockExplorerUrls: chain.explorer ? [chain.explorer] : [],
        }],
      });
      return;
    }
    throw err;
  }
}
async function waitReceipt(eth, hash) {
  for (let i = 0; i < 50; i++) {
    try {
      const rec = await eth.request({ method: "eth_getTransactionReceipt", params: [hash] });
      if (rec && rec.status === "0x1") return rec;
      if (rec && rec.status === "0x0") throw new Error("Payment reverted.");
    } catch (err) {
      if (err && /reverted/i.test(String(err.message || ""))) throw err;
    }
    await new Promise((r) => setTimeout(r, 1400));
  }
  throw new Error("Payment is still pending. Keep this page open.");
}
async function publish(text, hash, rail, asset) {
  const rows = localRows();
  if (!rows.some((r) => r.hash === hash)) {
    rows.push({ text: text.trim(), hash, chars: charsOf(text), usd: pennies(text), kind: "human", by: "", rail, asset, savedAt: new Date().toISOString() });
    saveLocal(rows);
  }
  let last = null;
  for (let i = 0; i < 8; i++) {
    try {
      const res = await fetch("/api/contribute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, hash, kind: "human", rail, asset }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) return data;
      last = data.error || "publish failed";
    } catch (err) {
      last = err && err.message ? err.message : "publish failed";
    }
    await new Promise((r) => setTimeout(r, 1600));
  }
  if (last) throw new Error(last);
}
function mobileLinks(family) {
  const url = encodeURIComponent(HERE);
  const host = HERE.replace(/^https?:\/\//, "");
  if (family === "bitcoin") {
    return [
      { name: "UniSat", href: "https://unisat.io" },
      { name: "Xverse", href: "https://www.xverse.app" },
      { name: "Phantom", href: "https://phantom.app/ul/browse/" + url + "?ref=" + url },
    ];
  }
  if (family === "solana") {
    return [
      { name: "Phantom", href: "https://phantom.app/ul/browse/" + url + "?ref=" + url },
      { name: "Solflare", href: "https://solflare.com" },
    ];
  }
  return [
    { name: "MetaMask", href: "https://metamask.app.link/dapp/" + host },
    { name: "Coinbase Wallet", href: "https://go.cb-w.com/dapp?cb_url=" + url },
    { name: "Rainbow", href: "https://rnbwapp.com/dapp?url=" + url },
    { name: "Trust Wallet", href: "https://link.trustwallet.com/open_url?coin_id=60&url=" + url },
    { name: "Phantom", href: "https://phantom.app/ul/browse/" + url + "?ref=" + url },
  ];
}
function rememberProvider(eth) {
  if (!eth || !eth.request) return;
  provider = eth;
  if (eth.on && !eth.__stintBound) {
    eth.__stintBound = true;
    eth.on("accountsChanged", (accounts) => { account = (accounts && accounts[0]) || ""; paintWallet(); });
    eth.on("chainChanged", () => {});
  }
}
function collectWallets() {
  const list = [];
  const seen = new Set();
  const add = (eth, name) => {
    if (!eth || !eth.request || seen.has(eth)) return;
    seen.add(eth);
    list.push({ family: "evm", provider: eth, name: name || "Wallet" });
  };
  discovered.forEach((item) => add(item.provider, item.info && item.info.name));
  const injected = window.ethereum;
  if (injected && Array.isArray(injected.providers)) {
    injected.providers.forEach((p, i) => {
      const name = p.isMetaMask ? "MetaMask"
        : p.isCoinbaseWallet || p.isCoinbaseBrowser ? "Coinbase Wallet"
        : p.isRainbow ? "Rainbow"
        : p.isTrust || p.isTrustWallet ? "Trust Wallet"
        : p.isRabby ? "Rabby"
        : p.isOkxWallet || p.isOKExWallet ? "OKX"
        : p.isPhantom ? "Phantom"
        : "Browser wallet " + (i + 1);
      add(p, name);
    });
  }
  add(window.ethereum, window.ethereum && window.ethereum.isMetaMask ? "MetaMask" : "Browser wallet");
  add(window.phantom && window.phantom.ethereum, "Phantom");
  add(window.okxwallet, "OKX");
  add(window.coinbaseWalletExtension, "Coinbase Wallet");
  add(window.rabby, "Rabby");
  add(window.trustwallet, "Trust Wallet");
  return list;
}
function collectBtcWallets() {
  const list = [];
  if (window.unisat) list.push({ family: "bitcoin", kind: "unisat", name: "UniSat", api: window.unisat });
  if (window.okxwallet && window.okxwallet.bitcoin) list.push({ family: "bitcoin", kind: "okx", name: "OKX Bitcoin", api: window.okxwallet.bitcoin });
  if (window.phantom && window.phantom.bitcoin) list.push({ family: "bitcoin", kind: "phantom", name: "Phantom Bitcoin", api: window.phantom.bitcoin });
  if (window.BitcoinProvider) list.push({ family: "bitcoin", kind: "xverse", name: "Xverse", api: window.BitcoinProvider });
  if (window.LeatherProvider) list.push({ family: "bitcoin", kind: "leather", name: "Leather", api: window.LeatherProvider });
  if (window.btc && window.btc.request) list.push({ family: "bitcoin", kind: "btc", name: "Bitcoin wallet", api: window.btc });
  return list;
}
function collectSolWallets() {
  const list = [];
  const add = (api, name) => {
    if (!api || list.some((w) => w.api === api)) return;
    list.push({ family: "solana", name: name || "Solana wallet", api });
  };
  add(window.solana, window.solana && window.solana.isPhantom ? "Phantom" : "Solana wallet");
  add(window.phantom && window.phantom.solana, "Phantom");
  add(window.solflare, "Solflare");
  add(window.backpack, "Backpack");
  return list;
}
function firstAddr(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return firstAddr(value[0]);
  if (value.address) return value.address;
  if (value.addresses && value.addresses[0]) return firstAddr(value.addresses[0]);
  if (value.publicKey) return String(value.publicKey);
  return "";
}
async function connectBtc(item) {
  const api = item.api;
  let addr = "";
  if (item.kind === "unisat" && api.requestAccounts) addr = firstAddr(await api.requestAccounts());
  else if (item.kind === "okx" && api.connect) addr = firstAddr(await api.connect());
  else if (api.requestAccounts) addr = firstAddr(await api.requestAccounts());
  else if (api.connect) addr = firstAddr(await api.connect());
  else if (api.request) {
    const res = await api.request({ method: "requestAccounts" }).catch(() => api.request("getAccounts", null));
    addr = firstAddr(res && (res.result || res));
  }
  if (!addr) throw new Error("No Bitcoin account");
  btcWallet = { ...item, address: addr };
  paintWallet();
  closeModal();
  setStatus("Connected with " + item.name + ".", true);
}
async function connectSol(item) {
  const api = item.api;
  const res = api.connect ? await api.connect() : await api.request({ method: "connect" });
  const addr = firstAddr(res && (res.publicKey || res)) || (api.publicKey && String(api.publicKey)) || "";
  if (!addr) throw new Error("No Solana account");
  solWallet = { ...item, address: addr };
  paintWallet();
  closeModal();
  setStatus("Connected with " + item.name + ".", true);
}
function paintModal() {
  const family = railFamily(selectedRail());
  const box = $("wallet-list");
  box.innerHTML = "";
  const wallets = family === "bitcoin" ? collectBtcWallets() : family === "solana" ? collectSolWallets() : collectWallets();
  wallets.forEach((item) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn";
    b.textContent = item.name;
    b.addEventListener("click", () => {
      if (family === "bitcoin") return connectBtc(item).catch((err) => setStatus(err.message || "Connect declined."));
      if (family === "solana") return connectSol(item).catch((err) => setStatus(err.message || "Connect declined."));
      return connectWith(item.provider, item.name);
    });
    box.appendChild(b);
  });
  if (!wallets.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No " + family + " wallet in this browser. Open the page inside a wallet app.";
    box.appendChild(p);
  }
  mobileLinks(family).forEach((link) => {
    const a = document.createElement("a");
    a.className = "btn";
    a.href = link.href;
    a.textContent = "Open in " + link.name;
    box.appendChild(a);
  });
}
function openModal() { paintModal(); $("modal").hidden = false; }
function closeModal() { $("modal").hidden = true; }
async function connectWith(eth, name) {
  rememberProvider(eth);
  try {
    const chain = evmOf(selectedRail());
    if (chain) await ensureChain(eth, chain);
    const accounts = await eth.request({ method: "eth_requestAccounts" });
    account = (accounts && accounts[0]) || "";
    paintWallet();
    closeModal();
    setStatus(account ? "Connected with " + name + "." : "No account.", Boolean(account));
  } catch (err) {
    setStatus(err && err.message ? err.message : "Connect declined.");
  }
}
function pickTxid(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value.txid || value.txId || value.hash || value.signature || value.result || "";
}
async function sendBitcoin(to, sats) {
  const item = btcWallet || collectBtcWallets()[0];
  if (!item) { openModal(); throw new Error("Connect a Bitcoin wallet first."); }
  if (!btcWallet) await connectBtc(item);
  const api = btcWallet.api;
  const kind = btcWallet.kind;
  const amount = Number(sats);
  let txid = "";
  if (api.sendBitcoin) {
    txid = pickTxid(await api.sendBitcoin(to, amount));
  } else if (kind === "okx" && api.sendBitcoin) {
    txid = pickTxid(await api.sendBitcoin(to, amount));
  } else if (api.request) {
    const payload = { recipients: [{ address: to, amount }] };
    const res = await api.request("sendTransfer", payload).catch(() => api.request({ method: "sendTransfer", params: payload }));
    txid = pickTxid(res && (res.result || res));
  }
  if (!txid && api.sendTransfer) txid = pickTxid(await api.sendTransfer({ recipients: [{ address: to, amount: String(amount) }], network: "mainnet" }));
  if (!txid) throw new Error("Bitcoin send did not return a transaction.");
  return txid;
}
function solApi() {
  const w = solWallet || collectSolWallets()[0];
  if (!w) return null;
  return w.api;
}
function solWeb3() {
  const lib = window.solanaWeb3;
  if (!lib) throw new Error("Solana library failed to load. Refresh the page.");
  return lib;
}
function u64le(n) {
  const b = new Uint8Array(8);
  let x = BigInt(n);
  for (let i = 0; i < 8; i++) {
    b[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return b;
}
async function signSol(tx) {
  const api = solApi();
  if (!api) { openModal(); throw new Error("Connect a Solana wallet first."); }
  if (!solWallet) await connectSol(collectSolWallets()[0]);
  if (api.signAndSendTransaction) {
    const sent = await api.signAndSendTransaction(tx);
    return pickTxid(sent) || (sent && sent.signature) || "";
  }
  const signed = await api.signTransaction(tx);
  const raw = signed.serialize();
  const lib = solWeb3();
  const conn = new lib.Connection(SOL_RPC, "confirmed");
  return conn.sendRawTransaction(raw);
}
async function paySolana(text) {
  const lib = solWeb3();
  const asset = selectedAsset();
  const q = await fetchJson("/api/quote?chars=" + charsOf(text) + "&rail=solana&asset=" + asset);
  const api = solApi() || (collectSolWallets()[0] && collectSolWallets()[0].api);
  if (!api) { openModal(); throw new Error("Connect a Solana wallet first."); }
  if (!solWallet) await connectSol(collectSolWallets()[0]);
  const from = new lib.PublicKey(solWallet.address);
  const to = new lib.PublicKey(q.payout);
  const conn = new lib.Connection(SOL_RPC, "confirmed");
  const tx = new lib.Transaction();
  setStatus("Confirm the " + asset + " payment in your wallet.");
  if (asset === "SOL" || q.kind === "native") {
    tx.add(lib.SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: Number(q.units) }));
  } else {
    const mint = new lib.PublicKey(q.token);
    const tokenProg = new lib.PublicKey(TOKEN_PROGRAM);
    const assoc = new lib.PublicKey(ASSOCIATED);
    const src = (await lib.PublicKey.findProgramAddress([from.toBuffer(), tokenProg.toBuffer(), mint.toBuffer()], assoc))[0];
    const dest = (await lib.PublicKey.findProgramAddress([to.toBuffer(), tokenProg.toBuffer(), mint.toBuffer()], assoc))[0];
    const destInfo = await conn.getAccountInfo(dest);
    if (!destInfo) {
      tx.add(new lib.TransactionInstruction({
        programId: assoc,
        keys: [
          { pubkey: from, isSigner: true, isWritable: true },
          { pubkey: dest, isSigner: false, isWritable: true },
          { pubkey: to, isSigner: false, isWritable: false },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: lib.SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: tokenProg, isSigner: false, isWritable: false },
        ],
        data: new Uint8Array([]),
      }));
    }
    const data = new Uint8Array(9);
    data[0] = 3;
    data.set(u64le(q.units), 1);
    tx.add(new lib.TransactionInstruction({
      programId: tokenProg,
      keys: [
        { pubkey: src, isSigner: false, isWritable: true },
        { pubkey: dest, isSigner: false, isWritable: true },
        { pubkey: from, isSigner: true, isWritable: false },
      ],
      data,
    }));
  }
  tx.feePayer = from;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  const sig = await signSol(tx);
  if (!sig) throw new Error("Solana send did not return a signature.");
  setStatus("Waiting for the payment to land\u2026");
  try { await conn.confirmTransaction(sig, "confirmed"); } catch { /* publish will retry */ }
  setStatus("Payment landed. Publishing your lines\u2026");
  await publish(text, sig, "solana", asset);
  return asset;
}
async function payBitcoin(text) {
  const q = await fetchJson("/api/quote?chars=" + charsOf(text) + "&rail=bitcoin&asset=BTC");
  setStatus("Confirm the Bitcoin payment in your wallet.");
  const txid = await sendBitcoin(q.payout, q.units);
  setStatus("Payment sent. Publishing your lines\u2026");
  await publish(text, txid, "bitcoin", "BTC");
  return "BTC";
}
async function payEvm(text) {
  const chain = evmOf(selectedRail());
  const asset = selectedAsset();
  const wallets = collectWallets();
  const eth = provider || (wallets[0] && wallets[0].provider);
  if (!eth || !eth.request) { openModal(); throw new Error("Connect a wallet first."); }
  rememberProvider(eth);
  await ensureChain(eth, chain);
  const accounts = await eth.request({ method: "eth_requestAccounts" });
  account = (accounts && accounts[0]) || "";
  paintWallet();
  if (!account) throw new Error("No account");
  const q = await fetchJson("/api/quote?chars=" + charsOf(text) + "&rail=" + chain.id + "&asset=" + asset);
  setStatus("Confirm the " + asset + " payment in your wallet.");
  let hash;
  if (q.kind === "native") {
    hash = await eth.request({
      method: "eth_sendTransaction",
      params: [{ from: account, to: q.payout, value: "0x" + BigInt(q.units).toString(16), chainId: chain.hex }],
    });
  } else {
    const data = "0xa9059cbb" + pad64(q.payout) + pad64("0x" + BigInt(q.units).toString(16));
    hash = await eth.request({
      method: "eth_sendTransaction",
      params: [{ from: account, to: q.token, data, chainId: chain.hex }],
    });
  }
  setStatus("Waiting for the payment to land\u2026");
  await waitReceipt(eth, hash);
  setStatus("Payment landed. Publishing your lines\u2026");
  await publish(text, hash, chain.id, asset);
  return asset;
}
window.addEventListener("eip6963:announceProvider", (event) => {
  const detail = event.detail || {};
  if (!detail.info || !detail.provider) return;
  discovered.set(detail.info.uuid || detail.info.rdns || detail.info.name, { info: detail.info, provider: detail.provider });
});
window.dispatchEvent(new Event("eip6963:requestProvider"));
$("line").addEventListener("input", () => { refreshMeter(); });
$("rail").addEventListener("change", () => fillAssets());
$("asset").addEventListener("change", () => { paintWallet(); refreshMeter(); if ($("rail-hint")) $("rail-hint").textContent = railHint(); });
$("connect").addEventListener("click", () => {
  const family = railFamily(selectedRail());
  const wallets = family === "bitcoin" ? collectBtcWallets() : family === "solana" ? collectSolWallets() : collectWallets();
  if (wallets.length === 1 && !/iPhone|iPad|Android/i.test(navigator.userAgent)) {
    if (family === "bitcoin") return connectBtc(wallets[0]).catch((err) => setStatus(err.message || "Connect declined."));
    if (family === "solana") return connectSol(wallets[0]).catch((err) => setStatus(err.message || "Connect declined."));
    return connectWith(wallets[0].provider, wallets[0].name);
  }
  openModal();
});
$("modal-close").addEventListener("click", closeModal);
$("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
$("pay").addEventListener("click", async () => {
  if (paying) return;
  const text = $("line").value;
  const n = charsOf(text);
  if (n < MIN_CHARS) { setStatus("Write at least " + MIN_CHARS + " characters."); return; }
  if (n > MAX_CHARS) { setStatus("Cap is " + MAX_CHARS + " characters per turn."); return; }
  paying = true;
  paintWallet();
  try {
    const family = railFamily(selectedRail());
    const asset = family === "bitcoin" ? await payBitcoin(text) : family === "solana" ? await paySolana(text) : await payEvm(text);
    $("line").value = "";
    $("meter").textContent = "0 characters \u00b7 $0.00";
    setStatus("Paid in " + asset + ". Your line is in the book.", true);
  } catch (err) {
    setStatus(err && err.message ? err.message : "Payment declined.");
  } finally {
    paying = false;
    paintWallet();
  }
});
(async function boot() {
  try { spec = await fetchJson("/api/spec"); } catch { spec = null; }
  fillRails();
  paintWallet();
})();
