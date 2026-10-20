const rails = require("./rails");
const PAYOUT = rails.EVM_PAYOUT;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168".toLowerCase();
const GH_RAW = "https://raw.githubusercontent.com/enigma-1111/stint/main/chapters.json";
const GH_API = "https://api.github.com/repos/enigma-1111/stint/contents/chapters.json";

const OPENING = {
  title: "The road that kept going",
  paragraphs: [
    "The road did not start in a city. It started where the last porch light gave up and the trees began to argue about the wind.",
    "A traveler walked it with one coin in a pocket and a story that was not finished. Every few miles a stranger would add a sentence, then vanish into the dark as if the dark had paid them.",
    "Tonight the road is waiting again. The next voice costs a penny a letter. Write carefully. The trees are listening.",
  ],
};

const g = globalThis;
if (!g.__stintExtra) g.__stintExtra = [];

function extras() {
  return g.__stintExtra;
}

async function verifyPay(hash, chars, rail, asset) {
  return rails.verifyPay(hash, chars, rail, asset);
}

function ghHeaders() {
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "stint",
    "cache-control": "no-cache",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  if (token) headers.authorization = "Bearer " + token;
  return headers;
}

function parseChapters(data) {
  if (!data) return [];
  if (Array.isArray(data.chapters)) return data.chapters;
  if (data.content) {
    try {
      const parsed = JSON.parse(Buffer.from(String(data.content).replace(/\n/g, ""), "base64").toString("utf8"));
      return Array.isArray(parsed.chapters) ? parsed.chapters : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function remoteChapters() {
  try {
    const res = await fetch(GH_API + "?ref=main&t=" + Date.now(), {
      cache: "no-store",
      headers: ghHeaders(),
    });
    if (res.ok) {
      const chapters = parseChapters(await res.json());
      if (chapters.length) return chapters;
    }
  } catch {
    /* raw fallback */
  }
  try {
    const res = await fetch(GH_RAW + "?t=" + Date.now(), {
      cache: "no-store",
      headers: { accept: "application/json", "user-agent": "stint", "cache-control": "no-cache" },
    });
    if (!res.ok) return [];
    return parseChapters(await res.json());
  } catch {
    return [];
  }
}

class StoreError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 503;
  }
}

function storeToken() {
  return process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
}

// Read the durable store (chapters.json on main) with its blob sha.
// Throws instead of returning [] so callers can fail closed.
async function readStore() {
  if (!storeToken()) throw new StoreError("Story store is not configured.");
  let res;
  try {
    res = await fetch(GH_API + "?ref=main&t=" + Date.now(), { cache: "no-store", headers: ghHeaders() });
  } catch (err) {
    throw new StoreError("Story store unreachable.");
  }
  if (res.status === 404) return { chapters: [], sha: null };
  if (!res.ok) throw new StoreError("Story store read failed (" + res.status + ").");
  const file = await res.json().catch(() => null);
  if (!file || (!file.content && !file.sha)) throw new StoreError("Story store read failed.");
  return { chapters: parseChapters(file), sha: file.sha || null };
}

// Find an existing row that used this payment hash.
function findUsed(rows, hash) {
  const key = rails.hashKey(hash);
  if (!key) return null;
  return (rows || []).find((r) => r && r.hash && rails.hashKey(r.hash) === key) || null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Append a row to chapters.json with a sha-conditional PUT. On a sha conflict
// (409/422) re-read, re-check the hash, and retry. Never reports success
// unless GitHub accepted the write or the identical row is already stored.
// Returns { stored: true, existing } or throws StoreError.
async function persistChapter(row, opts) {
  const attempts = (opts && opts.attempts) || 5;
  let lastStatus = 0;
  for (let i = 0; i < attempts; i++) {
    const { chapters, sha } = await readStore();
    const used = findUsed(chapters, row.hash);
    if (used) {
      if (used.text === row.text) return { stored: true, existing: used };
      throw new StoreError("This payment hash was already used for another line.", 409);
    }
    const next = chapters.concat([row]);
    const body = {
      message: "stint: fold " + String(row.hash).slice(0, 10),
      content: Buffer.from(JSON.stringify({ chapters: next }, null, 2) + "\n", "utf8").toString("base64"),
      branch: "main",
    };
    if (sha) body.sha = sha;
    let put;
    try {
      put = await fetch(GH_API, {
        method: "PUT",
        headers: Object.assign(ghHeaders(), { "content-type": "application/json" }),
        body: JSON.stringify(body),
      });
    } catch (err) {
      lastStatus = 0;
      await sleep(300 * (i + 1) + Math.floor(Math.random() * 300));
      continue;
    }
    if (put.ok) return { stored: true, existing: null };
    lastStatus = put.status;
    // 409: sha mismatch (someone else wrote first). 422 can also signal a stale sha.
    if (put.status === 409 || put.status === 422 || put.status >= 500) {
      await sleep(300 * (i + 1) + Math.floor(Math.random() * 300));
      continue;
    }
    throw new StoreError("Story store write failed (" + put.status + ").");
  }
  throw new StoreError("Story store busy" + (lastStatus ? " (" + lastStatus + ")" : "") + ". Retry with the same hash.");
}

function normalizeKind(value) {
  const s = String(value || "").toLowerCase().trim();
  if (s === "agent") return "agent";
  if (s === "opening") return "opening";
  return "human";
}

function normalizeBy(value) {
  const s = String(value || "")
    .replace(/[^\w .+\-']/g, "")
    .trim()
    .slice(0, 32);
  return s || "anon";
}

function mergeBook(fileBook, fileChapters, remote, live) {
  const seen = new Set();
  const paragraphs = [];
  const opening = (fileBook && fileBook.paragraphs && fileBook.paragraphs.length)
    ? fileBook.paragraphs
    : OPENING.paragraphs;
  opening.forEach((t) => {
    const text = typeof t === "string" ? t : String((t && t.text) || "");
    if (!text || seen.has("t:" + text)) return;
    seen.add("t:" + text);
    paragraphs.push({ text, pending: false, kind: "opening", by: "" });
  });
  const remoteList = Array.isArray(remote) ? remote : [];
  const fileList = Array.isArray(fileChapters) ? fileChapters : [];
  const liveList = Array.isArray(live) ? live : [];
  const base = remoteList.length >= fileList.length ? remoteList : fileList;
  const rest = remoteList.length >= fileList.length ? fileList : remoteList;
  const paid = [].concat(base, rest, liveList).filter((row) => row && row.text);
  paid.forEach((row) => {
    const key = row.hash ? "h:" + row.hash : "t:" + row.text;
    if (seen.has(key) || seen.has("t:" + row.text)) return;
    seen.add(key);
    seen.add("t:" + row.text);
    const kind = normalizeKind(row.kind);
    paragraphs.push({
      text: row.text,
      pending: false,
      hash: row.hash || "",
      kind,
      by: normalizeBy(row.by),
      rail: row.rail || "",
      asset: row.asset || "",
      held: Boolean(row.held),
      at: row.at || "",
    });
  });
  return {
    title: (fileBook && fileBook.title) || OPENING.title,
    count: paragraphs.length,
    humans: paragraphs.filter((p) => p.kind === "human").length,
    agents: paragraphs.filter((p) => p.kind === "agent").length,
    paragraphs,
  };
}

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Cache-Control", "no-store");
}

module.exports = {
  PAYOUT,
  USDG,
  OPENING,
  extras,
  verifyPay,
  remoteChapters,
  readStore,
  findUsed,
  persistChapter,
  StoreError,
  mergeBook,
  normalizeKind,
  normalizeBy,
  cors,
};
