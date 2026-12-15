"use strict";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let state = { videos: [], jobs: [], checks: {} };
let filter = "all";
let loaded = false;
let current = null;

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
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
  toast.timer = setTimeout(() => t.classList.remove("on"), 2200);
}

/* ---------- rendering ---------- */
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
        if (it.status === "done") continue; // the finished video shows up as a normal card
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
  const n = v.id.split("-")[0];
  return `<button class="card" data-id="${esc(v.id)}" aria-label="Open video ${esc(n)}: ${esc(v.hook)}">
    <div class="thumb">
      <img src="${esc(v.poster)}" alt="" loading="lazy">
      ${v.posted ? `<span class="tag posted">Posted</span>` : (state.posting || {})[v.id] && !(state.posting[v.id].error) ? `<span class="tag posting">Posting…</span>` : ""}
    </div>
    <div class="meta"><span class="num">#${esc(n)}</span><p>${esc(v.hook)}</p></div>
  </button>`;
}

function render() {
  const grid = $("#grid"), empty = $("#empty");
  if (!loaded) {
    grid.innerHTML = Array.from({ length: 8 }, () => `<div class="skeleton"></div>`).join("");
    return;
  }
  const all = state.videos;
  const posted = all.filter((v) => v.posted).length;
  $("#counts").innerHTML = `<b>${all.length}</b> video${all.length === 1 ? "" : "s"} · <b>${all.length - posted}</b> to post`;
  document.querySelectorAll(".filters button").forEach((b) => {
    const c = { all: all.length, todo: all.length - posted, posted }[b.dataset.f];
    b.innerHTML = `${b.textContent.replace(/\d+$/, "").trim()}<small>${c}</small>`;
  });

  const list = all.filter((v) => filter === "all" || (filter === "posted") === v.posted).slice().reverse();
  const jobs = filter === "posted" ? "" : jobCards();
  grid.innerHTML = jobs + list.map(videoCard).join("");

  empty.hidden = !!(jobs || list.length);
  empty.textContent = all.length === 0 ? "No videos yet. Type an idea above (or don't) and press Generate."
    : filter === "posted" ? "Nothing marked as posted yet." : "Everything is posted. Make some more.";

  const ig = state.ig || {};
  $("#ig-dot").className = "dot" + (ig.connected ? (ig.auto ? " auto" : " on") : "");
  $("#ig-open").title = ig.connected ? `Connected as @${ig.username}${ig.auto ? " · auto-posting" : ""}` : "Not connected";
  if ($("#ig").open) renderIG();
  if (current) {
    current = state.videos.find((x) => x.id === current.id) || current;
    renderDetailIG();
  }
  const busy = state.jobs.some((j) => ["queued", "writing", "rendering"].includes(j.status));
  document.querySelector(".brand .bars").classList.toggle("busy", busy);
  renderChecks();
}

