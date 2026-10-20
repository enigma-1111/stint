/* Story reader for /story. Moved verbatim from app.js so the human page (/) can be pay-only. */
const STORE = "stint.story.v2";
const PAGE = 10;
const OPENING = [
  "The road did not start in a city. It started where the last porch light gave up and the trees began to argue about the wind.",
  "A traveler walked it with one coin in a pocket and a story that was not finished. Every few miles a stranger would add a sentence, then vanish into the dark as if the dark had paid them.",
  "Tonight the road is waiting again. The next voice costs a penny a letter. Write carefully. The trees are listening.",
];
const $ = (id) => document.getElementById(id);
let paragraphs = [];
let page = 1;
let query = "";
let kindFilter = "all";
function kindOf(row) {
  const k = String((row && row.kind) || "").toLowerCase();
  if (k === "agent") return "agent";
  if (k === "opening") return "opening";
  return "human";
}
function filtered() {
  const q = query.trim().toLowerCase();
  return paragraphs.filter((p) => {
    const kind = kindOf(p);
    if (kindFilter === "human" && kind !== "human") return false;
    if (kindFilter === "agent" && kind !== "agent") return false;
    if (q && !String(p.text || "").toLowerCase().includes(q)) return false;
    return true;
  });
}
function highlight(src, q) {
  const p = document.createElement("p");
  p.className = "body";
  const low = src.toLowerCase();
  const needle = q.toLowerCase();
  let i = 0;
  while (i < src.length) {
    const hit = low.indexOf(needle, i);
    if (hit < 0) { p.appendChild(document.createTextNode(src.slice(i))); break; }
    if (hit > i) p.appendChild(document.createTextNode(src.slice(i, hit)));
    const mark = document.createElement("mark");
    mark.className = "mark-hit";
    mark.textContent = src.slice(hit, hit + needle.length);
    p.appendChild(mark);
    i = hit + needle.length;
  }
  return p;
}
function renderStory() {
  const rows = filtered();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  if (page > pages) page = pages;
  if (page < 1) page = 1;
  const start = (page - 1) * PAGE;
  const slice = rows.slice(start, start + PAGE);
  const root = $("story");
  root.innerHTML = "";
  if (!slice.length) {
    const p = document.createElement("p");
    p.textContent = query || kindFilter !== "all" ? "No lines match that filter." : "The story is still opening.";
    root.appendChild(p);
  } else {
    slice.forEach((row, i) => {
      const wrap = document.createElement("div");
      wrap.className = "passage" + (row.pending ? " pending" : "");
      const kind = kindOf(row);
      const abs = start + i;
      wrap.setAttribute("data-n", String(abs));
      if (row.hash) wrap.setAttribute("data-hash", row.hash);
      if (row.by) wrap.setAttribute("data-by", row.by);
      const meta = document.createElement("p");
      meta.className = "meta";
      const badge = document.createElement("span");
      badge.className = "badge " + kind;
      badge.textContent = kind === "agent" ? "Agent" : kind === "opening" ? "Opening" : "Human";
      meta.appendChild(badge);
      if (row.by && kind !== "opening") {
        const named = document.createElement("span");
        named.className = "by-name";
        named.textContent = row.by;
        meta.appendChild(named);
      }
      wrap.appendChild(meta);
      if (query) wrap.appendChild(highlight(String(row.text || ""), query));
      else {
        const body = document.createElement("p");
        body.className = "body";
        body.textContent = row.text;
        wrap.appendChild(body);
      }
      root.appendChild(wrap);
    });
  }
  const humans = paragraphs.filter((p) => kindOf(p) === "human").length;
  const agents = paragraphs.filter((p) => kindOf(p) === "agent").length;
  $("pager").textContent = paragraphs.length
    ? "Page " + page + " of " + pages + " \u00b7 " + rows.length + " shown \u00b7 " + humans + " human \u00b7 " + agents + " agent"
    : "";
  const last = paragraphs[paragraphs.length - 1];
  if ($("tail")) {
    $("tail").textContent = last && last.text
      ? "The story ends: \u201c" + String(last.text).slice(0, 180) + (last.text.length > 180 ? "\u2026" : "") + "\u201d"
      : "";
  }
  const nav = $("pages");
  nav.innerHTML = "";
  if (pages <= 1) return;
  const add = (label, target, on) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (on) b.className = "on";
    b.addEventListener("click", () => {
      page = target;
      renderStory();
      $("story").scrollIntoView({ block: "start", behavior: "smooth" });
    });
    nav.appendChild(b);
  };
  if (page > 1) add("First", 1, false);
  if (page > 1) add("Prev", page - 1, false);
  const from = Math.max(1, page - 2);
  const to = Math.min(pages, page + 2);
  for (let n = from; n <= to; n++) add(String(n), n, n === page);
  if (page < pages) add("Next", page + 1, false);
  if (page < pages) add("Last", pages, false);
}
function localRows() {
  try { return JSON.parse(localStorage.getItem(STORE) || "[]"); } catch { return []; }
}
function mergeRows(remote) {
  const seen = new Set();
  const out = [];
  remote.forEach((row) => {
    const text = String(row.text || "");
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push({ text, pending: false, hash: row.hash || "", kind: kindOf(row), by: row.by || "" });
  });
  localRows().forEach((row) => {
    const text = String(row.text || "");
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push({ text, pending: true, hash: row.hash || "", kind: kindOf(row) || "human", by: row.by || "" });
  });
  return out;
}
async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error("bad " + url);
  return res.json();
}
function pageForQuery() {
  const q = new URLSearchParams(location.search);
  const hash = q.get("h") || q.get("hash") || "";
  const n = parseInt(q.get("n") || "", 10);
  if (hash) {
    const i = paragraphs.findIndex((p) => p.hash && p.hash === hash);
    if (i >= 0) return Math.floor(i / PAGE) + 1;
  }
  if (Number.isFinite(n) && n >= 0) return Math.floor(n / PAGE) + 1;
  return 0;
}
function focusPassage() {
  const q = new URLSearchParams(location.search);
  const hash = q.get("h") || q.get("hash") || "";
  const n = parseInt(q.get("n") || "", 10);
  const root = $("story");
  if (!root) return;
  let hit = null;
  root.querySelectorAll(".passage").forEach((el) => {
    if (hash && el.getAttribute("data-hash") === hash) hit = el;
    if (!hit && Number.isFinite(n) && el.getAttribute("data-n") === String(n)) hit = el;
  });
  if (hit) {
    hit.classList.add("focus");
    hit.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}
async function loadStory(goLast) {
  let remote = [];
  try { remote = (await fetchJson("/api/story?t=" + Date.now())).paragraphs || []; } catch { remote = []; }
  if (!remote.length) {
    try {
      const data = await fetchJson("story.json?t=" + Date.now());
      remote = (data.paragraphs || []).map((text) => ({ text, pending: false, kind: "opening" }));
    } catch {
      remote = OPENING.map((text) => ({ text, pending: false, kind: "opening" }));
    }
  }
  if (!remote.length) remote = OPENING.map((text) => ({ text, pending: false, kind: "opening" }));
  paragraphs = mergeRows(remote);
  const want = pageForQuery();
  if (want) page = want;
  else if (goLast) page = Math.max(1, Math.ceil(filtered().length / PAGE));
  renderStory();
  focusPassage();
}
$("search").addEventListener("input", () => { query = $("search").value; page = 1; renderStory(); });
document.querySelectorAll("#chips .chip").forEach((btn) => {
  btn.addEventListener("click", () => {
    kindFilter = btn.getAttribute("data-kind") || "all";
    document.querySelectorAll("#chips .chip").forEach((b) => b.classList.toggle("on", b === btn));
    page = 1;
    renderStory();
  });
});
const latest = $("latest");
if (latest) latest.addEventListener("click", () => {
  page = Math.max(1, Math.ceil(filtered().length / PAGE));
  renderStory();
  $("story").scrollIntoView({ block: "end", behavior: "smooth" });
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") loadStory(false); });
window.addEventListener("pageshow", () => loadStory(false));
setInterval(() => loadStory(false), 8000);
loadStory(false);
