// The game is static files. This Worker only adds a tiny counter so Fragle Studio can see
// how many people come from the Instagram bio link and how many of them play.
// It stores daily totals per source and event, nothing about the person.
const SOURCES = new Set(["ig", "tt", "yt", "other"]);
const EVENTS = new Set(["visit", "play", "finish"]);
const json = (o, status = 200) => new Response(JSON.stringify(o), {
  status, headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" } });

async function count(env, src, ev) {
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("INSERT INTO hits (day, src, ev, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT (day, src, ev) DO UPDATE SET n = n + 1")
    .bind(day, src, ev).run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // the link in the Instagram bio: count the visit, then open the game
    if (url.pathname === "/ig" || url.pathname === "/ig/") {
      ctx.waitUntil(count(env, "ig", "visit").catch(() => {}));
      return Response.redirect(url.origin + "/?src=ig", 302);
    }
    if (url.pathname === "/hit" && request.method === "POST") {
      let b = {};
      try { b = JSON.parse(await request.text()); } catch {}
      const src = SOURCES.has(b.src) ? b.src : "other", ev = EVENTS.has(b.ev) && b.ev !== "visit" ? b.ev : null;
      if (ev) ctx.waitUntil(count(env, src, ev).catch(() => {}));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/counts") {
      const days = Math.min(120, Math.max(1, parseInt(url.searchParams.get("days") || "60", 10) || 60));
      const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
      const { results } = await env.DB.prepare("SELECT day, src, ev, n FROM hits WHERE day >= ?1 ORDER BY day").bind(since).all();
      return json({ since, rows: results });
    }
    return env.ASSETS.fetch(request);
  },
};
