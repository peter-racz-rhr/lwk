"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let state = { videos: [], jobs: [], checks: {}, ig: {}, posting: {} };
let stats = {};
let page = "overview";
let agentReady = false; // the assistant panel code runs after the first setPage
let filter = "all";
let loaded = false;
let current = null;
let skew = 0;
let dragging = false;

async function api(path, body) {
  const res = await fetch(path, body === undefined ? { cache: "no-store" } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  if (data.undo) {  // the change can be taken back: the next toast gets an Undo button (or show one if the caller doesn't toast)
    const mine = pendingUndo = { label: data.undo };
    setTimeout(() => { if (pendingUndo === mine) toast(data.undo); }, 60);
  }
  return data;
}
let pendingUndo = null;
function toast(msg) {
  const t = $("#toast"), withUndo = !!pendingUndo;
  pendingUndo = null;
  t.innerHTML = esc(msg) + (withUndo ? `<button class="toast-undo" type="button">Undo</button>` : "");
  t.classList.toggle("act", withUndo);
  t.classList.add("on");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("on", "act"), withUndo ? 7000 : 2600);
}
async function undo() {
  try {
    const d = await api("/api/undo", {});
    toast(`Undone: ${d.undone.toLowerCase()}`);
    refresh(true);
  } catch (err) { toast(err.message); }
}
document.addEventListener("click", (e) => { if (e.target.closest(".toast-undo")) { $("#toast").classList.remove("on", "act"); undo(); } });
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !e.target.closest("input, textarea, [contenteditable]")) { e.preventDefault(); undo(); }
});

/* ---------- helpers ---------- */
const now = () => Date.now() / 1000 + skew;
const pad = (n) => String(n).padStart(2, "0");
const hm = (ts) => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayKey = (ts) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localInput = (ts) => `${dayKey(ts)}T${hm(ts)}`;
const fmt = (n) => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e4 ? Math.round(n / 1e3) + "K" : Math.round(n).toLocaleString();
const pct = (x) => x == null || !isFinite(x) ? "—" : (x * 100).toFixed(x < .1 ? 1 : 0) + "%";
function dayLabel(ts) {
  const k = dayKey(ts);
  if (k === dayKey(now())) return "Today";
  if (k === dayKey(now() + 86400)) return "Tomorrow";
  if (k === dayKey(now() - 86400)) return "Yesterday";
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}
function shortDay(ts) {
  const k = dayKey(ts);
  if (k === dayKey(now())) return "Today";
  if (k === dayKey(now() + 86400)) return "Tmrw";
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "short" });
}
function until(ts) {
  let s = Math.max(0, Math.round(ts - now()));
  if (s < 60) return "any moment";
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
}
const num = (v) => v.id.split("-")[0];
const isPosting = (v) => !!(state.posting || {})[v.id];
const scheduled = () => state.videos.filter((v) => !v.posted && v.scheduled_at).sort((a, b) => a.scheduled_at - b.scheduled_at);
const ready = () => state.videos.filter((v) => !v.posted && !v.scheduled_at);
const posted = () => state.videos.filter((v) => v.posted).sort((a, b) => (b.posted_at || 0) - (a.posted_at || 0));
const media = () => (stats.media || []).slice().sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
const byMedia = (id) => state.videos.find((v) => v.media_id && v.media_id === id);
const mediaOf = (v) => v && v.media_id ? (stats.media || []).find((m) => m.id === v.media_id) : null;
const interactions = (m) => m.total_interactions ?? ((m.like_count || 0) + (m.comments_count || 0) + (m.shares || 0) + (m.saved || 0));
const hasInsights = () => (stats.media || []).some((m) => m.views != null || m.reach != null);

/* ---------- tooltip ---------- */
const tip = $("#tip");
function showTip(e, html) {
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (y + r.height > innerHeight - 8) y = e.clientY - r.height - 14;
  tip.style.left = x + "px";
  tip.style.top = y + "px";
}
const hideTip = () => { tip.hidden = true; };
document.addEventListener("mousemove", (e) => {
  const t = e.target.closest("[data-tip]");
  if (t) showTip(e, tips[t.dataset.tip] || ""); else hideTip();
});
let tips = {};

/* ---------- charts (inline SVG) ---------- */
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
// Smooth line through points that never overshoots (monotone cubic), so a dip never draws below zero.
function smoothPath(p) {
  const n = p.length, f = (v) => v.toFixed(1);
  if (n < 2) return n ? `M${f(p[0][0])},${f(p[0][1])}` : "";
  const dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = p[i + 1][0] - p[i][0]; m[i] = (p[i + 1][1] - p[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], q = a * a + b * b;
    if (q > 9) { const k = 3 / Math.sqrt(q); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${f(p[0][0])},${f(p[0][1])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${f(p[i][0] + h)},${f(p[i][1] + t[i] * h)} ${f(p[i + 1][0] - h)},${f(p[i + 1][1] - t[i + 1] * h)} ${f(p[i + 1][0])},${f(p[i + 1][1])}`;
  }
  return d;
}
// Tick values for an axis from 0 to max: whole numbers when the range is small, so no "1, 1, 0" labels.
function ticksFor(max) {
  if (max <= 4) return Array.from({ length: max + 1 }, (_, i) => i);
  return [0, max / 2, max];
}
function niceTop(v) {
  if (v <= 4) return Math.max(1, Math.ceil(v));
  const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => n <= k) * p;
}
const niceInt = niceTop;

// Curve chart. `up` series rise from the baseline; `down` series mirror below it (a comparison, like posted vs scheduled).
// The first `up` series leads: thicker line, a soft fill and an end dot. The others are thinner.
function curveChart(el, rows, { up, down = [], empty, aria, tip, today, height }) {
  if (!rows.length) return void (el.innerHTML = `<div class="chart-empty">${empty}</div>`);
  const W = Math.max(320, el.clientWidth || 720), H = height || (down.length ? 260 : 250), P = { l: 44, r: 14, t: 14, b: 28 };
  const plotW = W - P.l - P.r, plotH = H - P.t - P.b, n = rows.length;
  const val = (r, s) => +r[s.key] || 0;
  const peak = (ss) => Math.max(0, ...rows.flatMap((r) => ss.map((s) => val(r, s))));
  const Mu = niceInt(Math.max(peak(up), 1)), Md = down.length ? niceInt(Math.max(peak(down), 1)) : 1;
  const y0 = down.length ? P.t + plotH / 2 : P.t + plotH, half = down.length ? plotH / 2 : plotH;
  const X = (i) => P.l + plotW * (n === 1 ? .5 : i / (n - 1));
  const Yu = (v) => y0 - v / Mu * half, Yd = (v) => y0 + v / Md * half;
  let g = "";
  const tk = [...ticksFor(Mu).filter(Boolean).map((v) => [Yu(v), fmt(v)]), ...(down.length ? ticksFor(Md).filter(Boolean).map((v) => [Yd(v), fmt(v)]) : [])];
  [0].forEach(() => {
    tk.forEach(([y, l]) => {
      g += `<line class="grid-l" x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}"/><text class="axis-t" x="${P.l - 10}" y="${y + 4}" text-anchor="end">${l}</text>`;
    });
  });
  g += `<line class="base-l" x1="${P.l}" x2="${W - P.r}" y1="${y0}" y2="${y0}"/><text class="axis-t" x="${P.l - 10}" y="${y0 + 4}" text-anchor="end">0</text>`;
  if (today != null && today >= 0) g += `<line class="today-l" x1="${X(today)}" x2="${X(today)}" y1="${P.t - 4}" y2="${H - P.b}"/>`;
  const draw = (s, Y, lead, fill) => {
    const pts = rows.map((r, i) => [X(i), Y(val(r, s))]);
    const line = smoothPath(pts);
    let out = "";
    if (lead || fill) out += `<path d="${line}L${pts[n - 1][0].toFixed(1)},${y0}L${pts[0][0].toFixed(1)},${y0}Z" fill="${s.color}" opacity="${lead ? .12 : .08}"/>`;
    out += `<path d="${line}" fill="none" stroke="${s.color}" stroke-width="${lead ? 2.25 : 1.5}" opacity="${lead ? 1 : .8}" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (lead || n === 1) { const [x, y] = pts[n - 1]; out += `<circle cx="${x}" cy="${y}" r="3.5" fill="${s.color}" stroke="var(--panel)" stroke-width="2"/>`; }
    return out;
  };
  // draw the quiet series first so the lead sits on top
  up.slice(1).forEach((s) => g += draw(s, Yu, false));
  down.forEach((s, k) => g += draw(s, Yd, false, k === 0));
  g += draw(up[0], Yu, true);
  const seg = plotW / Math.max(1, n - 1);
  rows.forEach((r, i) => {
    const id = `c${el.id}${i}`;
    tips[id] = tip(r);
    const x = n === 1 ? P.l : Math.max(P.l, X(i) - seg / 2), w = n === 1 ? plotW : Math.min(seg, W - P.r - x);
    g += `<rect class="hit" data-tip="${id}" data-open="${esc(r._vid || "")}" data-link="${esc(r.permalink || "")}" x="${x}" y="${P.t}" width="${w}" height="${plotH}"/>`;
  });
  // about six x labels, never the same text twice in a row
  const every = Math.max(1, Math.ceil(n / 6));
  let lastLbl = null;
  rows.forEach((r, i) => {
    const isToday = i === today;
    if (!isToday && (i % every || (today != null && Math.abs(i - today) < every / 2))) return;
    const lbl = isToday ? "today" : r._x;
    if (lbl === lastLbl) return;
    lastLbl = lbl;
    const anchor = n > 1 && i === 0 ? "start" : n > 1 && i === n - 1 ? "end" : "middle";
    g += `<text class="axis-t${isToday ? " now" : ""}" x="${X(i)}" y="${H - 8}" text-anchor="${anchor}">${esc(lbl)}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${g}</svg>`;
}

function lineChart(el, pts) {
  const W = Math.max(280, el.clientWidth || 360), H = 200, P = { l: 48, r: 14, t: 14, b: 28 };
  const vals = pts.map((p) => p.v);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const step = niceTop(Math.max(1, (hi - lo) / 3));
  const min = Math.max(0, Math.floor(lo / step) * step), max = Math.max(min + step, Math.ceil(hi / step) * step + (hi % step === 0 ? step : 0));
  const X = (i) => P.l + (W - P.l - P.r) * (pts.length === 1 ? .5 : i / (pts.length - 1));
  const Y = (v) => P.t + (H - P.t - P.b) * (1 - (v - min) / (max - min));
  let g = "";
  for (let v = min + step; v <= max + 1e-9; v += step) {
    const y = Y(v);
    g += `<line class="grid-l" x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}"/><text class="axis-t" x="${P.l - 10}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`;
  }
  g += `<line class="base-l" x1="${P.l}" x2="${W - P.r}" y1="${Y(min)}" y2="${Y(min)}"/><text class="axis-t" x="${P.l - 10}" y="${Y(min) + 4}" text-anchor="end">${fmt(min)}</text>`;
  const p = pts.map((q, i) => [X(i), Y(q.v)]), d = smoothPath(p), base = Y(min);
  g += `<path d="${d}L${p[p.length - 1][0].toFixed(1)},${base}L${p[0][0].toFixed(1)},${base}Z" fill="var(--s1)" opacity=".12"/>`;
  g += `<path d="${d}" fill="none" stroke="var(--s1)" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>`;
  const last = p[p.length - 1];
  g += `<circle cx="${last[0]}" cy="${last[1]}" r="3.5" fill="var(--s1)" stroke="var(--panel)" stroke-width="2"/>`;
  const seg = (W - P.l - P.r) / Math.max(1, pts.length - 1);
  pts.forEach((q, i) => {
    const id = `f${i}`;
    tips[id] = `<b>${fmt(q.v)} followers</b><br><span class="muted">${esc(q.label)}</span>`;
    g += `<rect class="hit" data-tip="${id}" x="${Math.max(P.l, X(i) - seg / 2)}" y="${P.t}" width="${seg}" height="${H - P.t - P.b}"/>`;
  });
  [0, pts.length - 1].forEach((i) => { if (pts[i]) g += `<text class="axis-t" x="${X(i)}" y="${H - 8}" text-anchor="${i ? "end" : "start"}">${esc(pts[i].label)}</text>`; });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Followers over time">${g}</svg>`;
}

