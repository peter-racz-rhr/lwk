// Fragle Studio cloud poster: keeps scheduled Reels in Workers KV and posts them to Instagram on time,
// even when the PC that made them is off. Runs on the owner's own Cloudflare account (free plan).
//
// KV keys (binding FRAGLE):
//   cfg          {token, account, host, base}        written by the app
//   plan         {id: {at, caption, vk}}             written by the app (what should be posted when)
//   state        {id: {state, at, container, ...}}   written only by the cron (what happened)
//   vid:<id>     the mp4 bytes                       written by the app, deleted after posting
//   img:<id>     the cover picture (jpg)             written by the app, deleted with the video
//   edits        {id: {at?, caption?, ts}}           changes made on the phone, picked up by the app
// Auth: the app sends "Authorization: Bearer <APP_KEY>" (APP_KEY is a Worker secret).
// The phone page (/m) sends "x-fragle-key: <mkey>" (mkey is made by the app and kept in cfg).

import MOBILE from "./mobile.html";

const API_VERSION = "v21.0";
const GAP = 20 * 60;          // overdue posts go out at least 20 minutes apart
const GIVE_UP = 45 * 60;      // a container that never finishes processing

const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
const now = () => Math.floor(Date.now() / 1000);
const get = async (env, k) => (await env.FRAGLE.get(k, "json")) || {};

function authed(req, env) {
  const h = req.headers.get("authorization") || "";
  return env.APP_KEY && h === `Bearer ${env.APP_KEY}`;
}

