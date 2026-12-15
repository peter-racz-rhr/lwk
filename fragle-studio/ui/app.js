"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let state = { videos: [], jobs: [], checks: {}, ig: {}, posting: {}, now: Date.now() / 1000 };
let view = "dash";
let filter = "all";
let loaded = false;
let current = null;
let skew = 0; // server clock - browser clock (seconds)

async function api(path, body) {
  const res = await fetch(path, body === undefined ? { cache: "no-store" } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("on");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("on"), 2400);
}

/* ---------- time helpers ---------- */
const now = () => Date.now() / 1000 + skew;
const pad = (n) => String(n).padStart(2, "0");
const hm = (ts) => { const d = new Date(ts * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayKey = (ts) => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localInput = (ts) => { const d = new Date(ts * 1000); return `${dayKey(ts)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function dayLabel(ts) {
  const today = dayKey(now()), tmr = dayKey(now() + 86400), k = dayKey(ts);
  if (k === today) return "Today";
  if (k === tmr) return "Tomorrow";
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}
function until(ts) {
  let s = Math.max(0, Math.round(ts - now()));
  if (s < 60) return "any moment";
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
}
function shortDay(ts) {
  const k = dayKey(ts);
  if (k === dayKey(now())) return "Today";
  if (k === dayKey(now() + 86400)) return "Tmrw";
  return new Date(ts * 1000).toLocaleDateString(undefined, { weekday: "short" });
}
const num = (v) => v.id.split("-")[0];

/* ---------- derived lists ---------- */
const isPosting = (v) => !!(state.posting || {})[v.id];
const scheduled = () => state.videos.filter((v) => !v.posted && v.scheduled_at).sort((a, b) => a.scheduled_at - b.scheduled_at);
const ready = () => state.videos.filter((v) => !v.posted && !v.scheduled_at);
const posted = () => state.videos.filter((v) => v.posted).sort((a, b) => (b.posted_at || 0) - (a.posted_at || 0));

/* ---------- dashboard ---------- */
function renderDash() {
  const ig = state.ig || {};
  $("#connect-banner").hidden = !!ig.connected;
  const sch = scheduled(), rdy = ready(), pst = posted();
  const nxt = sch[0];

  $("#next").innerHTML = nxt ? `
    <button class="next-card" data-id="${esc(nxt.id)}">
      <img src="${esc(nxt.poster)}" alt="">
      <div>
        <span class="eyebrow">${isPosting(nxt) ? "Posting now" : nxt.scheduled_at < now() ? "Overdue · goes out next" : "Next post"}</span>
        <strong class="big" data-count="${nxt.scheduled_at}">${isPosting(nxt) ? esc(state.posting[nxt.id].step) : until(nxt.scheduled_at)}</strong>
        <span class="when">${dayLabel(nxt.scheduled_at)} · ${hm(nxt.scheduled_at)}</span>
        <p>${esc(nxt.hook)}</p>
      </div>
    </button>` : `
    <div class="next-empty">
      <span class="eyebrow">Next post</span>
      <strong class="big">Nothing scheduled</strong>
      <p>${rdy.length ? `${rdy.length} videos are ready. Use Auto-schedule to fill the next days.` : "Make some videos in the Library first."}</p>
    </div>`;

  const lastDay = sch.length ? dayLabel(sch[sch.length - 1].scheduled_at) : "–";
  $("#stats").innerHTML = `
    <div><dt>Scheduled</dt><dd>${sch.length}</dd><small>${sch.length ? "until " + esc(lastDay) : "none yet"}</small></div>
    <div><dt>Ready</dt><dd>${rdy.length}</dd><small>not scheduled</small></div>
    <div><dt>Posted</dt><dd>${pst.length}</dd><small>${pst[0] ? "last " + esc(dayLabel(pst[0].posted_at || now())) : "none yet"}</small></div>
    <div><dt>Instagram</dt><dd class="${ig.connected ? "ok" : "off"}">${ig.connected ? "On" : "Off"}</dd><small>${ig.connected ? "@" + esc(ig.username) : "not connected"}</small></div>`;

  // week strip
  const days = [];
  for (let i = 0; i < 7; i++) {
    const ts = now() + i * 86400, k = dayKey(ts);
    const items = sch.filter((v) => dayKey(v.scheduled_at) === k);
    const d = new Date(ts * 1000);
    days.push(`<div class="day${i === 0 ? " today" : ""}">
      <div class="day-h"><span>${i === 0 ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" })}</span><b>${d.getDate()}</b></div>
      <div class="day-b">${items.length ? items.map((v) => `
        <button class="slot" data-id="${esc(v.id)}" title="${esc(v.hook)}"><img src="${esc(v.poster)}" alt=""><span>${hm(v.scheduled_at)}</span></button>`).join("")
        : `<span class="free">free</span>`}</div>
    </div>`);
  }
  $("#week").innerHTML = days.join("");

  // agenda
  if (!sch.length) {
    $("#agenda").innerHTML = `<p class="empty-s">No posts scheduled. Pick a rhythm in Auto-schedule and press <b>Schedule ready videos</b>, or open any video and set a time.</p>`;
  } else {
    let html = "", last = "";
    for (const v of sch) {
      const k = dayKey(v.scheduled_at);
      if (k !== last) { html += `<h3 class="ag-day">${esc(dayLabel(v.scheduled_at))}</h3>`; last = k; }
      const p = (state.posting || {})[v.id];
      const late = v.scheduled_at < now() && !p;
      html += `<div class="ag-row${p ? " posting" : ""}">
        <button class="ag-thumb" data-id="${esc(v.id)}" aria-label="Open #${esc(num(v))}"><img src="${esc(v.poster)}" alt=""></button>
        <div class="ag-main">
          <div class="ag-time"><b>${hm(v.scheduled_at)}</b>${p ? `<span class="chip live">${esc(p.step)}</span>` : late ? `<span class="chip warn">overdue</span>` : ""}</div>
          <p>${esc(v.hook)}</p>
          <span class="muted small">#${esc(num(v))}</span>
        </div>
        <div class="ag-act">
          <input type="datetime-local" value="${localInput(v.scheduled_at)}" data-resched="${esc(v.id)}" aria-label="Change time for #${esc(num(v))}">
          <button class="icon" data-unsched="${esc(v.id)}" title="Remove from schedule" aria-label="Remove #${esc(num(v))} from schedule">×</button>
        </div>
      </div>`;
    }
    $("#agenda").innerHTML = html;
  }

  // ready + posted
  $("#ready-n").textContent = rdy.length;
  $("#ready").innerHTML = rdy.length ? rdy.slice(0, 40).map((v) => `
    <div class="mini">
      <button class="mini-open" data-id="${esc(v.id)}"><img src="${esc(v.poster)}" alt=""><span><b>#${esc(num(v))}</b> ${esc(v.hook)}</span></button>
      ${v.post_error ? `<span class="chip warn" title="${esc(v.post_error)}">failed</span>` : ""}
      <button class="btn sm" data-queue="${esc(v.id)}">Add</button>
    </div>`).join("") : `<p class="empty-s">Everything is scheduled or posted. Generate more in the Library.</p>`;
  $("#done-n").textContent = pst.length;
  $("#done").innerHTML = pst.length ? pst.slice(0, 12).map((v) => `
    <div class="mini">
      <button class="mini-open" data-id="${esc(v.id)}"><img src="${esc(v.poster)}" alt=""><span><b>#${esc(num(v))}</b> ${esc(v.hook)}</span></button>
      ${v.permalink ? `<a class="btn sm" href="${esc(v.permalink)}" target="_blank" rel="noopener">View ↗</a>` : `<span class="muted small">${v.posted_at ? esc(dayLabel(v.posted_at)) : ""}</span>`}
    </div>`).join("") : `<p class="empty-s">Nothing posted yet.</p>`;
}

/* auto-schedule times */
const DEFAULT_TIMES = { 1: ["18:00"], 2: ["12:00", "19:00"], 3: ["10:00", "15:00", "20:00"] };
let times = null;
function renderTimes() {
  const per = +document.querySelector("#per input:checked").value;
  if (!times || times.length !== per) times = (state.ig.times && state.ig.times.length === per) ? state.ig.times.slice() : DEFAULT_TIMES[per].slice();
  $("#times").innerHTML = times.map((t, i) => `<input type="time" value="${t}" data-ti="${i}" aria-label="Post time ${i + 1}">`).join("");
}
$("#per").addEventListener("change", () => { times = null; renderTimes(); });
$("#times").addEventListener("change", (e) => { if (e.target.dataset.ti) times[+e.target.dataset.ti] = e.target.value; });

function nextFreeSlot() {
  const taken = new Set(scheduled().map((v) => Math.floor(v.scheduled_at / 60)));
  const base = new Date(now() * 1000);
  for (let d = 0; d < 120; d++) {
    for (const t of [...times].sort()) {
      const [h, m] = t.split(":").map(Number);
      const ts = new Date(base.getFullYear(), base.getMonth(), base.getDate() + d, h, m).getTime() / 1000;
      if (ts > now() + 300 && !taken.has(Math.floor(ts / 60))) return ts;
    }
  }
  return now() + 3600;
}

$("#fill").addEventListener("click", async () => {
  if (!ready().length) return toast("No ready videos to schedule.");
  try {
    const r = await api("/api/schedule/fill", { times, days: +$("#days").value });
    toast(r.placed ? `Scheduled ${r.placed} video${r.placed === 1 ? "" : "s"}` : "No free slots in that range. Pick more days or times.");
    refresh(true);
  } catch (err) { toast(err.message); }
});
$("#clear-sched").addEventListener("click", async () => {
  if (!scheduled().length || !confirm("Remove every upcoming post from the schedule? The videos stay in your library.")) return;
  await api("/api/schedule/clear", {}).catch((e) => toast(e.message));
  refresh(true);
});

async function schedule(id, at) {
  try {
    await api(`/api/videos/${id}/schedule`, { at });
    refresh(true);
  } catch (err) { toast(err.message); }
}

$("#view-dash").addEventListener("click", (e) => {
  const q = e.target.closest("[data-queue]");
  if (q) {
    const ts = nextFreeSlot();
    schedule(q.dataset.queue, localInput(ts));
    return toast(`Added for ${dayLabel(ts)} ${hm(ts)}`);
  }
  const u = e.target.closest("[data-unsched]");
  if (u) return schedule(u.dataset.unsched, null);
  const o = e.target.closest("[data-id]");
  if (o && !e.target.closest("input")) openDetail(o.dataset.id);
});
$("#view-dash").addEventListener("change", (e) => {
  if (e.target.dataset.resched && e.target.value) schedule(e.target.dataset.resched, e.target.value);
});
$("#banner-connect").addEventListener("click", () => openIG());

/* ---------- library ---------- */
const STEP_PCT = { "Waiting": 0, "Recording voice": 8, "Composing": 14, "Rendering": null, "Encoding": 94, "Done": 100 };

function jobCards() {
  const out = [];
  for (const j of state.jobs) {
    if (j.status === "queued" || j.status === "writing") {
      out.push(jobCard(j.id, j.status === "queued" ? "Waiting in line" : "Writing hooks", j.idea ? `“${j.idea}”` : `${j.count} new video${j.count > 1 ? "s" : ""}`, null, false));
    } else if (j.status === "error") {
      out.push(jobCard(j.id, "Couldn't make videos", j.error || "Something went wrong", null, true, true));
    } else {
      for (const it of j.items) {
        if (it.status === "done") continue;
        if (it.status === "error") { out.push(jobCard(j.id, "This one failed", it.step, null, true, true, it.hook)); continue; }
        const pct = it.step === "Rendering" ? 14 + Math.round((it.pct || 0) * .8) : (STEP_PCT[it.step] ?? 0);
        out.push(jobCard(j.id, it.step === "Rendering" ? `Rendering ${it.pct || 0}%` : it.step, it.hook, pct, false));
      }
    }
  }
  return out.join("");
}

function jobCard(id, step, sub, pct, error, dismissable, hook) {
  return `<div class="card job${error ? " error" : ""}" role="status">
    <div class="thumb">
      <span class="bars${error ? "" : " busy"}" aria-hidden="true"><i></i><i></i><i></i></span>
      <div class="step">${esc(step)}</div>
      ${hook ? `<div class="sub">${esc(hook)}</div>` : ""}
      ${sub && sub !== hook ? `<div class="sub">${esc(sub)}</div>` : ""}
      ${pct != null ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ""}
      ${dismissable ? `<button class="dismiss" data-dismiss="${esc(id)}">Dismiss</button>` : ""}
    </div>
  </div>`;
}

function videoCard(v) {
  const tag = v.posted ? `<span class="tag posted">Posted</span>`
    : isPosting(v) ? `<span class="tag posting">Posting…</span>`
    : v.scheduled_at ? `<span class="tag sched">${esc(shortDay(v.scheduled_at))} ${hm(v.scheduled_at)}</span>` : "";
  return `<button class="card" data-id="${esc(v.id)}" aria-label="Open video ${esc(num(v))}: ${esc(v.hook)}">
    <div class="thumb"><img src="${esc(v.poster)}" alt="" loading="lazy">${tag}</div>
    <div class="meta"><span class="num">#${esc(num(v))}</span><p>${esc(v.hook)}</p></div>
  </button>`;
}

function renderLib() {
  const all = state.videos;
  const counts = { all: all.length, todo: all.filter((v) => !v.posted && !v.scheduled_at).length, sched: scheduled().length, posted: posted().length };
  document.querySelectorAll(".filters button").forEach((b) => {
    b.innerHTML = `${{ all: "All", todo: "To post", sched: "Scheduled", posted: "Posted" }[b.dataset.f]}<small>${counts[b.dataset.f]}</small>`;
  });
  const list = all.filter((v) => filter === "all" || (filter === "posted" ? v.posted : filter === "sched" ? (!v.posted && v.scheduled_at) : (!v.posted && !v.scheduled_at))).slice().reverse();
  const jobs = filter === "posted" || filter === "sched" ? "" : jobCards();
  $("#grid").innerHTML = jobs + list.map(videoCard).join("");
  const empty = $("#empty");
  empty.hidden = !!(jobs || list.length);
  empty.textContent = all.length === 0 ? "No videos yet. Type an idea above (or don't) and press Generate." : "Nothing here.";
}

/* ---------- shared ---------- */
function render() {
  if (!loaded) {
    $("#grid").innerHTML = Array.from({ length: 8 }, () => `<div class="skeleton"></div>`).join("");
    return;
  }
  const ig = state.ig || {};
  $("#ig-dot").className = "dot" + (ig.connected ? " on" : "");
  $("#ig-label").textContent = ig.connected ? "@" + ig.username : "Connect Instagram";
  if (!times) renderTimes();
  renderDash();
  renderLib();
  renderChecks();
  if ($("#ig").open) renderIG();
  if (current) { current = state.videos.find((x) => x.id === current.id) || current; renderDetailState(); }
  renderVersion();
  const busy = state.jobs.some((j) => ["queued", "writing", "rendering"].includes(j.status)) || Object.keys(state.posting || {}).length;
  document.querySelector(".brand .bars").classList.toggle("busy", !!busy);
}

function renderChecks() {
  const c = state.checks, su = state.setup || {}, box = $("#setup"), missing = [];
  if (!c.ffmpeg) missing.push("ffmpeg");
  if (!c.node || !c.playwright) missing.push("the video renderer");
  if (c.packages === false) missing.push("the voice packages");
  if (!c.models) missing.push("Bella's voice");
  let html = "";
  if (!c.claude) html += `<p><b>Claude Code wasn't found.</b> To make new videos, install Claude Code, open a terminal, type <code>claude</code> and log in once. Then reopen Fragle Studio.</p>`;
  if (su.running) {
    html += `<div class="su-row"><span class="bars busy" aria-hidden="true"><i></i><i></i><i></i></span><div><b>${esc(su.step || "Setting up")}${su.pct != null ? ` ${su.pct}%` : ""}</b><p>This runs once and takes a few minutes.</p></div></div>`;
  } else if (missing.length) {
    html += `<div class="su-row"><div><b>One-time setup needed to make videos.</b> <span>Missing: ${missing.join(", ")}.</span>${su.error ? `<p class="su-err">Last try failed: ${esc(su.error)}</p>` : ""}</div><button class="primary" id="su-go">${su.error ? "Try again" : "Set up now"}</button></div>`;
  }
  box.hidden = !html;
  box.innerHTML = html;
  box.classList.toggle("ok", !!su.running);
  $("#go").disabled = !!(missing.length || !c.claude || su.running);
  const btn = $("#su-go");
  if (btn) btn.onclick = async () => { btn.disabled = true; try { await api("/api/setup", {}); toast("Setting up…"); } catch (err) { toast(err.message); } refresh(true); };
}

function setView(v) {
  view = v;
  document.querySelectorAll(".tabs button").forEach((b) => { if (b.dataset.view === v) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
  $("#view-dash").hidden = v !== "dash";
  $("#view-lib").hidden = v !== "lib";
  try { localStorage.setItem("fragle-view", v); } catch {}
}
document.querySelector(".tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setView(b.dataset.view); });

/* ---------- detail ---------- */
function openDetail(id) {
  const v = state.videos.find((x) => x.id === id);
  if (!v) return;
  current = v;
  $("#d-id").textContent = `#${v.id}`;
  $("#d-hook").textContent = v.hook;
  $("#d-notes").innerHTML = (v.notes || []).map(([n, bg, fg]) => `<span style="background:${esc(bg)};color:${esc(fg)}">${esc(n)}</span>`).join("");
  const ans = $("#d-answer");
  ans.textContent = "Show answer";
  ans.setAttribute("aria-expanded", "false");
  ans.hidden = !v.answer;
  $("#d-caption").value = v.caption;
  $("#d-download").href = v.video;
  $("#d-download").setAttribute("download", `fragle-${v.id}.mp4`);
  $("#d-when").value = localInput(v.scheduled_at || nextFreeSlot());
  renderDetailState();
  const vid = $("#d-video");
  vid.poster = v.poster;
  vid.src = v.video;
  $("#detail").showModal();
}

function renderDetailState() {
  const v = current, ig = state.ig || {}, p = (state.posting || {})[v.id], btn = $("#d-ig"), st = $("#d-ig-status");
  $("#d-posted").textContent = v.posted ? "Mark as not posted" : "Mark as posted";
  $("#d-sched").hidden = v.posted;
  $("#d-sched-remove").hidden = !v.scheduled_at;
  $("#d-sched-save").textContent = v.scheduled_at ? "Move" : "Schedule";
  if (v.posted) {
    btn.textContent = "Posted on Instagram";
    btn.disabled = true;
    st.innerHTML = v.permalink ? `<a href="${esc(v.permalink)}" target="_blank" rel="noopener">Open the post ↗</a>` : "";
  } else if (p) {
    btn.textContent = "Posting…";
    btn.disabled = true;
    st.textContent = p.step + " (this can take a minute or two)";
  } else {
    btn.textContent = ig.connected ? "Post to Instagram now" : "Connect Instagram to post";
    btn.disabled = false;
    st.textContent = v.post_error ? `Last try didn't post: ${v.post_error}` : v.scheduled_at ? `Scheduled for ${dayLabel(v.scheduled_at)} at ${hm(v.scheduled_at)}.` : "";
  }
}

function closeDetail() {
  const vid = $("#d-video");
  vid.pause();
  vid.removeAttribute("src");
  vid.load();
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
  try { await navigator.clipboard.writeText(current.caption); } catch { $("#d-caption").select(); document.execCommand("copy"); }
  toast("Caption copied");
});
$("#d-posted").addEventListener("click", async () => {
  try {
    await api(`/api/videos/${current.id}/posted`, { posted: !current.posted });
    toast(!current.posted ? "Marked as posted" : "Moved back to To post");
    refresh(true);
  } catch (err) { toast(err.message); }
});
$("#d-folder").addEventListener("click", () => api(`/api/videos/${current.id}/reveal-folder`, {}).catch((err) => toast(err.message)));
$("#d-delete").addEventListener("click", async () => {
  if (!confirm("Delete this video? It goes to the trash folder inside Fragle Studio.")) return;
  try { await api(`/api/videos/${current.id}/delete`, {}); closeDetail(); toast("Video deleted"); refresh(true); } catch (err) { toast(err.message); }
});
$("#d-ig").addEventListener("click", async () => {
  if (!(state.ig || {}).connected) return openIG();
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
$("#ig-close").addEventListener("click", () => $("#ig").close());
$("#ig").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#ig-connect").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#ig-connect-btn");
  btn.disabled = true;
  btn.textContent = "Checking…";
  $("#ig-err").textContent = "";
  try {
    const r = await api("/api/instagram/connect", { token: $("#ig-token").value, account_id: $("#ig-account").value });
    $("#ig-token").value = "";
    toast(`Connected as @${r.username}`);
    await refresh(true);
    $("#ig").close();
  } catch (err) {
    $("#ig-err").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Connect";
  }
});
$("#ig-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Instagram? The token is removed from this computer and scheduled posts pause.")) return;
  await api("/api/instagram/disconnect", {}).catch(() => {});
  refresh(true);
});

/* ---------- library events ---------- */
$("#composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idea = $("#idea").value.trim();
  const count = +new FormData(e.target).get("count");
  $("#go").disabled = true;
  try {
    await api("/api/generate", { idea, count });
    $("#idea").value = "";
    toast(`Making ${count} video${count > 1 ? "s" : ""}. You can keep working.`);
    if (filter !== "all") setFilter("all");
    refresh(true);
  } catch (err) { toast(err.message); } finally { renderChecks(); }
});
function setFilter(f) {
  filter = f;
  document.querySelectorAll(".filters button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === f)));
  renderLib();
}
document.querySelector(".filters").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setFilter(b.dataset.f); });
$("#grid").addEventListener("click", async (e) => {
  const d = e.target.closest("[data-dismiss]");
  if (d) { await api(`/api/jobs/${d.dataset.dismiss}/dismiss`, {}).catch(() => {}); return refresh(true); }
  const c = e.target.closest(".card[data-id]");
  if (c) openDetail(c.dataset.id);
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
      if (document.activeElement && document.activeElement.matches("#view-dash input[type=datetime-local], #times input")) return; // don't redraw under the cursor
      render();
    }
  } catch {
    if (!loaded) { loaded = true; render(); }
    if ((state.update || {}).status === "ready") toast("Updating… back in a few seconds");
    else toast("Can't reach Fragle Studio. Is it still running?");
  }
}
function loop() {
  const busy = state.jobs.some((j) => ["queued", "writing", "rendering"].includes(j.status)) || (state.setup || {}).running || Object.keys(state.posting || {}).length;
  setTimeout(() => refresh().then(loop), busy ? 1500 : 5000);
}
setInterval(() => { // live countdown
  const el = document.querySelector("[data-count]");
  if (el && !isPosting({ id: (scheduled()[0] || {}).id })) el.textContent = until(+el.dataset.count);
}, 15000);

try { const v = localStorage.getItem("fragle-view"); if (v === "lib" || v === "dash") setView(v); } catch {}
render();
refresh().then(loop);