function rhythmChart(el) {
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - 27);
  const days = [];
  for (let i = 0; i < 42; i++) { const d = new Date(start); d.setDate(start.getDate() + i); days.push({ ts: d.getTime() / 1000, posted: 0, sched: 0 }); }
  const idx = (ts) => days.findIndex((d) => dayKey(d.ts) === dayKey(ts));
  const postedTimes = (stats.media || []).length ? stats.media.map((m) => new Date(m.timestamp).getTime() / 1000) : posted().map((v) => v.posted_at).filter(Boolean);
  postedTimes.forEach((t) => { const i = idx(t); if (i >= 0) days[i].posted++; });
  scheduled().forEach((v) => { const i = idx(v.scheduled_at); if (i >= 0) days[i].sched++; });
  days.forEach((d, i) => {
    d._x = new Date(d.ts * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const wk = days.slice(Math.max(0, i - 6), i + 1);
    d.posted7 = wk.reduce((s, x) => s + x.posted, 0); d.sched7 = wk.reduce((s, x) => s + x.sched, 0);
  });
  el.innerHTML = `<div class="legend" style="margin-bottom:8px"><span><i style="background:var(--s3)"></i>Posted, above</span><span><i style="background:var(--s1)"></i>Scheduled, below</span></div><div id="ch-rhythm-svg"></div><p class="muted small" style="margin-top:4px">Each point counts the posts in the 7 days up to that day</p>`;
  curveChart($("#ch-rhythm-svg"), days, {
    up: [{ key: "posted7", color: "var(--s3)" }], down: [{ key: "sched7", color: "var(--s1)" }],
    empty: "", aria: "Posts per day: posted above the line, scheduled below", today: idx(now()), height: 200,
    tip: (d) => `<b>${esc(dayLabel(d.ts))}</b><div class="row-t"><span><i style="background:var(--s3)"></i>Posted that day</span><b>${d.posted}</b></div><div class="row-t"><span><i style="background:var(--s1)"></i>Scheduled that day</span><b>${d.sched}</b></div><div class="row-t"><span class="muted">Last 7 days</span><b>${d.posted7} · ${d.sched7}</b></div>` });
}

const BIO_LINK = "play.fragle.workers.dev/ig";
// Visits through the bio link and games started, per day, from the game's own counter (daily totals only).
function bioPanel() {
  const rows = (stats.game && stats.game.rows) || [];
  const n = (day, src, ev) => rows.reduce((t, r) => t + (r.day === day && (src === "*" ? true : src === "!ig" ? r.src !== "ig" : r.src === src) && r.ev === ev ? r.n : 0), 0);
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5), key = d.toISOString().slice(0, 10);
    days.push({ ts: d.getTime() / 1000, key, _x: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      visits: n(key, "ig", "visit"), igPlays: n(key, "ig", "play"), igDone: n(key, "ig", "finish"), otherPlays: n(key, "!ig", "play") });
  }
  const C = { visits: "var(--s1)", igPlays: "var(--s3)", otherPlays: "var(--muted)" };
  $("#bio-legend").innerHTML = `<span><i style="background:${C.visits}"></i>Link visits</span><span><i style="background:${C.igPlays}"></i>Games from Instagram</span><span><i style="background:${C.otherPlays}"></i>Other games, below</span>`;
  const any = days.some((d) => d.visits || d.igPlays || d.otherPlays);
  curveChart($("#ch-bio"), any ? days : [], {
    up: [{ key: "visits", color: C.visits }, { key: "igPlays", color: C.igPlays }], down: [{ key: "otherPlays", color: C.otherPlays }],
    aria: "Bio link visits and games started per day", height: 220,
    empty: `No visits yet. Put <b>${BIO_LINK}</b> in your Instagram bio, and every visit and game from it shows up here`,
    tip: (d) => `<b>${esc(dayLabel(d.ts))}</b><div class="row-t"><span><i style="background:${C.visits}"></i>Link visits</span><b>${d.visits}</b></div><div class="row-t"><span><i style="background:${C.igPlays}"></i>Games from Instagram</span><b>${d.igPlays}</b></div><div class="row-t"><span class="muted">Finished</span><b>${d.igDone}</b></div><div class="row-t"><span><i style="background:${C.otherPlays}"></i>Other games</span><b>${d.otherPlays}</b></div>` });
  const wk = days.slice(-7), sum = (k) => wk.reduce((t, d) => t + d[k], 0);
  const v = sum("visits"), p = sum("igPlays"), f = sum("igDone");
  const rate = (a, b) => b ? Math.round(a / b * 100) + "%" : "—";
  $("#ov-bio").innerHTML = `<div class="funnel">
      <div><span>Link visits</span><b>${fmt(v)}</b><small></small></div>
      <div><span>Started a game</span><b>${fmt(p)}</b><small>${rate(p, v)} of visits</small></div>
      <div><span>Finished a game</span><b>${fmt(f)}</b><small>${rate(f, p)} of starts</small></div></div>
    <div class="bio-link"><code>${BIO_LINK}</code><button class="btn" id="bio-copy">Copy</button></div>
    <p class="muted small">Use this as the link in your Instagram bio. It opens the game and counts the visit.${stats.game && stats.game.error ? " Couldn't reach the game's counter just now." : ""}</p>`;
  $("#bio-copy").onclick = () => navigator.clipboard.writeText("https://" + BIO_LINK).then(() => toast("Link copied"), () => toast("Couldn't copy"));
}