async function ig(cfg, method, path, params) {
  const url = `${cfg.host}/${API_VERSION}/${path}`;
  const body = new URLSearchParams({ ...params, access_token: cfg.token });
  const r = method === "GET" ? await fetch(`${url}?${body}`) : await fetch(url, { method, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error((d.error && (d.error.error_user_msg || d.error.message)) || `Instagram said ${r.status}`);
  return d;
}

async function tick(env) {
  const cfg = await get(env, "cfg");
  if (!cfg.token || !cfg.account || !cfg.base) return { skipped: "not configured" };
  const plan = await get(env, "plan"), state = await get(env, "state");
  let changed = false;
  const t = now();

  // 1. finish a Reel that Instagram is still processing
  const busy = Object.entries(state).find(([, s]) => s.state === "processing");
  if (busy) {
    const [id, s] = busy;
    try {
      const st = await ig(cfg, "GET", s.container, { fields: "status_code,status" });
      if (st.status_code === "FINISHED") {
        const p = await ig(cfg, "POST", `${cfg.account}/media_publish`, { creation_id: s.container });
        let link = null;
        try { link = (await ig(cfg, "GET", p.id, { fields: "permalink" })).permalink; } catch {}
        state[id] = { ...s, state: "posted", media_id: p.id, permalink: link, posted_at: now() };
        state._last_post_at = now();
        await env.FRAGLE.delete(`vid:${id}`);
      } else if (st.status_code === "ERROR" || st.status_code === "EXPIRED" || t - s.started > GIVE_UP) {
        state[id] = { ...s, state: "failed", error: st.status || `Instagram couldn't process the video (${st.status_code || "timeout"})` };
      }
    } catch (e) {
      state[id] = { ...s, state: "failed", error: String(e.message || e) };
    }
    changed = true;
  } else {
    // 2. start the next due Reel
    const done = (id, p) => state[id] && (state[id].state === "posted" || (state[id].state === "failed" && state[id].at === p.at));
    const due = Object.entries(plan).filter(([id, p]) => p.at <= t && !done(id, p)).sort((a, b) => a[1].at - b[1].at);
    const last = state._last_post_at || 0;
    if (due.length && (due[0][1].at > t - 600 || t - last >= GAP)) {
      const [id, p] = due[0];
      try {
        const c = await ig(cfg, "POST", `${cfg.account}/media`, {
          media_type: "REELS", video_url: `${cfg.base}/v/${encodeURIComponent(id)}/${p.vk}.mp4`, caption: p.caption || "", share_to_feed: "true",
        });
        state[id] = { state: "processing", at: p.at, container: c.id, started: t };
      } catch (e) {
        state[id] = { state: "failed", at: p.at, error: String(e.message || e) };
      }
      changed = true;
    }
  }
  state._last_run = t;
  // keep writes low (free plan: 1,000 a day): only save when something happened, or every ~30 minutes as a heartbeat
  if (changed || t - (state._saved || 0) > 1800) {
    state._saved = t;
    await env.FRAGLE.put("state", JSON.stringify(state));
  }
  return { ok: true, changed };
}

// ---------- phone page ----------
async function phoneData(env, cfg) {
  const plan = await get(env, "plan"), state = await get(env, "state");
  const items = Object.entries(plan).map(([id, p]) => ({
    id, at: p.at, caption: p.caption || "", hook: p.hook || "", answer: p.answer || "", notes: p.notes || [],
    status: (state[id] && (state[id].state === "posted" || state[id].at === p.at)) ? state[id].state : "scheduled",
    error: state[id] && state[id].at === p.at ? state[id].error || null : null,
    permalink: state[id] && state[id].permalink || null,
  })).sort((a, b) => a.at - b.at);
  const out = { items, now: now(), last_run: state._last_run || null, account: null, media: [], ig_error: null };
  if (cfg.token && cfg.account) {
    try {
      const fields = cfg.host.includes("instagram") ? "username,followers_count,media_count" : "username,followers_count,media_count";
      out.account = await ig(cfg, "GET", cfg.account, { fields });
      const m = await ig(cfg, "GET", `${cfg.account}/media`, { fields: "id,caption,timestamp,like_count,comments_count,permalink,thumbnail_url,media_url,media_type", limit: "24" });
      out.media = (m.data || []).map((x) => ({ id: x.id, caption: (x.caption || "").split("\n")[0], at: Math.floor(Date.parse(x.timestamp) / 1000),
        likes: x.like_count || 0, comments: x.comments_count || 0, link: x.permalink, thumb: x.thumbnail_url || (x.media_type === "IMAGE" ? x.media_url : null) }));
    } catch (e) { out.ig_error = String(e.message || e); }
  }
  return out;
}

async function phoneEdit(env, b) {
  const plan = await get(env, "plan"), edits = await get(env, "edits");
  const id = String(b.id || "");
  if (!plan[id]) return json({ error: "That video isn't in the cloud schedule any more." }, 404);
  const state = await get(env, "state");
  if (state[id] && (state[id].state === "posted" || state[id].state === "processing")) return json({ error: "It's already posting or posted." }, 409);
  const e = edits[id] || {};
  if ("at" in b) {
    if (b.at === null) { e.at = null; }  // removed from the schedule: the cron skips it, the app unschedules it
    else { const at = Math.floor(Number(b.at)); if (!(at > 0)) return json({ error: "Bad time" }, 400); plan[id].at = at; e.at = at; }
  }
  if (typeof b.caption === "string") { plan[id].caption = b.caption.slice(0, 2200); e.caption = plan[id].caption; }
  e.ts = Date.now();
  edits[id] = e;
  if (e.at === null) delete plan[id];
  await env.FRAGLE.put("plan", JSON.stringify(plan));
  await env.FRAGLE.put("edits", JSON.stringify(edits));
  return json({ ok: true });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/m" || path === "/m/") return new Response(MOBILE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    if (path === "/m/manifest.json") return json({ name: "Fragle Studio", short_name: "Fragle", start_url: "/m", display: "standalone", background_color: "#0d0d0c", theme_color: "#0d0d0c",
      icons: [{ src: "/m/icon.svg", sizes: "any", type: "image/svg+xml" }] });
    if (path === "/m/icon.svg") return new Response(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#141413"/><rect x="7" y="8" width="18" height="4" rx="2" fill="#f2a65a"/><rect x="7" y="14" width="13" height="4" rx="2" fill="#e86a8e"/><rect x="7" y="20" width="8" height="4" rx="2" fill="#7fb7a4"/></svg>`,
      { headers: { "content-type": "image/svg+xml", "cache-control": "max-age=86400" } });
    if (path.startsWith("/api/m/")) {
      const cfg = await get(env, "cfg");
      const key = req.headers.get("x-fragle-key") || url.searchParams.get("k") || "";
      if (!cfg.mkey || key !== cfg.mkey) return json({ error: "locked" }, 401);
      if (path === "/api/m/data") return json(await phoneData(env, cfg));
      if (path === "/api/m/edit" && req.method === "POST") return phoneEdit(env, await req.json());
      const f = path.match(/^\/api\/m\/(video|poster)\/([^/]+)$/);
      if (f) {
        const id = decodeURIComponent(f[2]);
        const obj = await env.FRAGLE.get(`${f[1] === "video" ? "vid" : "img"}:${id}`, "arrayBuffer");
        if (!obj) return new Response("not found", { status: 404 });
        const type = f[1] === "video" ? "video/mp4" : "image/jpeg", size = obj.byteLength;
        const r = (req.headers.get("range") || "").match(/bytes=(\d*)-(\d*)/);
        if (r && (r[1] || r[2])) {  // iPhones only play videos that can be fetched in pieces
          let a = r[1] ? +r[1] : size - +r[2], b2 = r[1] && r[2] ? Math.min(+r[2], size - 1) : size - 1;
          return new Response(obj.slice(a, b2 + 1), { status: 206, headers: { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${a}-${b2}/${size}`, "content-length": String(b2 - a + 1) } });
        }
        return new Response(obj, { headers: { "content-type": type, "accept-ranges": "bytes", "content-length": String(size), "cache-control": "private, max-age=3600" } });
      }
      return json({ error: "not found" }, 404);
    }

    // public: Instagram downloads the video from here (the random vk makes the link unguessable)
    const v = path.match(/^\/v\/([^/]+)\/([\w-]+)\.mp4$/);
    if (v && (req.method === "GET" || req.method === "HEAD")) {
      const id = decodeURIComponent(v[1]);
      const plan = await get(env, "plan");
      if (!plan[id] || plan[id].vk !== v[2]) return new Response("not found", { status: 404 });
      const obj = await env.FRAGLE.get(`vid:${id}`, "arrayBuffer");
      if (!obj) return new Response("not found", { status: 404 });
      return new Response(req.method === "HEAD" ? null : obj, { headers: { "content-type": "video/mp4", "content-length": String(obj.byteLength) } });
    }
    if (path === "/") return new Response("Fragle Studio cloud poster is running.", { headers: { "content-type": "text/plain" } });
    if (!path.startsWith("/api/")) return new Response("not found", { status: 404 });
    if (!authed(req, env)) return json({ error: "unauthorized" }, 401);

    if (path === "/api/ping") return json({ ok: true, time: now() });
    if (path === "/api/config" && req.method === "POST") {
      const b = await req.json();
      const cfg = await get(env, "cfg");
      for (const k of ["token", "account", "host", "base", "mkey"]) if (b[k]) cfg[k] = b[k];
      await env.FRAGLE.put("cfg", JSON.stringify(cfg));
      return json({ ok: true });
    }
    const m = path.match(/^\/api\/video\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (req.method === "PUT") { await env.FRAGLE.put(`vid:${id}`, await req.arrayBuffer()); return json({ ok: true }); }
      if (req.method === "DELETE") { await env.FRAGLE.delete(`vid:${id}`); await env.FRAGLE.delete(`img:${id}`); return json({ ok: true }); }
    }
    const pm = path.match(/^\/api\/poster\/([^/]+)$/);
    if (pm && req.method === "PUT") { await env.FRAGLE.put(`img:${decodeURIComponent(pm[1])}`, await req.arrayBuffer()); return json({ ok: true }); }
    if (path === "/api/edits" && req.method === "GET") return json(await get(env, "edits"));
    if (path === "/api/edits/clear" && req.method === "POST") {  // the app took these; keep newer ones made meanwhile
      const b = await req.json(), edits = await get(env, "edits");
      for (const [id, ts] of Object.entries(b.done || {})) if (edits[id] && edits[id].ts <= ts) delete edits[id];
      await env.FRAGLE.put("edits", JSON.stringify(edits));
      return json({ ok: true });
    }
    if (path === "/api/plan" && req.method === "POST") {
      const b = await req.json();
      await env.FRAGLE.put("plan", JSON.stringify(b.items || {}));
      return json({ ok: true });
    }
    if (path === "/api/status") {
      const st = await get(env, "state"), cfg = await get(env, "cfg");
      return json({ state: st, configured: !!(cfg.token && cfg.account), time: now() });
    }
    if (path === "/api/run" && req.method === "POST") return json(await tick(env));  // for testing
    return json({ error: "not found" }, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env));
  },
};
