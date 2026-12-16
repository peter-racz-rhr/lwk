/* Fragle: guess the fragrance from its notes. */
(function () {
  "use strict";

  const ALL = window.FRAGRANCES || [];
  ALL.forEach((f, i) => { f.rank = i + 1; });
  const $ = (sel, root = document) => root.querySelector(sel);
  const IMG_BASE = "https://fimgs.net/mdimg/perfume/375x500.";
  // Where the visitor came from (play.fragle.workers.dev/ig adds ?src=ig). Only daily totals are counted, see privacy.html.
  const SRC = (() => {
    try {
      const q = new URLSearchParams(location.search).get("src");
      if (q) history.replaceState(null, "", location.pathname + location.hash);  // nothing is stored, only kept while the page is open
      return ["ig", "tt", "yt"].includes(q) ? q : "other";
    } catch (e) { return "other"; }
  })();
  const hit = (ev) => { try { if (location.protocol === "https:") navigator.sendBeacon("/hit", JSON.stringify({ src: SRC, ev })); } catch (e) {} };
  const imgSrc = (f) => (window.BLIND_SPRITZ_IMAGES && window.BLIND_SPRITZ_IMAGES[f.id]) || IMG_BASE + f.id + ".jpg";

  // ---------- modes ----------
  // pixels: how many columns the bottle photo is shrunk to before it is blown back up.
  // blur: how hidden the bottle photo is. pixels = columns the photo is shrunk to before being
  // blown back up, px = extra CSS blur. Hard shows no photo at all until the reveal.
  const MODES = {
    easy: { label: "Easy", guesses: 10, hints: 4, top: 150, blur: { pixels: 12, px: 18 }, startNotes: Infinity, accordLabels: true, showGender: true,
      blurb: "The 150 most-voted bottles. All notes, gender and main accords are shown." },
    medium: { label: "Medium", guesses: 8, hints: 3, top: 300, blur: { pixels: 3, px: 46 }, startNotes: 0.5, accordLabels: false, showGender: false,
      blurb: "The top 300. A heavily blurred bottle; half the notes start hidden and each miss uncovers one." },
    hard: { label: "Hard", guesses: 6, hints: 3, top: 500, blur: null, startNotes: 2, accordLabels: false, showGender: false,
      blurb: "All 500. No bottle photo, two notes to start, one more after each miss." },
  };
  const GENDERS = { all: "All", Masculine: "Men", Feminine: "Women", Unisex: "Unisex" };

  // Accord bar colours, close to the ones Fragrantica uses.
  const ACCORD = {
    "white floral": "#ede3e8", floral: "#f26b8f", "yellow floral": "#f2d04e", rose: "#f0447d", tuberose: "#f4dce6", violet: "#7a2bc2",
    iris: "#b7a2e0", powdery: "#e3cdbf", sweet: "#e8475a", vanilla: "#fff2c4", caramel: "#c8822c", honey: "#f0a926", chocolate: "#5e3a24",
    cacao: "#6e4228", coffee: "#5b3a29", almond: "#f0dcb6", nutty: "#b98a52", coconut: "#f6efe2", lactonic: "#f5f0e4", cherry: "#c4123a",
    rum: "#8f3e1e", whiskey: "#a8601e", fruity: "#fb5b33", tropical: "#ff9b3d", citrus: "#f3e22c", fresh: "#9ae8f4", aquatic: "#45c3e6",
    marine: "#3aa2cf", ozonic: "#b2e3f2", salty: "#d7eef2", mineral: "#a8b6bb", metallic: "#b2bcc2", green: "#3fae3b", herbal: "#78a85d",
    aromatic: "#337d6c", lavender: "#9a85d6", "fresh spicy": "#9bc94d", "soft spicy": "#d98a52", "warm spicy": "#d0451b", cinnamon: "#b4501f",
    anis: "#c3c7a0", amber: "#c86a1a", balsamic: "#966136", woody: "#7b5a3c", earthy: "#6f5a3f", mossy: "#6b7b3a", patchouli: "#5e5a2d",
    conifer: "#2f6b4d", camphor: "#9fd1c4", oud: "#4b2f22", leather: "#6b3f2e", tobacco: "#9e6b33", smoky: "#6c6c75", animalic: "#7a4d2a",
    musky: "#c9bfd6", aldehydic: "#dfe7f2", beeswax: "#e6b34b", savory: "#a68a5b", cannabis: "#527a31",
  };
  // Pick dark or white label text, whichever has more WCAG contrast on the bar.
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * ch(n >> 16) + 0.7152 * ch((n >> 8) & 255) + 0.0722 * ch(n & 255);
  };
  const ink = (hex) => { const L = lum(hex); return (L + 0.05) / (lum("#1a1a1a") + 0.05) >= 1.05 / (L + 0.05) ? "#1a1a1a" : "#ffffff"; };

  // Colour for a single note, by the accord family it belongs to. First match wins.
  const NOTE_COLOUR = [
    [/rosewood|palisander|pepperwood/, "woody"], [/rosemary/, "aromatic"], [/leaf|leaves|green|galbanum|grass|ivy|bamboo|cucumber|reed|mate|cactus|celery|carrot|flax|bulrush/, "green"],
    [/tea/, "green"], [/blossom|flower|neroli|jasmin|hedione|tuberose|gardenia|ylang|magnolia|lily|frangipani|tiare|champaca|honeysuckle|datura|oleander/, "white floral"],
    [/rose/, "rose"], [/violet/, "violet"], [/iris|orris|heliotrope|powder/, "iris"], [/mimosa|osmanthus|immortelle|narcissus|marigold|tagetes/, "yellow floral"],
    [/peony|freesia|lotus|orchid|carnation|hyacinth|hiacynth|cyclamen|lilac|hibiscus|wisteria|camelia|floral|petal|amaryllis|bellflower|wallflower|cereus|poppy|mignonette|geranium|pelargonium|silk tree|karo|petalia/, "floral"],
    [/lavender/, "lavender"], [/sage|basil|mint|thyme|davana|buchu|tarragon|artemisia|wormwood|bay|myrtle|chamomile|fennel|angelica|clover|hawthorn/, "aromatic"],
    [/coconut/, "coconut"], [/almond|hazelnut|chestnut|pistachio|rice/, "nutty"], [/rum|cognac|whiskey|liqueur|martini|malt/, "rum"],
    [/chocolate|cacao|cocoa|coffee|truffle/, "chocolate"], [/honey|beeswax/, "honey"], [/caramel|toffee|praline|sugar|candy|marshmallow|cupcake|popcorn|licorice/, "caramel"],
    [/vanill|tonka|coumarin/, "vanilla"], [/milk|cream|kulfi/, "lactonic"],
    [/bergamot|lemon|lime|orange|mandarin|grapefruit|yuzu|citron|clementine|tangerine|petitgrain|chinotto|citrus|verbena/, "citrus"],
    [/currant|cassis|pear|peach|apple|plum|raspberr|berr|strawberr|cherr|melon|pineapple|litchi|lychee|apricot|quince|kiwi|mango|passion|fig|pomegranate|nectarine|mirabelle|papaya|persimmon|carambola|rhub|fruit|tomato|tamarind/, "fruity"],
    [/sea|water|calone|marine|ozon|aquozone|ice/, "aquatic"], [/salt|seaweed/, "salty"], [/mineral|flint|^sand$/, "mineral"],
    [/pepper|coriander|cardamom|ginger|juniper|elemi/, "fresh spicy"], [/cinnamon|clove|nutmeg|saffron|cumin|caraway|paprika|spice|spicy|anise|cassia|mace|pimento/, "warm spicy"],
    [/oud|agarwood/, "oud"], [/tobacco/, "tobacco"], [/leather|suede|castoreum/, "leather"], [/civet|animal/, "animalic"], [/incense|smoke|birch|peat/, "smoky"],
    [/patchouli/, "patchouli"], [/moss/, "mossy"], [/vetiver|cypriol/, "earthy"], [/fir|pine|cypress/, "conifer"],
    [/amber|labdanum|benzoin|opoponax|resin|styrax|balsam|myrrh|myrhh|olibanum|tolu|liquidambar|mastic/, "amber"],
    [/musk|ambrette|sylkolide|cotton/, "musky"], [/aldehyde/, "aldehydic"],
    [/cedar|sandalwood|wood|guaiac|cashmeran|mahogany|papyrus|iso e super|ambroxan|akigalawood|oak|sycamore|olive/, "woody"],
  ];
  const noteColour = (n) => { const k = n.toLowerCase(); for (const [re, acc] of NOTE_COLOUR) if (re.test(k)) return ACCORD[acc]; return "#b8b2a7"; };

  // ---------- note matching ----------
  const ALIAS = {
    "orris root": "iris", "orris": "iris", "ambrox": "ambroxan", "jasmine sambac": "jasmine", "white musk": "musk",
    "sea notes": "water notes", "sea water": "water notes", "tobacco leaf": "tobacco", "cocoa": "cacao", "olibanum": "incense",
    "cassis": "black currant", "green apple": "apple", "red apple": "apple", "black pepper": "pepper", "litchi": "lychee",
    "pelargonium": "geranium", "orange flower": "orange blossom", "african orange flower": "orange blossom",
    "mandarin orange": "mandarin", "calabrian bergamot": "bergamot", "madagascar vanilla": "vanilla", "bourbon vanilla": "vanilla",
    "virginia cedar": "cedar", "atlas cedar": "cedar", "cedarwood": "cedar", "oak moss": "oakmoss", "agarwood (oud)": "oud", "tonka": "tonka bean", "bulgarian rose": "rose", "turkish rose": "rose", "damask rose": "rose", "may rose": "rose",
  };
  const canon = (n) => { const k = n.toLowerCase().trim().replace(/™/g, ""); return ALIAS[k] || k; };
  const allNotes = (f) => [...f.top, ...f.heart, ...f.base];
  const noteSet = (f) => new Set(allNotes(f).map(canon));
  const byId = (id) => ALL.find((f) => f.id === id);

  // ---------- storage ----------
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem("blindspritz2:" + key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } },
    set(key, val) { try { localStorage.setItem("blindspritz2:" + key, JSON.stringify(val)); } catch (e) { /* storage blocked */ } },
  };

  // ---------- seeded randomness ----------
  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { let s = seed || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }
  const todayKey = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

  // ---------- state ----------
  const prefs = Object.assign({ mode: "medium", play: "daily", gender: "all" }, store.get("prefs", {}));
  const own = (o, k) => typeof k === "string" && Object.prototype.hasOwnProperty.call(o, k);
  if (!own(MODES, prefs.mode)) prefs.mode = "medium";
  if (!own(GENDERS, prefs.gender)) prefs.gender = "all";
  if (prefs.play !== "daily" && prefs.play !== "unlimited") prefs.play = "daily";
  let game = null;

  function pool() {
    const m = MODES[prefs.mode];
    const g = (f) => prefs.gender === "all" || f.gender === prefs.gender;
    const p = ALL.filter((f) => g(f) && f.rank <= m.top);
    return p.length >= 8 ? p : ALL.filter(g);
  }
  const slot = () => prefs.mode + ":" + prefs.gender;

  function pickTarget() {
    const p = pool();
    if (prefs.play === "daily") return p[hash(todayKey() + ":" + slot()) % p.length];
    const recent = store.get("recent:" + slot(), []);
    const fresh = p.filter((f) => !recent.includes(f.id));
    const from = fresh.length ? fresh : p;
    const choice = from[Math.floor(Math.random() * from.length)];
    store.set("recent:" + slot(), [choice.id, ...recent].slice(0, Math.max(0, Math.min(40, p.length - 1))));
    return choice;
  }

  function revealOrder(target, seed) {
    const r = rng(seed);
    const shuffle = (a) => a.map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    return [...new Set([...shuffle(target.base), ...shuffle(target.heart), ...shuffle(target.top)].map(canon))];
  }

  function newGame(restore) {
    const daily = prefs.play === "daily";
    const key = "daily:" + slot() + ":" + todayKey();
    if (restore && daily) {
      const saved = store.get(key, null);
      const t = saved && byId(saved.target);
      if (t && validSave(saved, t)) {
        game = { key, daily, mode: prefs.mode, gender: prefs.gender, target: t, guesses: saved.guesses, hints: saved.hints,
          over: saved.over === true, won: saved.won === true, gaveUp: saved.gaveUp === true,
          order: revealOrder(t, hash(t.id + key)), date: todayKey() };
        render(); return;
      }
    }
    const target = pickTarget();
    game = { key, daily, mode: prefs.mode, gender: prefs.gender, target, guesses: [], hints: [], over: false, won: false,
      order: revealOrder(target, hash(target.id + key)), date: todayKey() };
    save();
    render();
  }
  // Browser storage can be edited by hand, so a saved round is only reused if every field makes sense.
  function validSave(saved, target) {
    const m = MODES[prefs.mode];
    if (!saved || !Array.isArray(saved.guesses) || !Array.isArray(saved.hints)) return false;
    if (saved.guesses.length > m.guesses || saved.hints.length > m.hints) return false;
    if (!saved.guesses.every((id) => typeof id === "number" && byId(id))) return false;
    if (new Set(saved.guesses).size !== saved.guesses.length) return false;
    if (!saved.hints.every((h) => HINTS.some((x) => x.id === h))) return false;
    if (saved.won === true && saved.guesses[saved.guesses.length - 1] !== target.id) return false;
    return true;
  }

  function save() { if (game && game.daily) store.set(game.key, { ...game, target: game.target.id }); }

  // ---------- comparison ----------
  const fmtVotes = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n));
  const surname = (p) => p.split(" ").slice(-1)[0];
  function compare(guess, target) {
    const tn = noteSet(target);
    const shared = [...noteSet(guess)].filter((n) => tn.has(n));
    const num = (a, b, near) => ({ state: a === b ? "hit" : Math.abs(a - b) <= near ? "near" : "miss", dir: a === b ? 0 : b > a ? 1 : -1 });
    const top5 = (f) => f.accords.slice(0, 5);
    const sharedAcc = top5(guess).filter((a) => top5(target).includes(a)).length;
    const sharedPerf = guess.perfumers.filter((p) => target.perfumers.includes(p));
    const same = guess.id === target.id;
    const votes = num(guess.votes, target.votes, Math.round(target.votes * 0.2));
    if (votes.state === "hit" && !same) votes.state = "near";
    return [
      { label: "Brand", value: guess.brand, state: guess.brand === target.brand ? "hit" : "miss" },
      { label: "Gender", value: GENDERS[guess.gender], state: guess.gender === target.gender ? "hit" : guess.gender === "Unisex" || target.gender === "Unisex" ? "near" : "miss" },
      { label: "Country", value: guess.country, state: guess.country === target.country ? "hit" : "miss" },
      { label: "Year", value: guess.year ? String(guess.year) : "?", ...(guess.year && target.year ? num(guess.year, target.year, 4) : { state: same ? "hit" : "miss", dir: 0 }) },
      { label: "Rating", value: guess.rating.toFixed(2), ...num(Math.round(guess.rating * 100), Math.round(target.rating * 100), 10) },
      { label: "Votes", value: fmtVotes(guess.votes), ...votes },
      { label: "Main accord", value: guess.accords[0] || "?", state: guess.accords[0] === target.accords[0] ? "hit" : top5(target).includes(guess.accords[0]) ? "near" : "miss" },
      { label: "Accords", value: sharedAcc + " / 5", state: same || sharedAcc === 5 ? "hit" : sharedAcc >= 2 ? "near" : "miss" },
      { label: "Perfumer", value: guess.perfumers.length ? guess.perfumers.map(surname).join(", ") : "Unknown", state: same || (sharedPerf.length && sharedPerf.length === target.perfumers.length) ? "hit" : sharedPerf.length ? "near" : "miss" },
      { label: "Notes", value: same ? "all" : shared.length + " shared", state: same ? "hit" : shared.length ? "near" : "miss" },
    ];
  }

  // ---------- what the player can see ----------
  function startCount() {
    const m = MODES[game.mode], total = game.order.length;
    if (m.startNotes === Infinity) return Infinity;
    return m.startNotes < 1 ? Math.max(3, Math.ceil(total * m.startNotes)) : m.startNotes;
  }
  function visibleNotes() {
    const all = noteSet(game.target);
    const start = startCount();
    if (start === Infinity || game.over) return all;
    const misses = game.guesses.filter((id) => id !== game.target.id).length;
    const extra = game.hints.filter((h) => h === "note").length;
    const vis = new Set(game.order.slice(0, start + misses + extra));
    game.guesses.forEach((id) => { const g = byId(id); if (g) noteSet(g).forEach((n) => all.has(n) && vis.add(n)); });
    return vis;
  }
  function sharedNotes() {
    const s = new Set();
    game.guesses.forEach((id) => { const g = byId(id); if (g && g.id !== game.target.id) noteSet(g).forEach((n) => s.add(n)); });
    return s;
  }

  // Stand-in text for anything blurred, so the real word is never in the page.
  function fake(seed, min, max) {
    const r = rng(hash(String(seed)));
    const len = min + Math.floor(r() * (max - min + 1));
    const letters = "aeioursntlcmdpbgh";
    let s = "";
    for (let i = 0; i < len; i++) s += letters[Math.floor(r() * letters.length)];
    return s;
  }

  // ---------- hints ----------
  const HINTS = [
    { id: "accords", label: "Main accords", value: () => "", hide: (m) => m.accordLabels },
    { id: "gender", label: "Gender", value: (t) => GENDERS[t.gender], hide: (m) => m.showGender || game.gender !== "all" },
    { id: "decade", label: "Decade", value: (t) => (t.year ? Math.floor(t.year / 10) * 10 + "s" : "unknown") },
    { id: "country", label: "Country", value: (t) => t.country },
    { id: "perfumer", label: "Perfumer", value: (t) => t.perfumers.join(", ") || "not listed" },
    { id: "initial", label: "Brand initial", value: (t) => t.brand[0] + " (" + t.brand.replace(/[^A-Za-zÀ-ÿ]/g, "").length + " letters)" },
    { id: "note", label: "Extra note", value: () => "", hide: (m) => m.startNotes === Infinity, repeat: true },
  ];
  function useHint(id) {
    const m = MODES[game.mode];
    const h = HINTS.find((x) => x.id === id);
    if (game.over || !h || game.hints.length >= m.hints || (!h.repeat && game.hints.includes(id))) return;
    if (id === "note" && visibleNotes().size >= noteSet(game.target).size) return;
    if (!game.guesses.length && !game.hints.length) hit("play");
    game.hints.push(id); save(); render();
    if (phone()) openSheet(null);
  }

  // ---------- turns ----------
  function submitGuess(id) {
    if (game.over || game.guesses.includes(id) || !byId(id)) return;
    game.guesses.push(id);
    if (game.guesses.length === 1 && !game.hints.length) hit("play");
    if (id === game.target.id) { game.over = true; game.won = true; }
    else if (game.guesses.length >= MODES[game.mode].guesses) game.over = true;
    if (game.over) recordResult();
    save(); render(true);
  }
  function giveUp() { if (game.over) return; game.over = true; game.gaveUp = true; recordResult(); save(); render(true); }
  function recordResult() {
    const k = "stats:" + game.mode;
    const s = store.get(k, { played: 0, won: 0, streak: 0, best: 0 });
    s.played++;
    hit("finish");
    if (game.won) { s.won++; s.streak++; s.best = Math.max(s.best, s.streak); } else s.streak = 0;
    store.set(k, s);
  }

  // ---------- rendering ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function renderControls() {
    document.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === prefs.mode)));
    document.querySelectorAll("[data-play]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.play === prefs.play)));
    document.querySelectorAll("[data-gender]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.gender === prefs.gender)));
    placeThumbs();
    const m = MODES[prefs.mode];
    $("#mode-blurb").textContent = m.blurb + " " + m.guesses + " guesses.";
  }

  // Segmented controls: a thumb slides to the chosen option, and can be dragged.
  function placeThumbs() {
    document.querySelectorAll(".seg").forEach((seg) => {
      const thumb = seg.querySelector(".seg__thumb");
      const on = seg.querySelector('button[aria-pressed="true"]');
      if (!thumb || !on || seg.classList.contains("is-dragging")) return;
      thumb.style.setProperty("--x", on.offsetLeft + "px");
      thumb.style.setProperty("--tw", on.offsetWidth + "px");
    });
  }
  function setupSegments() {
    document.querySelectorAll(".seg").forEach((seg) => {
      const thumb = document.createElement("span");
      thumb.className = "seg__thumb";
      seg.prepend(thumb);
      seg.classList.add("has-thumb");
      const buttons = [...seg.querySelectorAll("button")];
      let startX = 0, grabOffset = 0, dragging = false, pointer = null, suppressClick = false;
      const nearest = (x) => buttons.reduce((best, b) => {
        const d = Math.abs(b.offsetLeft + b.offsetWidth / 2 - x);
        return d < best.d ? { b, d } : best;
      }, { b: buttons[0], d: Infinity }).b;
      seg.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        pointer = e.pointerId; startX = e.clientX; dragging = false;
        const on = seg.querySelector('button[aria-pressed="true"]') || buttons[0];
        const box = seg.getBoundingClientRect();
        grabOffset = e.clientX - box.left - on.offsetLeft;
        if (grabOffset < 0 || grabOffset > on.offsetWidth) grabOffset = on.offsetWidth / 2;
      });
      seg.addEventListener("pointermove", (e) => {
        if (e.pointerId !== pointer) return;
        if (!dragging && Math.abs(e.clientX - startX) < 5) return;
        if (!dragging) { dragging = true; seg.classList.add("is-dragging"); try { seg.setPointerCapture(pointer); } catch (err) { /* ignore */ } }
        const box = seg.getBoundingClientRect();
        const w = parseFloat(thumb.style.getPropertyValue("--tw")) || 60;
        const x = Math.min(Math.max(e.clientX - box.left - grabOffset, 4), box.width - w - 4);
        thumb.style.setProperty("--x", x + "px");
        const target = nearest(x + w / 2);
        thumb.style.setProperty("--tw", target.offsetWidth + "px");
        buttons.forEach((b) => b.classList.toggle("is-near", b === target));
      });
      const end = (e) => {
        if (e.pointerId !== pointer) return;
        pointer = null;
        if (!dragging) return;
        const box = seg.getBoundingClientRect();
        const x = parseFloat(thumb.style.getPropertyValue("--x")) + (parseFloat(thumb.style.getPropertyValue("--tw")) || 0) / 2;
        const target = nearest(Math.max(0, Math.min(x, box.width)));
        dragging = false; suppressClick = true;
        seg.classList.remove("is-dragging");
        buttons.forEach((b) => b.classList.remove("is-near"));
        if (target.getAttribute("aria-pressed") !== "true") target.click();
        placeThumbs();
        setTimeout(() => { suppressClick = false; }, 0);
      };
      seg.addEventListener("pointerup", end);
      seg.addEventListener("pointercancel", end);
      seg.addEventListener("click", (e) => { if (suppressClick && e.isTrusted) { e.stopPropagation(); e.preventDefault(); } }, true);
    });
    window.addEventListener("resize", () => { placeThumbs(); if (game) requestAnimationFrame(fitNotes); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { placeThumbs(); if (game) fitNotes(); });
  }

  // The hidden bottle is drawn into a canvas from a tiny copy of the photo, so the
  // page never holds a sharp image that could be dragged out or saved.
  let drawToken = 0;
  function renderBottle(justEnded) {
    const t = game.target, m = MODES[game.mode];
    const fig = $("#bottle"), canvas = $("#bottle-blur"), frame = $("#bottle-frame");
    const key = t.id + ":" + game.mode;
    fig.classList.toggle("bottle--revealed", game.over);
    fig.classList.toggle("bottle--nophoto", !m.blur && !game.over);
    if (m.blur) fig.style.setProperty("--blur", m.blur.px + "px");
    if (game.over) {
      let img = $("#bottle-img");
      if (!img || img.dataset.id !== String(t.id)) {
        if (img) img.remove();
        img = new Image();
        img.id = "bottle-img"; img.dataset.id = String(t.id); img.width = 375; img.height = 500; img.draggable = false;
        img.alt = t.brand + " " + t.name + " bottle";
        img.referrerPolicy = "no-referrer";
        img.onload = () => fig.classList.add("bottle--sharp");
        img.onerror = () => fig.classList.add("bottle--missing");
        img.src = imgSrc(t);
        frame.appendChild(img);
      }
    } else {
      const old = $("#bottle-img"); if (old) old.remove();
      fig.classList.remove("bottle--sharp", "bottle--missing");
    }
    if (!m.blur) {
      canvas.dataset.key = "";
      drawToken++;
      fig.classList.remove("bottle--drawn");
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    } else if (canvas.dataset.key !== key) {
      canvas.dataset.key = key;
      fig.classList.remove("bottle--drawn");
      const token = ++drawToken;
      const src = new Image();
      src.referrerPolicy = "no-referrer";
      src.onload = () => {
        if (token !== drawToken) return;
        const w = m.blur.pixels, h = Math.round(m.blur.pixels * 4 / 3);
        const tiny = document.createElement("canvas"); tiny.width = w; tiny.height = h;
        const tctx = tiny.getContext("2d");
        tctx.fillStyle = "#fff"; tctx.fillRect(0, 0, w, h);
        tctx.drawImage(src, 0, 0, w, h);
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(tiny, 0, 0, canvas.width, canvas.height);
        fig.classList.add("bottle--drawn");
      };
      src.onerror = () => { if (token === drawToken) fig.classList.add("bottle--missing"); };
      src.src = imgSrc(t);
    }
    $("#reveal-name").textContent = game.over ? t.name : "";
    $("#reveal-brand").textContent = game.over ? t.brand + (t.year ? " · " + t.year : "") : "";
    if (justEnded && game.over) { fig.classList.remove("bottle--pop"); void fig.offsetWidth; fig.classList.add("bottle--pop"); }
  }

  // One display: the note pyramid as Fragrantica-style bars, coloured by note family.
  function renderNotes() {
    const t = game.target;
    let barIndex = 0;
    const vis = visibleNotes(), shared = sharedNotes();
    const last = byId(game.guesses[game.guesses.length - 1]);
    const before = new Set();
    game.guesses.slice(0, -1).forEach((id) => { const g = byId(id); if (g) noteSet(g).forEach((n) => before.add(n)); });
    const newlyShared = new Set(last ? [...noteSet(last)].filter((n) => shared.has(n) && !before.has(n)) : []);
    const tier = (name, notes, key) => {
      if (!notes.length) return "";
      const n = notes.length;
      return '<section class="tier"><h3>' + name + '</h3><ul class="bars">' + notes.map((note, i) => {
        const c = canon(note), col = noteColour(note);
        const w = n === 1 ? 100 : 100 - (i * 40) / (n - 1);
        const hidden = !vis.has(c);
        const isShared = !hidden && shared.has(c) && !game.over;
        const label = hidden ? '<span class="blurtext" aria-hidden="true">' + fake(t.id + key + i, 4, 11) + '</span><span class="sr">hidden note</span>'
          : esc(note) + (isShared ? '<span class="sr"> (also in one of your guesses)</span>' : "");
        const cls = "bar" + (hidden ? " bar--hidden" : "") + (isShared ? " bar--shared" + (newlyShared.has(c) ? " bar--new" : "") : "");
        return '<li class="' + cls + '" style="--n:' + (barIndex++) + ";--w:" + w.toFixed(1) + "%;--c:" + col + ";--t:" + ink(col) + '">' + label + "</li>";
      }).join("") + "</ul></section>";
    };
    const flat = !t.top.length && !t.base.length;
    $("#notes").innerHTML = flat ? tier("Notes", t.heart, "h") : tier("Top notes", t.top, "t") + tier("Heart notes", t.heart, "h") + tier("Base notes", t.base, "b");
    const hidden = noteSet(t).size - vis.size;
    const parts = [];
    if (hidden > 0) parts.push(esc(hidden + " of " + noteSet(t).size + " notes hidden"));
    if (shared.size && !game.over && [...vis].some((n) => shared.has(n))) parts.push('<span class="legend-shared"><i aria-hidden="true">✓</i>in one of your guesses</span>');
    $("#notes-count").innerHTML = parts.join(" · ");
    const facts = [];
    if (MODES[game.mode].showGender || game.over) facts.push(t.gender);
    if (MODES[game.mode].accordLabels || game.over || game.hints.includes("accords")) facts.push(t.accords.slice(0, 3).join(", "));
    if (game.over) facts.push(t.country, "rated " + t.rating.toFixed(2) + " by " + t.votes.toLocaleString("en-US"));
    $("#facts").textContent = facts.join(" · ");
    $("#facts").hidden = !facts.length;
  }

  // Desktop: if the note pyramid would run past the bottom of the screen, step down to
  // tighter bar sizes (and finally two bars per row) until it fits.
  // Guess tiles are narrow on phones: shrink a value until its longest word fits, so names
  // like "Guerlain" never spill out or break mid-word. Below 8px it may wrap anywhere instead.
  function fitTiles() {
    document.querySelectorAll(".tile__v").forEach((v) => {
      v.style.fontSize = ""; v.style.overflowWrap = "normal";
      let size = parseFloat(getComputedStyle(v).fontSize);
      while (v.scrollWidth > v.clientWidth + 0.5 && size > 8) { size -= 0.5; v.style.fontSize = size + "px"; }
      v.style.overflowWrap = "";
    });
  }
  function fitNotes() {
    fitTiles();
    const notes = $("#notes"), col = document.querySelector(".col--mid");
    notes.classList.remove("fit-1", "fit-2", "fit-3", "grow-1", "grow-2", "shrink-1", "shrink-2");
    if (phone()) {
      // Phone: the notes area has a fixed height. Grow short pyramids into the spare room,
      // but never so much that they need scrolling.
      if (document.documentElement.classList.contains("kb")) return;
      // Compare the real bottom of the last bar with the visible area, keeping a small margin.
      const over = () => {
        const top = notes.getBoundingClientRect().top;
        const bottom = Math.max(0, ...[...notes.querySelectorAll(".bar")].map((b) => b.getBoundingClientRect().bottom - top));
        return bottom > notes.clientHeight - 4 || notes.scrollHeight > notes.clientHeight;
      };
      const root = document.documentElement;
      root.classList.remove("tight-bottle");
      if (over()) {
        notes.classList.add("shrink-1");
        if (over()) { notes.classList.remove("shrink-1"); notes.classList.add("shrink-2"); }
        if (over()) root.classList.add("tight-bottle"); // last resort: a smaller bottle
        return;
      }
      // Growing must not split a note mid-word ("patchou-li"): check every visible bar's longest word.
      const splits = () => [...notes.querySelectorAll(".bar:not(.bar--hidden)")].some((b) => {
        b.style.overflowWrap = "normal"; b.style.hyphens = "manual"; const wide = b.scrollWidth > b.clientWidth + 0.5; b.style.overflowWrap = b.style.hyphens = ""; return wide;
      });
      for (let level = 1; level <= 2; level++) {
        notes.classList.add("grow-" + level);
        if (over() || splits()) { notes.classList.remove("grow-" + level); break; }
        notes.classList.remove("grow-" + (level - 1));
      }
      return;
    }
    // Desktop, measured in page coordinates so it works the same whether or not the page is scrolled.
    const fits = () => col.getBoundingClientRect().bottom + window.scrollY <= window.innerHeight - 24;
    for (let level = 1; level <= 3 && !fits(); level++) notes.classList.add("fit-" + level);
  }

  function renderHints() {
    const m = MODES[game.mode];
    const left = m.hints - game.hints.length;
    $("#hints").hidden = game.over;
    if (game.over) return;
    $("#hints-left").textContent = left + " left";
    $("#hints-used").innerHTML = game.hints.filter((h) => h !== "note" && h !== "accords").map((id) => {
      const h = HINTS.find((x) => x.id === id);
      return "<li><span>" + h.label + "</span> " + esc(h.value(game.target)) + "</li>";
    }).join("");
    $("#hint-buttons").innerHTML = HINTS.filter((h) => !(h.hide && h.hide(m))).map((h) => {
      const used = !h.repeat && game.hints.includes(h.id);
      const done = h.id === "note" && visibleNotes().size >= noteSet(game.target).size;
      return '<button type="button" class="chip" data-hint="' + h.id + '"' + (used || done || left <= 0 ? " disabled" : "") + ">" + h.label + "</button>";
    }).join("");
  }

  const ARROW = { 1: "↑", "-1": "↓" };
  let viewIdx = -1; // which guess the phone layout shows; -1 means the latest
  function renderGuesses(animate) {
    const m = MODES[game.mode];
    const n = game.guesses.length;
    $("#guess-count").textContent = n + " / " + m.guesses;
    if (animate || viewIdx >= n) viewIdx = -1;
    const cur = viewIdx < 0 ? n - 1 : viewIdx;
    $("#guess-pos").textContent = n ? (cur + 1) + " of " + n : "";
    $("#guess-prev").disabled = cur <= 0;
    $("#guess-next").disabled = cur >= n - 1;
    const rows = game.guesses.slice().reverse().map((id, idx) => {
      const g = byId(id);
      return '<li class="guess' + (animate && idx === 0 ? " guess--new" : "") + (n - 1 - idx === cur ? " is-current" : "") + '">' +
        '<p class="guess__name"><strong>' + esc(g.name) + "</strong> " + esc(g.brand) + "</p>" +
        '<div class="tiles">' + compare(g, game.target).map((c, i) =>
          '<div class="tile tile--' + c.state + '" style="--i:' + i + '"><span class="tile__k">' + c.label + '</span><span class="tile__v">' + esc(c.value).replace(/(&amp;|\/)/g, "$1<wbr>") +
          (c.dir ? ' <b aria-label="' + (c.dir > 0 ? "answer is higher" : "answer is lower") + '">' + ARROW[c.dir] + "</b>" : "") + "</span></div>").join("") +
        "</div></li>";
    }).join("");
    $("#guesses").innerHTML = rows;
    $("#guess-empty").hidden = !!rows;
  }

  function renderEnd() {
    const box = $("#result");
    $("#guess-form").hidden = game.over;
    box.hidden = !game.over;
    if (!game.over) return;
    const t = game.target, m = MODES[game.mode];
    const s = store.get("stats:" + game.mode, { played: 0, won: 0, streak: 0, best: 0 });
    const verdict = game.won ? (game.guesses.length === 1 ? "First try." : "Solved in " + game.guesses.length + ".") : game.gaveUp ? "You gave up." : "Out of guesses.";
    box.innerHTML =
      '<p class="result__verdict">' + verdict + "</p>" +
      '<p class="result__stats">' + m.label + ": " + s.played + " played · " + (s.played ? Math.round((s.won / s.played) * 100) : 0) + "% won · streak " + s.streak + " · best " + s.best + "</p>" +
      (t.perfumers.length ? '<p class="result__stats">Perfumer: ' + esc(t.perfumers.join(", ")) + "</p>" : "") +
      '<div class="result__actions">' +
      '<button type="button" class="btn btn--solid" id="next-btn">' + (game.daily ? "Play unlimited" : "Next bottle") + "</button>" +
      '<button type="button" class="btn" id="share-btn">Copy result</button>' +
      '<a class="btn btn--plain" href="' + esc(fragranticaUrl(t)) + '" target="_blank" rel="noopener noreferrer">View on Fragrantica ↗</a></div>' +
      '<p class="result__copied" id="copied" role="status"></p><textarea class="share-text" id="share-text" readonly hidden></textarea>';
    $("#share-btn").addEventListener("click", share);
    $("#next-btn").addEventListener("click", () => {
      if (game.daily) { prefs.play = "unlimited"; store.set("prefs", prefs); }
      newGame(false); window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  // Link straight to the perfume's own Fragrantica page; fall back to a search if the path looks wrong.
  function fragranticaUrl(t) {
    if (typeof t.url === "string" && /^[A-Za-z0-9%._-]+\/[A-Za-z0-9%._-]+\.html$/.test(t.url)) return "https://www.fragrantica.com/perfume/" + t.url;
    return "https://www.fragrantica.com/search/?query=" + encodeURIComponent(t.brand + " " + t.name);
  }

  function share() {
    const m = MODES[game.mode];
    const emoji = { hit: "🟩", near: "🟨", miss: "⬜" };
    const lines = game.guesses.map((id) => compare(byId(id), game.target).map((c) => emoji[c.state]).join(""));
    const text = "Fragle · " + m.label + (game.gender !== "all" ? " · " + GENDERS[game.gender] : "") + (game.daily ? " · " + game.date : "") +
      " · " + (game.won ? game.guesses.length : "X") + "/" + m.guesses + "\n" + lines.join("\n");
    const out = $("#copied");
    const fallback = () => { const ta = $("#share-text"); ta.hidden = false; ta.value = text; ta.select(); out.textContent = "Copy the text above."; };
    try { navigator.clipboard.writeText(text).then(() => { out.textContent = "Copied."; }, fallback); } catch (e) { fallback(); }
  }

  function render(animate) {
    renderControls();
    renderBottle(animate);
    renderNotes();
    renderHints();
    renderGuesses(animate);
    renderEnd();
    document.querySelector(".board").classList.toggle("is-over", game.over);
    $("#hints-btn").textContent = "Hints · " + Math.max(0, MODES[game.mode].hints - game.hints.length);
    $("#hints-btn").disabled = game.over;
    $("#give-up-sheet").disabled = game.over;
    $("#sheet-blurb").textContent = $("#mode-blurb").textContent;
    fitNotes(); // last, once the guess tiles and result are in place
    $("#round").textContent = game.daily ? "Daily · " + game.date : "Unlimited";
    if (animate && game.over && !phone()) $("#bottle").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- phone layout: sheets and guess pager ----------
  const phone = () => matchMedia("(max-width: 759px)").matches;
  function openSheet(name) {
    const root = document.documentElement;
    root.classList.remove("sheet-settings", "sheet-hints");
    if (name) root.classList.add("sheet-" + name);
    $("#backdrop").hidden = !name;
    $("#settings-btn").setAttribute("aria-expanded", String(name === "settings"));
    $("#hints-btn").setAttribute("aria-expanded", String(name === "hints"));
  }
  // Keep the game exactly as tall as the visible area, so an on-screen keyboard shrinks
  // the layout instead of pushing the page up (iOS ignores interactive-widget).
  function trackViewport() {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const input = $("#guess-input");
    let full = 0; // tallest visible height seen while not typing, i.e. without a keyboard
    const update = () => {
      if (!phone()) { root.style.removeProperty("--app-h"); root.classList.remove("kb"); return; }
      const h = vv ? vv.height : window.innerHeight;
      const typing = document.activeElement === input;
      if (!typing || !full) full = Math.max(typing ? 0 : full, h);
      root.style.setProperty("--app-h", Math.round(h) + "px");
      const wasKb = root.classList.contains("kb");
      root.classList.toggle("kb", typing && h < full - 120);
      if (game && wasKb !== root.classList.contains("kb")) requestAnimationFrame(fitNotes);
      if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    };
    if (vv) { vv.addEventListener("resize", update); vv.addEventListener("scroll", update); }
    window.addEventListener("resize", update);
    input.addEventListener("focus", () => setTimeout(update, 50));
    input.addEventListener("blur", () => setTimeout(update, 50));
    update();
  }

  function setupPhone() {
    $("#settings-btn").addEventListener("click", () => openSheet(document.documentElement.classList.contains("sheet-settings") ? null : "settings"));
    $("#hints-btn").addEventListener("click", () => openSheet("hints"));
    $("#backdrop").addEventListener("click", () => openSheet(null));
    document.querySelectorAll("[data-close-sheet]").forEach((b) => b.addEventListener("click", () => openSheet(null)));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") openSheet(null); });
    const page = (d) => {
      const n = game.guesses.length;
      const cur = viewIdx < 0 ? n - 1 : viewIdx;
      const next = Math.max(0, Math.min(n - 1, cur + d));
      viewIdx = next === n - 1 ? -1 : next;
      renderGuesses(false);
    };
    $("#guess-prev").addEventListener("click", () => page(-1));
    $("#guess-next").addEventListener("click", () => page(1));
    let sx = null;
    $("#guesses").addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; }, { passive: true });
    $("#guesses").addEventListener("touchend", (e) => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx; sx = null;
      if (Math.abs(dx) > 40) page(dx > 0 ? -1 : 1);
    });
  }

  // ---------- autocomplete ----------
  function setupCombobox() {
    const input = $("#guess-input"), list = $("#guess-list");
    let items = [], active = -1;
    const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "");
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    function update() {
      const q = norm(input.value.trim());
      if (!q) { close(); return; }
      const words = q.split(/\s+/);
      items = ALL.filter((f) => words.every((w) => norm(f.name + " " + f.brand).includes(w))).sort((a, b) => a.rank - b.rank).slice(0, 8);
      list.hidden = false; input.setAttribute("aria-expanded", "true");
      if (!items.length) { list.innerHTML = '<li class="opt opt--none">Not in the top 500</li>'; return; }
      active = 0;
      list.innerHTML = items.map((f, i) => {
        const used = game.guesses.includes(f.id);
        return '<li class="opt' + (i === 0 ? " opt--active" : "") + (used ? " opt--used" : "") + '" role="option" id="opt-' + i + '" data-i="' + i + '" aria-selected="' + (i === 0) + '">' +
          "<span>" + esc(f.name) + "</span><span>" + esc(f.brand) + (used ? " · guessed" : "") + "</span></li>";
      }).join("");
      input.setAttribute("aria-activedescendant", "opt-0");
    }
    function move(d) {
      if (!items.length) return;
      active = (active + d + items.length) % items.length;
      list.querySelectorAll(".opt").forEach((el, i) => { el.classList.toggle("opt--active", i === active); el.setAttribute("aria-selected", String(i === active)); });
      input.setAttribute("aria-activedescendant", "opt-" + active);
      const el = $("#opt-" + active); if (el) el.scrollIntoView({ block: "nearest" });
    }
    function choose(i) {
      const f = items[i];
      if (!f || game.guesses.includes(f.id)) return;
      input.value = ""; close(); submitGuess(f.id);
      if (!game.over) input.focus();
    }
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); list.hidden ? update() : move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Escape") close();
    });
    list.addEventListener("mousedown", (e) => { const li = e.target.closest(".opt[data-i]"); if (li) { e.preventDefault(); choose(Number(li.dataset.i)); } });
    $("#guess-form").addEventListener("submit", (e) => { e.preventDefault(); if (active >= 0) choose(active); });
    input.addEventListener("blur", () => setTimeout(close, 120));
  }

  // ---------- wiring ----------
  function init() {
    const bind = (attr, key) => document.querySelectorAll("[data-" + attr + "]").forEach((b) => b.addEventListener("click", () => {
      prefs[key] = b.dataset[attr]; store.set("prefs", prefs); newGame(true);
    }));
    setupSegments();
    setupPhone();
    trackViewport();
    bind("mode", "mode"); bind("play", "play"); bind("gender", "gender");
    $("#hint-buttons").addEventListener("click", (e) => { const b = e.target.closest("[data-hint]"); if (b) useHint(b.dataset.hint); });
    $("#give-up").addEventListener("click", giveUp);
    $("#give-up-sheet").addEventListener("click", () => { openSheet(null); giveUp(); });
    $("#bottle").addEventListener("animationend", () => $("#bottle").classList.remove("bottle--pop"));
    $("#bottle").addEventListener("contextmenu", (e) => { if (!game.over) e.preventDefault(); });
    $("#count").textContent = ALL.length;
    const root = document.documentElement;
    const isDark = () => root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const syncTheme = () => $("#theme-toggle").setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
    $("#theme-toggle").addEventListener("click", () => {
      root.dataset.theme = isDark() ? "light" : "dark";
      try { localStorage.setItem("blindspritz2:theme", root.dataset.theme); } catch (e) { /* storage blocked */ }
      syncTheme();
    });
    syncTheme();
    setTimeout(() => root.classList.remove("intro"), 2200);
    setupCombobox();
    newGame(true);
  }

  window.BlindBuy = { compare, canon, MODES };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