/* ---------- overview ---------- */
const ENG = [
  { key: "like_count", name: "Likes", color: "var(--s1)" },
  { key: "comments_count", name: "Comments", color: "var(--s2)" },
  { key: "shares", name: "Shares", color: "var(--s3)" },
  { key: "saved", name: "Saves", color: "var(--s4)" },
];
function mediaRows(n) {
  return media().slice(-n).map((m) => {
    const v = byMedia(m.id);
    const t = new Date(m.timestamp).getTime() / 1000;
    return { ...m, _vid: v ? v.id : "", _x: new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      _title: v ? v.hook : (m.caption || "").split("\n")[0].slice(0, 70) || "Reel" };
  });
}
function renderOverview() {
  const ig = state.ig || {}, acc = stats.account || {};
  $("#connect-banner").hidden = !!ig.connected;
  const when = stats.fetched_at ? `Numbers from ${dayLabel(stats.fetched_at).toLowerCase()} at ${hm(stats.fetched_at)}` : ig.connected ? "Fetching your numbers…" : "Connect Instagram to see your numbers";
  $("#ov-sub").textContent = (ig.connected ? "@" + ig.username + " · " : "") + when;
  $("#ov-refresh").hidden = !ig.connected;
  $("#ov-badge").hidden = !ig.connected;
  $("#ov-refresh").disabled = !!stats.refreshing;
  const note = $("#ov-note");
  if (ig.connected && stats.error) { note.hidden = false; note.innerHTML = `<b>Couldn't load numbers:</b> ${esc(stats.error)}`; }
  else if (ig.connected && stats.insights_error && (stats.media || []).length) {
    note.hidden = false;
    note.innerHTML = `<b>Views, reach, shares and saves are hidden by Meta.</b> To see them, add the <code>instagram_business_manage_insights</code> permission in your Meta app, make a new token and connect again. Likes and comments work already.`;
  } else note.hidden = true;

  const ms = media(), last30 = ms.filter((m) => new Date(m.timestamp).getTime() / 1000 > now() - 30 * 86400);
  const hist = stats.history || [];
  const weekAgo = hist.find((h) => h.date >= dayKey(now() - 7 * 86400));
  const folDelta = acc.followers_count != null && weekAgo && weekAgo.followers != null ? acc.followers_count - weekAgo.followers : null;
  const views30 = last30.reduce((s, m) => s + (m.views || 0), 0);
  const inter30 = last30.reduce((s, m) => s + interactions(m), 0);
  const er = hasInsights() && views30 ? inter30 / views30 : null;
  const kp = [
    ["Followers", ig.connected ? fmt(acc.followers_count) : "—", folDelta == null ? (ig.connected ? "tracking from today" : "not connected") : `${folDelta >= 0 ? "+" : ""}${folDelta} this week`, folDelta > 0],
    hasInsights() ? ["Views, 30 days", fmt(views30), `${last30.length} Reels`] : ["Likes, 30 days", ig.connected ? fmt(last30.reduce((s, m) => s + (m.like_count || 0), 0)) : "—", `${last30.length} Reels`],
    er != null ? ["Engagement rate", pct(er), "interactions ÷ views"] : ["Avg. likes per Reel", ms.length ? fmt(ms.reduce((s, m) => s + (m.like_count || 0), 0) / ms.length) : "—", `${ms.length} Reels counted`],
    ["Scheduled", String(scheduled().length), scheduled().length ? `until ${dayLabel(scheduled().slice(-1)[0].scheduled_at)}` : `${ready().length} ready to schedule`],
  ];
  const KI = [
    ["blue", '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>'],
    ["pink", '<path d="M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z"/>'],
    ["green", '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'],
    ["amber", '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'],
  ];
  $("#kpis").innerHTML = kp.map(([t, v, s, up], i) => `<dl class="kpi"><dt><span class="ki ${KI[i][0]}"><svg viewBox="0 0 24 24" aria-hidden="true">${KI[i][1]}</svg></span>${t}</dt><dd>${esc(v)}</dd><small class="${up ? "up" : ""}">${esc(s)}</small></dl>`).join("");

  tips = {};
  const rows = mediaRows(20);
  const vk = hasInsights() ? "views" : "like_count";
  $("#views-sub").textContent = hasInsights() ? "last 20 Reels" : "likes shown until views are allowed";
  $("#views-sub").previousElementSibling.textContent = hasInsights() ? "Views per Reel" : "Likes per Reel";
  curveChart($("#ch-views"), rows, {
    up: [{ key: vk, color: "var(--s1)" }], aria: hasInsights() ? "Views per Reel" : "Likes per Reel",
    empty: ig.connected ? "No Reels on the account yet" : "Connect Instagram to see how each Reel does",
    tip: (r) => `<b>${esc(r._title)}</b><br><span class="muted">${esc(r._x)}</span><div class="row-t"><span>Views</span><b>${fmt(r.views)}</b></div><div class="row-t"><span>Reach</span><b>${fmt(r.reach)}</b></div><div class="row-t"><span>Likes</span><b>${fmt(r.like_count)}</b></div>`,
  });
  const series = hasInsights() ? ENG : ENG.slice(0, 2);
  $("#eng-legend").innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("");
  // mirrored: likes above the line, the rarer actions (comments, shares, saves) below on their own scale
  const engUp = series.filter((x) => x.key === "like_count"), engDown = series.filter((x) => x.key !== "like_count");
  curveChart($("#ch-eng"), rows, { up: engUp, down: engDown, aria: "Engagement per Reel", empty: ig.connected ? "No Reels yet" : "Connect Instagram to see likes, comments, shares and saves",
    tip: (r) => `<b>${esc(r._title)}</b><br><span class="muted">${esc(r._x)}</span>` + series.map((x) => `<div class="row-t"><span><i style="background:${x.color}"></i>${x.name}</span><b>${fmt(r[x.key] || 0)}</b></div>`).join("") });

  const fol = $("#ch-fol");
  const pts = hist.filter((h) => h.followers != null).map((h) => ({ v: h.followers, label: new Date(h.date + "T12:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }) }));
  if (!ig.connected) fol.innerHTML = `<div class="chart-empty">Connect Instagram to track followers</div>`;
  else if (pts.length < 2) fol.innerHTML = `<div class="chart-empty"><div><div class="hero-n">${fmt(acc.followers_count)}</div><p class="muted">followers now. The line starts growing tomorrow: the app saves a snapshot every day it's open.</p></div></div>`;
  else lineChart(fol, pts.slice(-60));

  const sch = scheduled(), nxt = sch[0];
  $("#ov-next").innerHTML = nxt ? `
    <button class="next-card" data-open="${esc(nxt.id)}"><img src="${esc(nxt.poster)}" alt="">
      <div><span class="eyebrow">${isPosting(nxt) ? "Posting now" : nxt.scheduled_at < now() ? "Overdue · goes out next" : "Next post"}</span>
      <span class="big" data-count="${nxt.scheduled_at}">${isPosting(nxt) ? esc(state.posting[nxt.id].step) : until(nxt.scheduled_at)}</span>
      <span class="when">${esc(dayLabel(nxt.scheduled_at))} · ${hm(nxt.scheduled_at)}</span><p>${esc(nxt.hook)}</p></div></button>
    <div class="next-list">${sch.slice(1, 6).map((v) => `<button data-open="${esc(v.id)}"><b>${esc(shortDay(v.scheduled_at))} ${hm(v.scheduled_at)}</b><span>${esc(v.hook)}</span></button>`).join("")}</div>`
    : `<p class="empty-s">Nothing scheduled. Open <button class="link" data-goto="posts">Posts</button> and drag videos onto the calendar.</p>`;

  const total = state.videos.length || 1, rd = ready().length, sc = sch.length, ps = posted().length;
  $("#ov-pipe").innerHTML = `<div class="hero-n">${state.videos.length}</div><p class="muted">videos in your library</p>
    <div class="pipe-bar">${[[ps, "var(--s3)"], [sc, "var(--s4)"], [rd, "var(--s1)"]].filter(([n]) => n).map(([n, c]) => `<i style="width:${n / total * 100}%;background:${c}"></i>`).join("")}</div>
    <div class="pipe-rows"><div><i style="background:var(--s3)"></i><span>Posted</span><b>${ps}</b></div><div><i style="background:var(--s4)"></i><span>Scheduled</span><b>${sc}</b></div><div><i style="background:var(--s1)"></i><span>Ready</span><b>${rd}</b></div></div>
    ${rd < 5 ? `<p class="muted" style="margin-top:12px">Running low. <button class="link" data-goto="create">Make more</button></p>` : ""}`;

  rhythmChart($("#ch-rhythm"));
  bioPanel();

  const top = ms.slice().sort((a, b) => (b.views ?? b.like_count ?? 0) - (a.views ?? a.like_count ?? 0)).slice(0, 10);
  $("#ov-top").innerHTML = top.length ? `<table><thead><tr><th>Reel</th><th>Status</th><th>Posted</th><th>Views</th><th>Reach</th><th>Likes</th><th>Comments</th><th>Shares</th><th>Saves</th><th>Eng. rate</th></tr></thead><tbody>${top.map((m) => {
    const v = byMedia(m.id), t = new Date(m.timestamp).getTime() / 1000;
    const title = v ? v.hook : (m.caption || "Reel").split("\n")[0];
    const c = (x) => x == null ? `<td class="na">—</td>` : `<td>${fmt(x)}</td>`;
    return `<tr><td><div class="post"><img src="${esc(v ? v.poster : m.thumbnail_url || "")}" alt=""><a href="${esc(m.permalink)}" target="_blank" rel="noopener">${esc(title)}</a></div></td><td><span class="spill ok">Live</span></td><td>${esc(dayLabel(t))}</td>${c(m.views)}${c(m.reach)}${c(m.like_count)}${c(m.comments_count)}${c(m.shares)}${c(m.saved)}<td>${m.views ? pct(interactions(m) / m.views) : "—"}</td></tr>`;
  }).join("")}</tbody></table>` : `<p class="empty-s">${ig.connected ? "Your Reels show up here once they're posted." : "Connect Instagram to rank your Reels."}</p>`;
}
$("#ov-refresh").addEventListener("click", async (e) => {
  const btn = e.currentTarget; btn.disabled = true;
  try { stats = await api("/api/stats/refresh", {}); toast(stats.error ? stats.error : "Numbers updated"); } catch (err) { toast(err.message); }
  btn.disabled = false;
  render();
});
async function loadStats() { try { stats = await api("/api/stats"); if (loaded) render(); } catch {} }

/* ---------- posts calendar ---------- */
const HOUR = 56;
let weekStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; })();
let calScrolled = false;
const dayDate = (i) => { const d = new Date(weekStart); d.setDate(d.getDate() + i); return d; };

let selecting = false;
const selected = new Set();
function renderSel() {
  $("#sel-bar").hidden = !selecting;
  $("#sel-mode").setAttribute("aria-pressed", String(selecting));
  $("#sel-mode").textContent = selecting ? "Selecting…" : "Select";
  $("#cal").classList.toggle("selecting", selecting);
  $("#sel-n").textContent = `${selected.size} selected`;
  $("#sel-remove").disabled = !selected.size;
  $$(".ev[data-open], .mev[data-open]").forEach((el) => el.classList.toggle("sel", selected.has(el.dataset.open)));
}
function setSelecting(on) { selecting = on; if (!on) selected.clear(); renderSel(); }
$("#sel-mode").addEventListener("click", () => setSelecting(!selecting));
$("#sel-cancel").addEventListener("click", () => setSelecting(false));
$("#sel-week").addEventListener("click", () => {
  const a = weekStart.getTime() / 1000, b = a + 7 * 86400;
  scheduled().filter((v) => v.scheduled_at >= a && v.scheduled_at < b && !isPosting(v)).forEach((v) => selected.add(v.id));
  renderSel();
});
$("#sel-all").addEventListener("click", () => { scheduled().filter((v) => !isPosting(v)).forEach((v) => selected.add(v.id)); renderSel(); });
$("#sel-remove").addEventListener("click", async () => {
  if (!selected.size) return;
  const ids = [...selected];
  try {
    const r = await api("/api/schedule/clear", { ids });
    toast(`Took ${r.removed} post${r.removed === 1 ? "" : "s"} off the calendar`);
  } catch (err) { toast(err.message); }
  setSelecting(false);
  refresh(true);
});

const EVH = HOUR * .75; // a post block is drawn 45 minutes tall
let calView = (() => { try { return localStorage.getItem("fragle-calview") === "month" ? "month" : "week"; } catch { return "week"; } })();
let monthStart = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); })();
const cloudIds = () => (state.cloud || {}).uploaded || [];
function calItems() {
  return [...scheduled().map((v) => ({ v, t: v.scheduled_at, kind: "sched" })),
          ...posted().filter((v) => v.posted_at).map((v) => ({ v, t: v.posted_at, kind: "posted" }))].sort((a, b) => a.t - b.t);
}
function evKind(it) {
  const p = isPosting(it.v);
  return it.kind === "posted" ? "posted" : p ? "posting" : it.t < now() ? "late" : "";
}
// side-by-side columns for posts whose blocks overlap, like Google Calendar
function layoutDay(items) {
  const out = []; let cluster = [], cols = [], end = -1;
  const flush = () => { cluster.forEach((x) => x.n = cols.length); cluster = []; cols = []; };
  for (const it of items) {
    const d = new Date(it.t * 1000), top = (d.getHours() * 60 + d.getMinutes()) / 60 * HOUR;
    if (top >= end) flush();
    let c = cols.findIndex((b) => b <= top);
    if (c < 0) { c = cols.length; cols.push(0); }
    cols[c] = top + EVH; end = Math.max(end, top + EVH);
    const x = { ...it, top, c }; cluster.push(x); out.push(x);
  }
  flush();
  return out;
}
function renderCalendar() {
  $$(".seg [data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === calView)));
  $("#cal-scroll").hidden = calView !== "week";
  $("#cal-month").hidden = calView !== "month";
  $("#cal").classList.toggle("month", calView === "month");
  if (calView === "month") renderMonth(); else renderWeek();
  renderSel();
  renderTray();
}
function renderWeek() {
  const end = dayDate(6);
  const f = (d, o) => d.toLocaleDateString(undefined, o);
  $("#cal-range").textContent = weekStart.getMonth() === end.getMonth() ? f(weekStart, { month: "long", year: "numeric" })
    : weekStart.getFullYear() === end.getFullYear() ? `${f(weekStart, { month: "short" })} – ${f(end, { month: "short", year: "numeric" })}`
    : `${f(weekStart, { month: "short", year: "numeric" })} – ${f(end, { month: "short", year: "numeric" })}`;
  const all = calItems(), todayK = dayKey(now());
  let head = `<div class="tz">${esc(Intl.DateTimeFormat().resolvedOptions().timeZone.split("/").pop().replace(/_/g, " "))}</div>`;
  let body = `<div class="hours">${Array.from({ length: 24 }, (_, h) => h ? `<span style="top:${h * HOUR}px">${pad(h)}:00</span>` : "").join("")}</div>`;
  for (let i = 0; i < 7; i++) {
    const d = dayDate(i), ts = d.getTime() / 1000, k = dayKey(ts), past = ts + 86400 < now();
    const items = all.filter((it) => dayKey(it.t) === k);
    head += `<div class="dh ${k === todayK ? "today" : ""} ${past ? "past" : ""}"><span>${f(d, { weekday: "short" })}</span><b>${d.getDate()}</b><small>${items.length ? `${items.length} post${items.length > 1 ? "s" : ""}` : ""}</small></div>`;
    const evs = layoutDay(items).map((it) => {
      const v = it.v, cls = evKind(it), drag = it.kind === "sched" && cls !== "posting";
      return `<div class="ev ${cls} ${it.n > 1 ? "narrow" : ""}" role="button" tabindex="0" data-open="${esc(v.id)}" ${drag ? `draggable="true" data-drag="${esc(v.id)}"` : ""}
        style="top:${it.top}px;left:calc(${it.c / it.n * 100}% + 2px);width:calc(${100 / it.n}% - 6px)" title="${esc(hm(it.t) + " · " + v.hook)}">${drag ? `<span class="tick" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>` : ""}<img src="${esc(v.poster)}" alt=""><div><span class="t">${esc(v.hook)}</span><b>${hm(it.t)}${cls === "posted" ? " · posted" : cls === "posting" ? " · posting" : cls === "late" ? " · overdue" : ""}${drag && cloudIds().includes(v.id) ? '<span class="cl" title="Uploaded to the cloud poster"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4 4 0 0 1-.5-7.97A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/></svg></span>' : ""}</b></div></div>`;
    }).join("");
    const nowLine = k === todayK ? `<div class="now-line" style="top:${(new Date().getHours() * 60 + new Date().getMinutes()) / 60 * HOUR}px"></div>` : "";
    body += `<div class="daycol ${past ? "past" : ""} ${k === todayK ? "today" : ""}" data-day="${i}">${evs}${nowLine}</div>`;
  }
  $("#cal-head").innerHTML = head;
  $("#cal-body").innerHTML = body;
  if (!calScrolled && page === "posts") {
    const first = scheduled().find((v) => v.scheduled_at >= weekStart.getTime() / 1000);
    $("#cal-scroll").scrollTop = Math.max(0, (first ? new Date(first.scheduled_at * 1000).getHours() - 2 : 8) * HOUR);
    calScrolled = true;
  }
}
function renderMonth() {
  $("#cal-range").textContent = monthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const start = new Date(monthStart); start.setDate(1 - ((monthStart.getDay() + 6) % 7));
  const weeks = Math.ceil((((monthStart.getDay() + 6) % 7) + new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate()) / 7);
  const all = calItems(), todayK = dayKey(now());
  let html = `<div class="mhead">${Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return `<div>${d.toLocaleDateString(undefined, { weekday: "short" })}</div>`; }).join("")}</div><div class="mgrid" style="grid-template-rows:repeat(${weeks},minmax(118px,1fr))">`;
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start); d.setDate(d.getDate() + i);
    const ts = d.getTime() / 1000, k = dayKey(ts), out = d.getMonth() !== monthStart.getMonth();
    const items = all.filter((it) => dayKey(it.t) === k), MAX = 3;
    const chips = items.slice(0, items.length > MAX ? MAX - 1 : MAX).map((it) => {
      const v = it.v, cls = evKind(it), drag = it.kind === "sched" && cls !== "posting";
      return `<div class="mev ${cls}" role="button" tabindex="0" data-open="${esc(v.id)}" ${drag ? `draggable="true" data-drag="${esc(v.id)}"` : ""} title="${esc(hm(it.t) + " · " + v.hook)}"><i></i><b>${hm(it.t)}</b><span>${esc(v.hook)}</span></div>`;
    }).join("");
    const more = items.length > MAX ? `<button class="more" data-week="${ts}">${items.length - MAX + 1} more</button>` : "";
    html += `<div class="mcell ${out ? "out" : ""} ${k === todayK ? "today" : ""} ${ts + 86400 < now() ? "past" : ""}" data-date="${ts}"><button class="mnum" data-week="${ts}" aria-label="Open the week of ${esc(dayLabel(ts))}">${d.getDate() === 1 ? d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : d.getDate()}</button>${chips}${more}</div>`;
  }
  $("#cal-month").innerHTML = html + "</div>";
}
function weekOf(ts) { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; }
function setCalView(v) {
  calView = v;
  try { localStorage.setItem("fragle-calview", v); } catch {}
  if (v === "month") { const m = dayDate(3); monthStart = new Date(m.getFullYear(), m.getMonth(), 1); }
  else { const n = new Date(); weekStart = monthStart.getMonth() === n.getMonth() && monthStart.getFullYear() === n.getFullYear() ? weekOf(now()) : weekOf(monthStart.getTime() / 1000); calScrolled = false; }
  renderCalendar();
}
$$(".seg [data-view]").forEach((b) => b.addEventListener("click", () => setCalView(b.dataset.view)));
$("#cal-month").addEventListener("click", (e) => {
  const w = e.target.closest("[data-week]");
  if (!w) return;
  e.stopPropagation();
  weekStart = weekOf(+w.dataset.week); calScrolled = false; calView = "week";
  try { localStorage.setItem("fragle-calview", "week"); } catch {}
  renderCalendar();
});

