// Fragle Studio cloud poster: keeps scheduled Reels in Workers KV and posts them to Instagram on time,
// even when the PC that made them is off. Runs on the owner's own Cloudflare account (free plan).
//
// KV keys (binding FRAGLE):
//   cfg          {token, account, host, base}        written by the app
//   plan         {id: {at, caption, vk}}             written by the app (what should be posted when)
//   state        {id: {state, at, container, ...}}   written only by the cron (what happened)
//   vid:<id>     the mp4 bytes                       written by the app, deleted after posting
// Auth: the app sends "Authorization: Bearer <APP_KEY>" (APP_KEY is a Worker secret).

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

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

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
      for (const k of ["token", "account", "host", "base"]) if (b[k]) cfg[k] = b[k];
      await env.FRAGLE.put("cfg", JSON.stringify(cfg));
      return json({ ok: true });
    }
    const m = path.match(/^\/api\/video\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (req.method === "PUT") { await env.FRAGLE.put(`vid:${id}`, await req.arrayBuffer()); return json({ ok: true }); }
      if (req.method === "DELETE") { await env.FRAGLE.delete(`vid:${id}`); return json({ ok: true }); }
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