function renderChecks() {
  const c = state.checks, su = state.setup || {}, box = $("#setup"), missing = [];
  if (!c.ffmpeg) missing.push("ffmpeg");
  if (!c.node || !c.playwright) missing.push("the video renderer");
  if (!c.packages) missing.push("the voice packages");
  if (!c.models) missing.push("Bella's voice");
  let html = "";
  if (!c.claude) {
    html += `<p><b>Claude Code wasn't found.</b> Install it, open a terminal, type <code>claude</code> and log in once. Then reopen Fragle Studio.</p>`;
  }
  if (su.running) {
    html += `<div class="su-row"><span class="bars busy" aria-hidden="true"><i></i><i></i><i></i></span><div><b>${esc(su.step || "Setting up")}${su.pct != null ? ` ${su.pct}%` : ""}</b>
      <p>This runs once and takes a few minutes. Windows may ask for permission: click Yes.</p></div></div>`;
  } else if (missing.length) {
    html += `<div class="su-row"><div><b>One-time setup needed.</b> <span>Missing: ${missing.join(", ")}.</span>
      ${su.error ? `<p class="su-err">Last try failed: ${esc(su.error)}</p>` : ""}</div>
      <button class="primary" id="su-go">${su.error ? "Try again" : "Set up now"}</button></div>`;
  }
  box.hidden = !html;
  box.innerHTML = html;
  box.classList.toggle("ok", !!su.running);
  $("#go").disabled = !!(missing.length || !c.claude || su.running);
  const btn = $("#su-go");
  if (btn) btn.onclick = async () => {
    btn.disabled = true;
    try { await api("/api/setup", {}); toast("Setting up. You can leave this open."); } catch (err) { toast(err.message); }
    refresh();
  };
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
  ans.textContent = "Show answer";
  ans.setAttribute("aria-expanded", "false");
  ans.hidden = !v.answer;
  $("#d-caption").value = v.caption;
  $("#d-download").href = v.video;
  $("#d-download").setAttribute("download", `fragle-${v.id}.mp4`);
  $("#d-posted").textContent = v.posted ? "Mark as not posted" : "Mark as posted";
  renderDetailIG();
  const vid = $("#d-video");
  vid.poster = v.poster;
  vid.src = v.video;
  $("#detail").showModal();
}

function renderDetailIG() {
  const v = current, ig = state.ig || {}, p = (state.posting || {})[v.id], btn = $("#d-ig"), st = $("#d-ig-status");
  if (v.posted) {
    btn.textContent = "Posted on Instagram";
    btn.disabled = true;
    st.innerHTML = v.permalink ? `<a href="${esc(v.permalink)}" target="_blank" rel="noopener">Open the post ↗</a>` : "";
  } else if (p && !p.error) {
    btn.textContent = "Posting…";
    btn.disabled = true;
    st.textContent = p.step + " (this can take a minute or two)";
  } else {
    btn.textContent = ig.connected ? "Post to Instagram now" : "Connect Instagram to post";
    btn.disabled = false;
    st.textContent = p && p.error ? `Didn't post: ${p.error}` : "";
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

/* ---------- instagram ---------- */
function renderIG() {
  const ig = state.ig || {};
  $("#ig-connect").hidden = !!ig.connected;
  $("#ig-on").hidden = !ig.connected;
  if (!ig.connected) return;
  $("#ig-user").textContent = "@" + ig.username;
  $("#ig-auto").checked = ig.auto;
  document.querySelectorAll("#ig-per input").forEach((r) => { r.checked = +r.value === ig.per_day; });
  const nxt = ig.next ? new Date(ig.next.replace(" ", "T")) : null;
  const left = state.videos.filter((v) => !v.posted).length;
  $("#ig-next").textContent = !ig.auto ? "Auto-posting is off. You can still post any video from its page."
    : nxt ? `Next post: ${nxt.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })} · ${left} video${left === 1 ? "" : "s"} waiting. Keep the app open.`
    : "";
  $("#ig-last").textContent = ig.last_error ? "Last auto-post: " + ig.last_error : "";
}

$("#ig-open").addEventListener("click", () => { renderIG(); $("#ig").showModal(); });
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
    await refresh();
    renderIG();
  } catch (err) {
    $("#ig-err").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Connect";
  }
});

async function igSettings(body) {
  try { await api("/api/instagram/settings", body); await refresh(); renderIG(); } catch (err) { toast(err.message); }
}
$("#ig-auto").addEventListener("change", (e) => {
  igSettings({ auto: e.target.checked });
  toast(e.target.checked ? "Auto-posting on" : "Auto-posting off");
});
$("#ig-per").addEventListener("change", (e) => igSettings({ per_day: +e.target.value }));
$("#ig-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Instagram? The token is removed from this computer.")) return;
  await api("/api/instagram/disconnect", {}).catch(() => {});
  await refresh();
  renderIG();
});