function ago(ts) {
  if (!ts) return "not yet";
  const s = Math.max(0, now() - ts);
  return s < 90 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : dayLabel(ts);
}
function renderCloud() {
  const c = state.cloud || {}, su = c.setup || {}, ig = state.ig || {}, box = $("#cloud");
  box.className = "cloud" + (c.on ? " on" : "") + (su.error || c.error ? " err" : "");
  if (su.running) {
    box.innerHTML = `<div class="row-c"><span class="bars busy" aria-hidden="true"><i></i><i></i><i></i></span><b>${esc(su.step || "Setting up")}…</b></div><p>Takes about a minute. If a Cloudflare page opens, log in and press <b style="display:inline">Allow</b>.</p>`;
  } else if (c.on) {
    const n = (c.uploaded || []).length;
    const waiting = scheduled().filter((v) => !(c.uploaded || []).includes(v.id)).length;
    box.innerHTML = `<b><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4 4 0 0 1-.5-7.97A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/></svg>Cloud posting is on</b><p>Posts go out even when this PC is off. ${n} scheduled video${n === 1 ? " is" : "s are"} in the cloud${waiting && !c.progress ? `, ${waiting} still to upload` : ""}.</p>
      ${c.progress ? `<div class="row-c"><span class="bars busy" aria-hidden="true"><i></i><i></i><i></i></span><p><b style="display:inline">${esc(c.progress)}…</b> Keep the app open until this finishes.</p></div>` : ""}
      <p class="small">Synced ${esc(ago(c.last_sync))} · poster checked ${esc(ago(c.last_run))}</p>
      ${!c.progress ? `<button class="btn sm" id="cloud-sync" style="align-self:flex-start">Sync now</button>` : ""}
      ${c.error ? `<p class="su-err">${esc(c.error)}</p>` : ""}<button class="link" id="cloud-off" style="align-self:flex-start;padding:0">Turn off</button>`;
  } else {
    box.innerHTML = `<b><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4 4 0 0 1-.5-7.97A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/></svg>Post with your PC off</b><p>Put the poster on your free Cloudflare account. One login, then it runs on its own.</p>
      ${su.error ? `<p class="su-err">${esc(su.error)}</p>` : ""}
      ${ig.connected ? `<button class="primary" id="cloud-on">${su.error ? "Try again" : "Turn on cloud posting"}</button>` : `<p class="small">Connect Instagram first.</p>`}`;
  }
  $("#tray-note").textContent = c.on ? "Changes reach the cloud within a minute while the app is open." : "Right now posts go out only while Fragle Studio is open. Missed ones go out when you open it, 20 minutes apart.";
}
document.addEventListener("click", async (e) => {
  if (e.target.id === "cloud-on") {
    e.target.disabled = true;
    try { await api("/api/cloud/setup", {}); toast("Setting up cloud posting…"); } catch (err) { toast(err.message); }
    refresh(true);
  } else if (e.target.id === "cloud-sync") {
    e.target.disabled = true;
    await api("/api/cloud/sync", {}).catch((err) => toast(err.message));
    toast("Syncing with the cloud…");
    setTimeout(() => refresh(true), 1500);
  } else if (e.target.id === "cloud-off") {
    if (!confirm("Turn off cloud posting? Posts will only go out while this PC is on and the app is open.")) return;
    await api("/api/cloud/off", {}).catch((err) => toast(err.message));
    refresh(true);
  }
});

function renderTray() {
  renderCloud();
  const q = $("#tray-q").value.trim().toLowerCase();
  const list = ready().filter((v) => !q || v.hook.toLowerCase().includes(q) || num(v).includes(q));
  $("#tray-n").textContent = ready().length;
  $("#tray-list").innerHTML = list.length ? list.map((v) => `
    <div class="drag" draggable="true" data-drag="${esc(v.id)}" data-open="${esc(v.id)}" tabindex="0" title="Drag onto the calendar">
      <img src="${esc(v.poster)}" alt=""><div>${v.post_error ? `<b class="fail">#${esc(num(v))} · last post failed</b>` : `<b>#${esc(num(v))}</b>`}<span>${esc(v.hook)}</span></div><span class="grip" aria-hidden="true"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r=".8"/><circle cx="15" cy="6" r=".8"/><circle cx="9" cy="12" r=".8"/><circle cx="15" cy="12" r=".8"/><circle cx="9" cy="18" r=".8"/><circle cx="15" cy="18" r=".8"/></svg></span>
    </div>`).join("") : `<p class="empty-s">${q ? "No match." : "Everything is on the calendar. Ask the assistant for more videos."}</p>`;
}
$("#tray-q").addEventListener("input", renderTray);
function calStep(n) {
  if (calView === "month") monthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() + n, 1);
  else weekStart.setDate(weekStart.getDate() + 7 * n);
  renderCalendar();
}
$("#cal-prev").addEventListener("click", () => calStep(-1));
$("#cal-next").addEventListener("click", () => calStep(1));
$("#cal-today").addEventListener("click", () => {
  weekStart = weekOf(now()); const d = new Date(); monthStart = new Date(d.getFullYear(), d.getMonth(), 1); calScrolled = false; renderCalendar();
});

// drag & drop
let dragId = null;
const ghost = document.createElement("div");
ghost.className = "ghost";
ghost.innerHTML = "<span></span>";
function dropTime(col, e) {
  const r = col.getBoundingClientRect();
  const min = Math.max(0, Math.min(23 * 60 + 45, Math.round(((e.clientY - r.top) / HOUR * 60 - 10) / 15) * 15));
  const d = dayDate(+col.dataset.day);
  return { min, ts: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, min).getTime() / 1000 };
}
document.addEventListener("dragstart", (e) => {
  const el = e.target.closest && e.target.closest("[data-drag]");
  if (!el) return;
  dragId = el.dataset.drag;
  dragging = true;
  e.dataTransfer.setData("text/plain", dragId);
  e.dataTransfer.effectAllowed = "move";
  setTimeout(() => el.classList.add("dragging"), 0);
  hideTip();
});
function endDrag() {
  dragging = false; dragId = null;
  ghost.remove();
  $$(".dragging,.daycol.over,.mcell.over,.unsched.over").forEach((x) => x.classList.remove("dragging", "over"));
}
// the dragged card is often redrawn after a drop, so its dragend never arrives: end the drag on drop and on the next mouse move too
document.addEventListener("dragend", endDrag);
document.addEventListener("drop", () => setTimeout(endDrag, 0));
document.addEventListener("mousemove", (e) => { if (dragging && e.buttons === 0) { endDrag(); render(); } });
$("#cal-body").addEventListener("dragover", (e) => {
  const col = e.target.closest(".daycol");
  if (!col || !dragId) return;
  e.preventDefault();
  const { min, ts } = dropTime(col, e);
  $$(".daycol.over").forEach((x) => x !== col && x.classList.remove("over"));
  col.classList.add("over");
  ghost.style.top = (min / 60 * HOUR) + "px";
  ghost.querySelector("span").textContent = ts < now() + 60 ? "in the past" : `${shortDay(ts)} ${hm(ts)}`;
  if (ghost.parentNode !== col) col.appendChild(ghost);
});
$("#cal-body").addEventListener("dragleave", (e) => { if (!e.relatedTarget || !$("#cal-body").contains(e.relatedTarget)) { ghost.remove(); $$(".daycol.over").forEach((x) => x.classList.remove("over")); } });
$("#cal-body").addEventListener("drop", async (e) => {
  const col = e.target.closest(".daycol");
  const id = e.dataTransfer.getData("text/plain") || dragId;
  if (!col || !id) return;
  e.preventDefault();
  const { ts } = dropTime(col, e);
  endDrag();
  if (ts < now() + 60) return toast("That time has already passed. Pick a later one.");
  const v = state.videos.find((x) => x.id === id);
  if (v) v.scheduled_at = ts; // show it right away
  renderCalendar();
  await schedule(id, localInput(ts));
  toast(`#${id.split("-")[0]} goes out ${dayLabel(ts)} at ${hm(ts)}`);
});
$("#cal-month").addEventListener("dragover", (e) => {
  const cell = e.target.closest(".mcell");
  if (!cell || !dragId) return;
  e.preventDefault();
  $$(".mcell.over").forEach((x) => x !== cell && x.classList.remove("over"));
  cell.classList.add("over");
});
$("#cal-month").addEventListener("dragleave", (e) => { if (!e.relatedTarget || !$("#cal-month").contains(e.relatedTarget)) $$(".mcell.over").forEach((x) => x.classList.remove("over")); });
$("#cal-month").addEventListener("drop", async (e) => {
  const cell = e.target.closest(".mcell");
  const id = e.dataTransfer.getData("text/plain") || dragId;
  if (!cell || !id) return;
  e.preventDefault();
  endDrag(); $$(".mcell.over").forEach((x) => x.classList.remove("over"));
  const v = state.videos.find((x) => x.id === id);
  const old = v && v.scheduled_at ? new Date(v.scheduled_at * 1000) : null;
  const d = new Date(+cell.dataset.date * 1000);
  let ts = new Date(d.getFullYear(), d.getMonth(), d.getDate(), old ? old.getHours() : 18, old ? old.getMinutes() : 0).getTime() / 1000;
  if (ts < now() + 60) {
    if (dayKey(ts) !== dayKey(now())) return toast("That day has already passed. Pick a later one.");
    ts = Math.ceil((now() + 15 * 60) / 900) * 900; // later today, next quarter hour
    if (dayKey(ts) !== dayKey(now())) return toast("Today is almost over. Pick a later day.");
  }
  if (v) v.scheduled_at = ts;
  renderCalendar();
  await schedule(id, localInput(ts));
  toast(`#${id.split("-")[0]} goes out ${dayLabel(ts)} at ${hm(ts)}`);
});
const un = $("#unsched");
un.addEventListener("dragover", (e) => { if (dragId && scheduled().some((v) => v.id === dragId)) { e.preventDefault(); un.classList.add("over"); } });
un.addEventListener("dragleave", () => un.classList.remove("over"));
un.addEventListener("drop", async (e) => {
  e.preventDefault(); un.classList.remove("over");
  const id = e.dataTransfer.getData("text/plain") || dragId;
  endDrag();
  const v = state.videos.find((x) => x.id === id);
  if (v) v.scheduled_at = null;
  renderCalendar();
  await schedule(id, null);
  toast("Taken off the calendar");
});

// auto-fill
const DEFAULT_TIMES = { 1: ["18:00"], 2: ["12:00", "19:00"], 3: ["10:00", "15:00", "20:00"] };
let times = null;
function renderTimes() {
  const per = +document.querySelector("#per input:checked").value;
  if (!times || times.length !== per) times = (state.ig.times && state.ig.times.length === per) ? state.ig.times.slice() : DEFAULT_TIMES[per].slice();
  $("#times").innerHTML = times.map((t, i) => `<input type="time" value="${t}" data-ti="${i}" aria-label="Post time ${i + 1}">`).join("");
}
$("#per").addEventListener("change", () => { times = null; renderTimes(); });
$("#times").addEventListener("change", (e) => { if (e.target.dataset.ti) times[+e.target.dataset.ti] = e.target.value; });
$("#fill").addEventListener("click", async () => {
  if ($("#replace").checked && scheduled().length && !confirm(`Take the ${scheduled().length} scheduled posts off and plan them again with these times?`)) return;
  if (!ready().length && !$("#replace").checked) return toast("Everything is already scheduled. Tick “Replace what's already scheduled” to plan it again.");
  try {
    const r = await api("/api/schedule/fill", { times, days: +$("#days").value, vary: $("#vary").checked, replace: $("#replace").checked });
    toast(r.placed ? `Scheduled ${r.placed} video${r.placed === 1 ? "" : "s"}` : "No free slots in that range. Pick more days or times.");
    refresh(true);
  } catch (err) { toast(err.message); }
});
$("#clear-sched").addEventListener("click", async () => {
  if (!scheduled().length || !confirm("Take every upcoming post off the calendar? The videos stay in your library.")) return;
  await api("/api/schedule/clear", {}).catch((e) => toast(e.message));
  refresh(true);
});
async function schedule(id, at) {
  try { await api(`/api/videos/${id}/schedule`, { at }); } catch (err) { toast(err.message); }
  refresh(true);
}
function nextFreeSlot() {
  const taken = new Set(scheduled().map((v) => Math.floor(v.scheduled_at / 60)));
  const base = new Date(now() * 1000), ts0 = times || DEFAULT_TIMES[2];
  for (let d = 0; d < 120; d++) for (const t of [...ts0].sort()) {
    const [h, m] = t.split(":").map(Number);
    const ts = new Date(base.getFullYear(), base.getMonth(), base.getDate() + d, h, m).getTime() / 1000;
    if (ts > now() + 300 && !taken.has(Math.floor(ts / 60))) return ts;
  }
  return now() + 3600;
}