$("#d-ig").addEventListener("click", async () => {
  if (!(state.ig || {}).connected) { renderIG(); $("#ig").showModal(); return; }
  if (!confirm("Post this Reel to Instagram now, with its caption?")) return;
  try {
    await api(`/api/videos/${current.id}/publish`, {});
    toast("Posting to Instagram…");
    await refresh();
  } catch (err) { toast(err.message); }
});

/* ---------- events ---------- */
$("#composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idea = $("#idea").value.trim();
  const count = +new FormData(e.target).get("count");
  $("#go").disabled = true;
  try {
    await api("/api/generate", { idea, count });
    $("#idea").value = "";
    toast(`Making ${count} video${count > 1 ? "s" : ""}. You can keep working.`);
    if (filter === "posted") setFilter("all");
    await refresh();
  } catch (err) {
    toast(err.message);
  } finally {
    renderChecks();
  }
});

function setFilter(f) {
  filter = f;
  document.querySelectorAll(".filters button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.f === f)));
  render();
}
document.querySelector(".filters").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) setFilter(b.dataset.f);
});

$("#grid").addEventListener("click", async (e) => {
  const d = e.target.closest("[data-dismiss]");
  if (d) { await api(`/api/jobs/${d.dataset.dismiss}/dismiss`, {}).catch(() => {}); return refresh(); }
  const c = e.target.closest(".card[data-id]");
  if (c) openDetail(c.dataset.id);
});

$("#d-close").addEventListener("click", closeDetail);
$("#detail").addEventListener("cancel", (e) => { e.preventDefault(); closeDetail(); });
$("#detail").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeDetail(); });

$("#d-answer").addEventListener("click", (e) => {
  const open = e.currentTarget.getAttribute("aria-expanded") === "true";
  e.currentTarget.setAttribute("aria-expanded", String(!open));
  e.currentTarget.textContent = open ? "Show answer" : current.answer;
});

$("#d-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(current.caption);
  } catch {
    const t = $("#d-caption");
    t.select();
    document.execCommand("copy");
  }
  toast("Caption copied");
});

$("#d-posted").addEventListener("click", async () => {
  const v = current;
  try {
    await api(`/api/videos/${v.id}/posted`, { posted: !v.posted });
    v.posted = !v.posted;
    $("#d-posted").textContent = v.posted ? "Mark as not posted" : "Mark as posted";
    toast(v.posted ? "Marked as posted" : "Moved back to To post");
    refresh();
  } catch (err) { toast(err.message); }
});

$("#d-folder").addEventListener("click", () => api(`/api/videos/${current.id}/reveal-folder`, {}).catch((err) => toast(err.message)));

$("#d-delete").addEventListener("click", async () => {
  if (!confirm("Delete this video? It goes to the trash folder inside Fragle Studio.")) return;
  try {
    await api(`/api/videos/${current.id}/delete`, {});
    closeDetail();
    toast("Video deleted");
    refresh();
  } catch (err) { toast(err.message); }
});

$("#quit").addEventListener("click", async () => {
  if (!confirm("Close Fragle Studio? Videos that are still being made will stop.")) return;
  await api("/api/quit", {}).catch(() => {});
  document.body.innerHTML = `<p class="empty">Fragle Studio is closed. Open it again from the icon on your desktop.</p>`;
});

/* ---------- polling ---------- */
async function refresh() {
  try {
    const s = await api("/api/state");
    const sig = JSON.stringify(s);
    if (sig !== refresh.last || !loaded) {
      refresh.last = sig;
      state = s;
      loaded = true;
      render();
    }
  } catch {
    if (!loaded) { loaded = true; render(); }
    toast("Can't reach Fragle Studio. Is the black window still open?");
  }
}

function loop() {
  const busy = state.jobs.some((j) => ["queued", "writing", "rendering"].includes(j.status)) || (state.setup || {}).running
    || Object.values(state.posting || {}).some((p) => !p.error);
  setTimeout(() => refresh().then(loop), busy ? 1500 : 6000);
}

render();
refresh().then(loop);