/* ---------- create ---------- */
const STEP_PCT = { "Waiting": 0, "Recording voice": 8, "Composing": 14, "Rendering": null, "Encoding": 94, "Done": 100 };
function jobRows() {
  const out = [];
  const row = (id, title, sub, p, err, dismiss) => `<div class="job-row${err ? " error" : ""}"><span class="bars${err ? "" : " busy"}" aria-hidden="true"><i></i><i></i><i></i></span>
    <div><b>${esc(title)}</b>${sub ? `<p>${esc(sub)}</p>` : ""}</div>${p != null ? `<div class="bar"><i style="width:${p}%"></i></div>` : ""}${dismiss ? `<button class="link" data-dismiss="${esc(id)}">Dismiss</button>` : ""}</div>`;
  for (const j of state.jobs) {
    if (j.status === "queued" || j.status === "writing") out.push(row(j.id, j.status === "queued" ? "Waiting in line" : "Claude is writing hooks", j.idea ? `“${j.idea}” · ${j.count} video${j.count > 1 ? "s" : ""}` : `${j.count} video${j.count > 1 ? "s" : ""}`, null));
    else if (j.status === "error") out.push(row(j.id, "Couldn't make videos", j.error || "Something went wrong", null, true, true));
    else for (const it of j.items) {
      if (it.status === "done") continue;
      if (it.status === "error") { out.push(row(j.id, "This one failed: " + (it.step || ""), it.hook, null, true, true)); continue; }
      const p = it.step === "Rendering" ? 14 + Math.round((it.pct || 0) * .8) : (STEP_PCT[it.step] ?? 0);
      out.push(row(j.id, it.step === "Rendering" ? `Rendering ${it.pct || 0}%` : it.step, it.hook, p));
    }
  }
  return out;
}
function renderJobs() {
  const rows = jobRows();
  $("#jobs").innerHTML = rows.length ? `<p class="jobs-h">Working on it</p>` + rows.join("") : "";
}
function renderCreate() {
  const recent = state.videos.slice().sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 18);
  $("#recent").innerHTML = recent.map(videoCard).join("");
}
$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const t = $("#idea");
  t.value = t.value.trim() ? `${t.value.trim()}, ${b.textContent}` : b.textContent;
  t.focus();
});
$("#composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idea = $("#idea").value.trim(), count = +new FormData(e.target).get("count");
  $("#go").disabled = true;
  try {
    await api("/api/generate", { idea, count });
    $("#idea").value = "";
    toast(`Making ${count} video${count > 1 ? "s" : ""}. You can keep working.`);
    refresh(true);
  } catch (err) { toast(err.message); } finally { renderChecks(); }
});
$("#jobs").addEventListener("click", async (e) => {
  const d = e.target.closest("[data-dismiss]");
  if (d) { await api(`/api/jobs/${d.dataset.dismiss}/dismiss`, {}).catch(() => {}); refresh(true); }
});

/* ---------- library ---------- */
function videoCard(v) {
  const m = mediaOf(v);
  const tag = v.posted ? `<span class="tag posted">Posted</span>` : isPosting(v) ? `<span class="tag posting">Posting…</span>`
    : v.scheduled_at ? `<span class="tag sched">${esc(shortDay(v.scheduled_at))} ${hm(v.scheduled_at)}</span>` : v.post_error ? `<span class="tag fail">Post failed</span>` : "";
  const vw = m ? `<span class="views">${m.views != null ? "▶ " + fmt(m.views) : "♥ " + fmt(m.like_count)}</span>` : "";
  return `<button class="card" data-open="${esc(v.id)}" aria-label="Open video ${esc(num(v))}: ${esc(v.hook)}">
    <div class="thumb"><img src="${esc(v.poster)}" alt="" loading="lazy">${tag}${vw}</div>
    <div class="meta"><span class="num">#${esc(num(v))}</span><p>${esc(v.hook)}</p></div></button>`;
}
function renderLibrary() {
  const all = state.videos;
  const counts = { all: all.length, todo: ready().length, sched: scheduled().length, posted: posted().length };
  $$(".filters button").forEach((b) => { b.innerHTML = `${{ all: "All", todo: "Ready", sched: "Scheduled", posted: "Posted" }[b.dataset.f]}<small>${counts[b.dataset.f]}</small>`; });
  $("#li-sub").textContent = `${all.length} videos · ${counts.posted} posted · ${counts.sched} scheduled`;
  const q = $("#lib-q").value.trim().toLowerCase();
  const list = all.filter((v) => filter === "all" || (filter === "posted" ? v.posted : filter === "sched" ? (!v.posted && v.scheduled_at) : (!v.posted && !v.scheduled_at)))
    .filter((v) => !q || [v.hook, v.answer, v.caption, ...(v.notes || []).map((n) => n[0])].join(" ").toLowerCase().includes(q)).slice().reverse();
  $("#grid").innerHTML = list.map(videoCard).join("");
  const empty = $("#empty");
  empty.hidden = list.length > 0;
  empty.textContent = all.length === 0 ? "No videos yet. Make some on the Create page." : "Nothing here.";
}
function setFilter(f) { filter = f; $$(".filters button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === f))); renderLibrary(); }
document.querySelector(".filters").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setFilter(b.dataset.f); });
$("#lib-q").addEventListener("input", renderLibrary);

/* ---------- shell ---------- */
function setPage(p) {
  page = p;
  $$(".nav button").forEach((b) => b.dataset.page === p ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  $$(".page").forEach((s) => { s.hidden = s.id !== "page-" + p; });
  $("#crumb").textContent = { overview: "Overview", posts: "Calendar", create: "Recently made", library: "Library" }[p] || "";
  try { localStorage.setItem("fragle-page", p); } catch {}
  $("#app").classList.toggle("page-posts", p === "posts");
  if (agentReady) syncAgent();
  if (p === "posts") calScrolled = false;
  if (loaded) renderPage();
  scrollTo(0, 0);
}
$(".nav").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b && b.dataset.page) setPage(b.dataset.page);
  else if (b && b.hasAttribute("data-agent")) setAgent(true, true);
});
document.addEventListener("click", (e) => {
  const evEl = e.target.closest(".ev[data-drag], .mev[data-drag]");
  if (evEl && (selecting || e.ctrlKey || e.shiftKey || e.metaKey)) {
    if (!selecting) setSelecting(true);
    const id = evEl.dataset.open;
    selected.has(id) ? selected.delete(id) : selected.add(id);
    return renderSel();
  }
  const g = e.target.closest("[data-goto]");
  if (g) return setPage(g.dataset.goto);
  if (e.target.closest(".drag") && dragging) return;
  const o = e.target.closest("[data-open]");
  if (o && o.dataset.open) return openDetail(o.dataset.open);
  if (o && o.dataset.link) window.open(o.dataset.link, "_blank", "noopener");
});
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".ev[data-open], .mev[data-open], .drag[data-open]")) { e.preventDefault(); openDetail(e.target.dataset.open); }
});

function renderPage() {
  if (page === "overview") renderOverview();
  else if (page === "posts") renderCalendar();
  else if (page === "create") renderCreate();
  else renderLibrary();
}
function render() {
  if (!loaded) { $("#grid").innerHTML = Array.from({ length: 8 }, () => `<div class="skeleton"></div>`).join(""); return; }
  const ig = state.ig || {};
  $("#ig-dot").className = "dot" + (ig.connected ? " on" : "");
  $("#ig-label").textContent = ig.connected ? "Instagram" : "Connect Instagram";
  $("#nav-sched").textContent = scheduled().length || "";
  const active = state.jobs.filter((j) => ["queued", "writing", "rendering"].includes(j.status)).length;
  $("#nav-jobs").textContent = active || "";
  if (!times) renderTimes();
  renderChecks();
  renderVersion();
  if (!dragging) renderPage();
  renderJobs();
  renderShell();
  if ($("#ig").open) renderIG();
  if (current) { current = state.videos.find((x) => x.id === current.id) || current; renderDetailState(); }
  const busy = active || Object.keys(state.posting || {}).length;
  document.querySelector(".brand .bars").classList.toggle("busy", !!busy);
}

function renderChecks() {
  const c = state.checks || {}, su = state.setup || {}, box = $("#setup"), missing = [];
  if (!c.ffmpeg) missing.push("ffmpeg");
  if (!c.node || !c.playwright) missing.push("the video renderer");
  if (c.packages === false) missing.push("the voice packages");
  if (!c.models) missing.push("Bella's voice");
  let html = "";
  if (!c.claude) html += `<p><b>Claude Code wasn't found.</b> To make new videos, install Claude Code, open a terminal, type <code>claude</code> and log in once. Then reopen Fragle Studio.</p>`;
  if (su.running) html += `<div class="su-row"><span class="bars busy" aria-hidden="true"><i></i><i></i><i></i></span><div><b>${esc(su.step || "Setting up")}${su.pct != null ? ` ${su.pct}%` : ""}</b><p>This runs once and takes a few minutes.</p></div></div>`;
  else if (missing.length) html += `<div class="su-row"><div><b>One-time setup needed to make videos.</b> <span>Missing: ${missing.join(", ")}.</span>${su.error ? `<p class="su-err">Last try failed: ${esc(su.error)}</p>` : ""}</div><button class="primary" id="su-go">${su.error ? "Try again" : "Set up now"}</button></div>`;
  box.hidden = !html;
  box.innerHTML = html;
  box.classList.toggle("ok", !!su.running);
  $("#go").disabled = !!(missing.length || !c.claude || su.running);
  const btn = $("#su-go");
  if (btn) btn.onclick = async () => { btn.disabled = true; try { await api("/api/setup", {}); toast("Setting up…"); } catch (err) { toast(err.message); } refresh(true); };
}

/* ---------- detail ---------- */
function openDetail(id) {
  const v = state.videos.find((x) => x.id === id);
  if (!v) return;
  current = v;
  $("#d-id").textContent = `#${v.id}`;
  $("#d-hook").textContent = v.hook;
  $("#d-notes").innerHTML = (v.notes || []).map(([n, bg, fg]) => `<span style="background:${esc(bg)};color:${esc(fg)}">${esc(n)}</span>`).join("");
  const ans = $("#d-answer");
  ans.textContent = "Show answer"; ans.setAttribute("aria-expanded", "false"); ans.hidden = !v.answer;
  $("#d-caption").value = v.caption;
  $("#d-cap-state").textContent = `${v.caption.length} / 2200`;
  $("#d-download").href = v.video;
  $("#d-download").setAttribute("download", `fragle-${v.id}.mp4`);
  $("#d-when").value = localInput(v.scheduled_at || nextFreeSlot());
  const m = mediaOf(v);
  $("#d-stats").hidden = !m;
  if (m) $("#d-stats").innerHTML = [["Views", m.views], ["Likes", m.like_count], ["Comments", m.comments_count], ["Saves", m.saved]].map(([k, x]) => `<div><dt>${k}</dt><dd>${fmt(x)}</dd></div>`).join("");
  renderDetailState();
  const vid = $("#d-video");
  vid.poster = v.poster;
  vid.src = v.video;
  $("#detail").showModal();
}
function renderDetailState() {
  const v = current, ig = state.ig || {}, p = (state.posting || {})[v.id], btn = $("#d-ig"), st = $("#d-ig-status");
  $("#d-posted").textContent = v.posted ? "Mark as not posted" : "Mark as posted";
  $("#d-sched").hidden = !!v.posted;
  $("#d-sched-remove").hidden = !v.scheduled_at;
  $("#d-sched-save").textContent = v.scheduled_at ? "Move" : "Schedule";
  if (v.posted) {
    btn.textContent = "Posted on Instagram"; btn.disabled = true;
    st.innerHTML = v.permalink ? `<a href="${esc(v.permalink)}" target="_blank" rel="noopener">Open the post ↗</a>` : "";
  } else if (p) {
    btn.textContent = "Posting…"; btn.disabled = true;
    st.textContent = p.step + " (this can take a minute or two)";
  } else {
    btn.textContent = ig.connected ? "Post to Instagram now" : "Connect Instagram to post"; btn.disabled = false;
    st.textContent = v.post_error ? `Last try didn't post: ${v.post_error}` : v.scheduled_at ? `Scheduled for ${dayLabel(v.scheduled_at)} at ${hm(v.scheduled_at)}.` : "";
  }
}
let capTimer = null;
async function saveCaption() {
  clearTimeout(capTimer);
  const cur = current;
  if (!cur) return;
  const val = $("#d-caption").value.trim();
  if (val === cur.caption) return;
  try {
    await api(`/api/videos/${cur.id}/caption`, { caption: val });
    cur.caption = val;
    const v = state.videos.find((x) => x.id === cur.id);
    if (v) v.caption = val;
    if (current === cur) $("#d-cap-state").textContent = `Saved · ${val.length} / 2200`;
  } catch (err) { $("#d-cap-state").textContent = err.message; }
}
$("#d-caption").addEventListener("input", (e) => {
  $("#d-cap-state").textContent = `${e.target.value.length} / 2200 · saving…`;
  clearTimeout(capTimer);
  capTimer = setTimeout(saveCaption, 700);
});
$("#d-caption").addEventListener("blur", saveCaption);
function closeDetail() {
  saveCaption();
  const vid = $("#d-video");
  vid.pause(); vid.removeAttribute("src"); vid.load();
  $("#detail").close();
  current = null;
}
$("#d-close").addEventListener("click", closeDetail);
$("#detail").addEventListener("cancel", (e) => { e.preventDefault(); closeDetail(); });
$("#detail").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeDetail(); });
$("#d-answer").addEventListener("click", (e) => {
  const open = e.currentTarget.getAttribute("aria-expanded") === "true";
  e.currentTarget.setAttribute("aria-expanded", String(!open));
  e.currentTarget.textContent = open ? "Show answer" : current.answer;
});
$("#d-sched-save").addEventListener("click", async () => {
  const val = $("#d-when").value;
  if (!val) return toast("Pick a date and time.");
  await schedule(current.id, val);
  toast(`Scheduled for ${val.replace("T", " ")}`);
});
$("#d-sched-remove").addEventListener("click", async () => { await schedule(current.id, null); toast("Removed from schedule"); });
$("#d-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#d-caption").value); } catch { $("#d-caption").select(); document.execCommand("copy"); }
  toast("Caption copied");
});
$("#d-posted").addEventListener("click", async () => {
  try { await api(`/api/videos/${current.id}/posted`, { posted: !current.posted }); toast(!current.posted ? "Marked as posted" : "Moved back to Ready"); refresh(true); } catch (err) { toast(err.message); }
});
$("#d-folder").addEventListener("click", () => api(`/api/videos/${current.id}/reveal-folder`, {}).catch((err) => toast(err.message)));
$("#d-delete").addEventListener("click", async () => {
  if (!confirm("Delete this video? It goes to the trash folder inside Fragle Studio.")) return;
  try { await api(`/api/videos/${current.id}/delete`, {}); closeDetail(); toast("Video deleted"); refresh(true); } catch (err) { toast(err.message); }
});
$("#d-ig").addEventListener("click", async () => {
  if (!(state.ig || {}).connected) return openIG();
  await saveCaption();
  if (!confirm("Post this Reel to Instagram now, with its caption?")) return;
  try { await api(`/api/videos/${current.id}/publish`, {}); toast("Posting to Instagram…"); refresh(true); } catch (err) { toast(err.message); }
});

/* ---------- instagram dialog ---------- */
function renderIG() {
  const ig = state.ig || {};
  $("#ig-connect").hidden = !!ig.connected;
  $("#ig-on").hidden = !ig.connected;
  if (ig.connected) $("#ig-user").textContent = "@" + ig.username;
}
function openIG() { renderIG(); $("#ig").showModal(); }
$("#ig-open").addEventListener("click", openIG);
$("#banner-connect").addEventListener("click", openIG);
$("#ig-close").addEventListener("click", () => $("#ig").close());
$("#ig").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#ig-connect").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#ig-connect-btn");
  btn.disabled = true; btn.textContent = "Checking…"; $("#ig-err").textContent = "";
  try {
    const r = await api("/api/instagram/connect", { token: $("#ig-token").value, account_id: $("#ig-account").value });
    $("#ig-token").value = "";
    toast(`Connected as @${r.username}`);
    await refresh(true);
    $("#ig").close();
    api("/api/stats/refresh", {}).then((s) => { stats = s; render(); }).catch(() => {});
  } catch (err) { $("#ig-err").textContent = err.message; }
  finally { btn.disabled = false; btn.textContent = "Connect"; }
});
$("#ig-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Instagram? The token is removed from this computer and scheduled posts pause.")) return;
  await api("/api/instagram/disconnect", {}).catch(() => {});
  refresh(true);
});
$("#quit").addEventListener("click", async () => {
  if (!confirm("Close Fragle Studio? Scheduled posts only go out while it's open.")) return;
  await api("/api/quit", {}).catch(() => {});
  document.body.innerHTML = `<p class="empty">Fragle Studio is closed. Open it again from the icon on your desktop.</p>`;
});

/* ---------- updates ---------- */
let seenVersion = null;
function renderVersion() {
  const u = state.update || {};
  const v = state.version ? "v " + state.version.slice(0, 7) : "";
  const msg = { checking: "checking for updates…", downloading: "downloading an update…", ready: "update ready, restarting when idle…", error: "couldn't check for updates" }[u.status];
  $("#ver").textContent = [v, msg].filter(Boolean).join(" · ");
  $("#upd").hidden = ["checking", "downloading", "ready"].includes(u.status);
  if (state.version && seenVersion && state.version !== seenVersion) {
    try { sessionStorage.setItem("fragle-updated", "1"); } catch {}
    location.reload();
  }
  if (state.version) seenVersion = state.version;
}
$("#upd").addEventListener("click", async () => {
  await api("/api/update", {}).catch((e) => toast(e.message));
  toast("Checking for updates…");
  setTimeout(() => refresh(true), 1500);
});
try { if (sessionStorage.getItem("fragle-updated")) { sessionStorage.removeItem("fragle-updated"); setTimeout(() => toast("Fragle Studio updated"), 600); } } catch {}

/* ---------- polling ---------- */
async function refresh(force) {
  try {
    const s = await api("/api/state");
    skew = (s.now || Date.now() / 1000) - Date.now() / 1000;
    delete s.now;
    const sig = JSON.stringify(s);
    if (force || sig !== refresh.last || !loaded) {
      refresh.last = sig;
      state = s;
      loaded = true;
      if (document.activeElement && document.activeElement.matches("#times input, #d-when, #idea, #tray-q, #lib-q")) { renderVersion(); return; }
      render();
    }
  } catch {
    if (!loaded) { loaded = true; render(); }
    if ((state.update || {}).status === "ready") toast("Updating… back in a few seconds");
    else toast("Can't reach Fragle Studio. Is it still running?");
  }
}
function loop() {
  const busy = ((state.cloud || {}).setup || {}).running || (state.cloud || {}).progress || state.jobs.some((j) => ["queued", "writing", "rendering"].includes(j.status)) || (state.setup || {}).running || Object.keys(state.posting || {}).length;
  setTimeout(() => refresh().then(loop), busy ? 1500 : 5000);
}
setInterval(() => {
  const el = document.querySelector("[data-count]");
  if (el && !Object.keys(state.posting || {}).length) el.textContent = until(+el.dataset.count);
  if (page === "posts" && !dragging) { const l = document.querySelector(".now-line"); if (l) l.style.top = ((new Date().getHours() * 60 + new Date().getMinutes()) / 60 * HOUR) + "px"; }
}, 30000);
setInterval(loadStats, 5 * 60 * 1000);

let start = "overview";
try { const p = localStorage.getItem("fragle-page"); if (["overview", "posts", "create", "library"].includes(p)) start = p; } catch {}
setPage(start);
render();
loadStats();
refresh().then(loop);

// ---------- open on phone ----------
const REMOTE = !["127.0.0.1", "localhost"].includes(location.hostname);
if (REMOTE) document.body.classList.add("remote");
function qrSvg(url) {
  const q = qrcode(0, "M");
  q.addData(url);
  q.make();
  return q.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
}
function renderPhone(st) {
  phoneState = st;
  $("#pc-ready").hidden = !st.cloud_url;
  if (st.cloud_url) $("#pc-qr").innerHTML = qrSvg(st.cloud_url);
  const wait = !st.cloud_on ? "Turn on cloud posting first (Posts page → the Cloud box). Then a QR code shows up here that works anywhere, even with this PC off."
    : !st.cloud_url ? (st.cloud_error ? `Couldn't update the cloud poster: ${st.cloud_error}` : "Getting the phone page ready in the cloud… keep the app open, it takes about a minute.") : "";
  $("#pc-wait").hidden = !wait;
  $("#pc-wait").textContent = wait;
  $("#phone-off").hidden = st.on;
  $("#phone-onbox").hidden = !st.on;
  if (st.on) $("#lan").open = true;
  $("#phone-err").textContent = st.error || (st.on && !st.url ? "This PC isn't on a network right now." : "");
  if (st.on && st.url) {
    $("#phone-qr").innerHTML = qrSvg(st.url);
    $("#phone-url").textContent = st.url.split("?")[0];
    $("#phone-copy").onclick = () => navigator.clipboard.writeText(st.url).then(() => toast("Link copied (it has your key, keep it private)"));
  }
}
let phoneState = null, phoneTimer = null;
async function phoneDo(path) {
  $("#phone-err").textContent = "";
  try { renderPhone(await api(path, path === "/api/phone" ? undefined : {})); } catch (err) { $("#phone-err").textContent = err.message; }
}
$("#phone-open").addEventListener("click", () => {
  $("#phone").showModal();
  phoneDo("/api/phone");
  clearInterval(phoneTimer);  // while it's getting ready, check again every few seconds
  phoneTimer = setInterval(() => { if (!$("#phone").open) return clearInterval(phoneTimer); if (phoneState && phoneState.cloud_on && !phoneState.cloud_url) phoneDo("/api/phone"); }, 4000);
});
$("#phone-close").addEventListener("click", () => $("#phone").close());
$("#pc-copy").addEventListener("click", () => phoneState && navigator.clipboard.writeText(phoneState.cloud_url).then(() => toast("Link copied (it has your key, keep it private)")));
$("#pc-reset").addEventListener("click", () => { if (confirm("Log out every phone? You'll need to scan the new QR code again.")) phoneDo("/api/phone/cloud-reset"); });
$("#phone-on").addEventListener("click", () => phoneDo("/api/phone/on"));
$("#phone-offbtn").addEventListener("click", () => phoneDo("/api/phone/off"));
$("#phone-reset").addEventListener("click", () => { if (confirm("Log out every phone? You'll need to scan the new QR code again.")) phoneDo("/api/phone/reset"); });
// (the phone version of the calendar is tap-to-open: the detail sheet sets the time)

// ---------- shell: assistant panel, search, account ----------
function renderShell() {
  const ig = state.ig || {}, c = state.cloud || {};
  $("#acct-name").textContent = ig.connected ? "@" + ig.username : "Not connected";
  $("#acct-av").textContent = ig.connected ? (ig.username || "F")[0].toUpperCase() : "F";
  const pill = $("#acct-pill");
  pill.textContent = c.on ? "Cloud" : ig.connected ? "Local" : "Offline";
  pill.className = "pill" + (c.on ? " on" : "");
  const sp = $("#sync-pill");
  sp.hidden = !c.on;
  if (c.on) { sp.textContent = c.progress ? c.progress : c.error ? "Cloud: problem" : "Cloud posting on"; sp.className = "sync-pill" + (c.error ? " bad" : c.progress ? " busy" : ""); }
  const h = new Date().getHours();

}
const WIDE = () => matchMedia("(min-width: 1280px)").matches;
let agentPref = null;
try { agentPref = localStorage.getItem("fragle-agent"); } catch {}
function setAgent(open, focus, save = true) {
  const app = $("#app");
  app.classList.toggle("agent-open", open);
  app.classList.toggle("agent-closed", !open);
  $("#scrim").hidden = !(open && !WIDE());
  if (WIDE() && save) { agentPref = open ? "1" : "0"; try { localStorage.setItem("fragle-agent", agentPref); } catch {} }
  if (open && focus) setTimeout(() => $("#idea").focus(), 50);
}
// the calendar fills the whole page, so the assistant folds away there until it is asked for
function syncAgent() { setAgent(WIDE() && page !== "posts" ? agentPref !== "0" : false, false, false); }
agentReady = true;
syncAgent();
matchMedia("(min-width: 1280px)").addEventListener("change", syncAgent);
$("#agent-toggle").addEventListener("click", () => setAgent(!$("#app").classList.contains("agent-open"), true));
$("#agent-close").addEventListener("click", () => setAgent(false));
$("#scrim").addEventListener("click", () => setAgent(false));
$("#idea").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); } });

$("#gq").addEventListener("input", () => {
  $("#lib-q").value = $("#gq").value;
  if (page !== "library") setPage("library"); else renderLibrary();
});
$("#lib-q").addEventListener("input", () => { $("#gq").value = $("#lib-q").value; });
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#gq").focus(); $("#gq").select(); }
  if (e.key === "Escape" && document.activeElement === $("#gq")) $("#gq").blur();
});

// ---------- import ----------
// Three ways in: one click on what's sitting in Downloads/Desktop, the Import button (one or more zips),
// or dropping zips or unzipped folders anywhere on the window.
let importBusy = false, found = [];
function importDone(results) {
  const added = results.flatMap((d) => d.added || []), skipped = results.flatMap((d) => d.skipped || []);
  toast(added.length ? `Added ${added.length} video${added.length > 1 ? "s" : ""}${skipped.length ? ` · ${skipped.length} already in the library` : ""}`
    : skipped.length ? "Those videos are already in your library" : "Nothing to import");
  const sched = results.flatMap((d) => d.scheduled || []);
  if (sched.length) { toast(`Added ${added.length} · ${sched.length} already scheduled on the calendar`); setPage("posts"); }
  else if (added.length) { setPage("library"); setFilter("todo"); }
  refresh(true); scanImports();
}
async function runImport(label, jobs) {
  if (importBusy) return toast("Still importing, one moment");
  importBusy = true; $("#import-btn").disabled = true;
  const results = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      toast(jobs.length > 1 ? `Importing ${i + 1} of ${jobs.length}…` : `Importing ${label}…`);
      const r = await jobs[i]();
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Import failed (${r.status})`);
      results.push(d);
    }
    importDone(results);
  } catch (err) { toast(err.message); if (results.length) refresh(true); }
  finally { importBusy = false; $("#import-btn").disabled = false; }
}
const postZip = (blob) => () => fetch("/api/import", { method: "POST", headers: { "Content-Type": "application/zip" }, body: blob });
const postPath = (path) => () => fetch("/api/import/path", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) });

async function scanImports() {
  try { found = (await api("/api/import/scan")).found || []; } catch { found = []; }
  const n = found.reduce((s, f) => s + f.new, 0);
  $("#nav-import").textContent = n ? String(n) : "";
  const box = $("#import-found");
  box.hidden = !found.length;
  box.innerHTML = found.length ? `<div class="if-h"><b>New videos found</b><span class="muted">${n} not in your library yet</span>${found.length > 1 ? `<button class="primary" data-imp-all>Import all</button>` : ""}</div>` +
    found.map((f, i) => `<div class="if-row"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${f.kind === "zip" ? '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M10 7h1M10 10h1M10 13h1"/>' : '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'}</svg>
      <span class="if-name">${esc(f.name)}</span><span class="muted">${f.new === f.total ? `${f.new} videos` : `${f.new} new of ${f.total}`} · ${esc(f.where)}</span>
      <button class="${found.length > 1 ? "btn" : "primary"}" data-imp="${i}">Import</button></div>`).join("") : "";
}
$("#import-found").addEventListener("click", (e) => {
  const one = e.target.closest("[data-imp]"), all = e.target.closest("[data-imp-all]");
  if (one) { const f = found[+one.dataset.imp]; runImport(f.name, [postPath(f.path)]); }
  if (all) runImport("everything", found.map((f) => postPath(f.path)));
});
addEventListener("focus", scanImports);
setInterval(() => { if (!document.hidden) scanImports(); }, 20000);
scanImports();

$("#import-btn").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  if (files.length) runImport(files[0].name, files.map(postZip));
});

// Dropped folders are packed into a plain (uncompressed) zip in the browser, then sent like any zip.
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function packZip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const { path, file } of files) {
    const name = enc.encode(path), data = new Uint8Array(await file.arrayBuffer()), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2]].forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [42, off, 4]].forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
    parts.push(h, name, data); central.push(c, name);
    off += 30 + name.length + data.length;
  }
  const size = central.reduce((s, x) => s + x.byteLength, 0), end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, off, 4]].forEach(([o, v, n]) => n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true));
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
async function walk(entry, prefix, out, depth = 0) {
  if (entry.isFile) {
    if (/^(reel\.json|video\.mp4|poster\.jpg)$/.test(entry.name)) out.push({ path: prefix + entry.name, file: await new Promise((ok, no) => entry.file(ok, no)) });
    return;
  }
  if (depth > 3) return;
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!batch.length) break;
    for (const e of batch) await walk(e, prefix + entry.name + "/", out, depth + 1);
  }
}
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files") && !dragId;
let veilT = 0;
addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = "copy";
  $("#drop-veil").hidden = false; clearTimeout(veilT); veilT = setTimeout(() => $("#drop-veil").hidden = true, 200);
});
addEventListener("drop", async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); $("#drop-veil").hidden = true;
  const entries = [...e.dataTransfer.items].map((it) => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
  const jobs = [];
  for (const en of entries) {
    if (en.isFile && /\.zip$/i.test(en.name)) jobs.push(postZip(await new Promise((ok, no) => en.file(ok, no))));
    else if (en.isDirectory) { const out = []; await walk(en, "", out); if (out.length) jobs.push(async () => postZip(await packZip(out))()); }
  }
  if (!jobs.length) return toast("Drop a .zip or a folder of Fragle videos");
  runImport(entries[0].name, jobs);
});

// charts are drawn at their real pixel width, so redraw them when the window is resized
let chartResize = 0;
addEventListener("resize", () => { clearTimeout(chartResize); chartResize = setTimeout(() => { if (page === "overview" && loaded) renderOverview(); }, 150); });

// a poster or thumbnail that can't load shows as an empty tile instead of a broken-image icon
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img.tagName === "IMG" && !img.classList.contains("noimg")) { img.classList.add("noimg"); img.removeAttribute("src"); img.alt = ""; }
}, true);
