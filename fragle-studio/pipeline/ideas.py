"""Asks the Claude Code installed on this computer (headless mode, `claude -p`) for new Reel ideas.

It uses the account Claude Code is logged in with: no API key. The answer is checked against the
perfume data, so a perfume or note Claude invents is rejected rather than rendered.
"""
import json, os, re, shutil, subprocess, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PERFUMES = os.path.join(ROOT, "pipeline", "perfumes.json")


def claude_path():
    found = shutil.which("claude")
    if found:
        return found
    home = os.path.expanduser("~")
    for c in [os.path.join(home, ".local", "bin", "claude.exe"), os.path.join(home, ".local", "bin", "claude"),
              os.path.join(os.environ.get("APPDATA", ""), "npm", "claude.cmd"), os.path.join(home, ".claude", "local", "claude.exe"),
              os.path.join(home, ".claude", "local", "claude")]:
        if os.path.isfile(c):
            return c
    return None


def load_perfumes():
    with open(PERFUMES, encoding="utf-8") as f:
        return {p["id"]: p for p in json.load(f)}


STYLE = """You write hooks for Fragle, an Instagram account for a daily perfume guessing game.
Every Reel (about 10 seconds): a hook line, then three of the perfume's notes read out fast while a
blurred bottle sharpens, then the answer is revealed out loud ("Sauvage, by Dior!"). Viewers try to
guess before the reveal. Some Reels also show A-D options or a fake-out ("Obviously it's X... Wrong!").

Hooks that worked (study the voice):
- This smells like your ex's new boyfriend.
- Girls have left weddings for this smell.
- Every guy at the gym wears this.
- Rich girls smell like this.
- Every club in 2016 smelled like this.
- This smells like a rich grandpa's library.
- Finance bros swear by this.
- 2005 smelled like this.

Rules:
- Crazy, funny, edgy, a little unhinged. People in the viewer's life, nostalgia, ego bait, absurd lines.
- Never "I", "me", "my", "we". Talk to the viewer ("your ...") or about people.
- Hook at most 45 characters, one line. Short hooks keep people watching.
- Must fit the perfume (who wears it, era, vibe) without naming it, its brand or its bottle.
- No false facts (no invented sales numbers or vote counts).
- Nothing hateful or sexual.
"""

FORMAT = """Return ONLY a JSON array (no prose, no code fence), one object per Reel:
{
 "slug": "short-lowercase-id",
 "hook": "The hook as shown on screen.",
 "say_hook": "The hook as spoken.",
 "fid": 1234,
 "notes": ["note", "note", "note"],
 "colors": ["#rrggbb", "#rrggbb", "#rrggbb"],
 "name": "Short perfume name as people say it (Sauvage, Bleu de Chanel, Baccarat Rouge 540)",
 "reveal": "Spoken answer with language marks, e.g. {fr:Sauvage}, by {fr:Dior}!",
 "choices": ["Wrong perfume", "Wrong perfume", "Wrong perfume"],
 "fake": "A wrong perfume people often confuse it with",
 "fake_say": "That wrong perfume as spoken, with language marks",
 "caption": "One short caption line ending with an emoji and 👇 that invites a guess. Never the answer.",
 "tags": ["#twohashtags", "#fitting"]
}
"say_hook" is what the narrator reads: spell numbers and years as words ("twenty sixteen"),
write "P.O.V." instead of "POV", and avoid commas that break the flow.
"reveal" is "<name>, by <brand>!" (or just "<name>!" when the brand is in the name, like Bleu de Chanel).
Wrap French words in {fr:...}, Italian in {it:...}, Spanish in {es:...} so they are pronounced natively
("{fr:Le Mâle}, by {fr:Jean Paul Gaultier}!", "Black Opium, by {fr:Yves Saint Laurent}!",
"{it:Eros}, by {it:Versace}!", "{fr:Baccarat Rouge}, five forty!"). Leave English words, numbers and
English brand names (Tom Ford, Creed, Le Labo) unmarked. Never mark a number.
"choices" and "fake" are real, well-known perfumes that are NOT the answer, similar in style, short names.
"fid" must be one id from the perfume list. "notes" must be exactly three notes copied
character for character from that perfume's notes: pick recognisable ones that give a fair clue
(not three near-identical ones). "colors" are Fragrantica-style colours for those notes.
Use a different perfume for every Reel."""


def build_prompt(idea, count, used):
    perfumes = sorted(load_perfumes().values(), key=lambda p: -p["votes"])
    lines = []
    for p in perfumes:
        if p["id"] in used:
            continue
        lines.append(f'{p["id"]}|{p["name"]}|{p["brand"]}|{p.get("gender", "")}|{p.get("year", "")}|'
                     f'top: {", ".join(p["top"])}|heart: {", ".join(p["heart"])}|base: {", ".join(p["base"])}')
        if len(lines) >= 250:
            break
    ask = f"Make {count} new Reel" + ("s" if count > 1 else "") + "."
    if idea.strip():
        ask += f' The user\'s idea or theme: "{idea.strip()}". Follow it.'
    else:
        ask += " Pick a varied mix of themes and perfumes (men's, women's, unisex, classics and new)."
    return f"{STYLE}\n{ask}\n\n{FORMAT}\n\nPerfumes you may use (id|name|brand|gender|year|notes):\n" + "\n".join(lines)


def ask_claude(idea, count, used, timeout=600):
    exe = claude_path()
    if not exe:
        raise RuntimeError("Claude Code was not found. Install it, log in once by running `claude`, then restart the studio.")
    prompt = build_prompt(idea, count, used)
    with tempfile.TemporaryDirectory() as cwd:  # empty folder: nothing for Claude to read or change
        proc = subprocess.run([exe, "-p", "--output-format", "json", "--no-session-persistence",
                               "--disallowedTools", "Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"],
                              input=prompt, capture_output=True, text=True, encoding="utf-8", cwd=cwd, timeout=timeout)
    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout or "").strip()
        if "login" in msg.lower() or "auth" in msg.lower():
            raise RuntimeError("Claude Code isn't logged in. Open a terminal, run `claude`, log in, then try again.")
        raise RuntimeError("Claude Code failed: " + msg[-300:])
    try:
        text = json.loads(proc.stdout).get("result", "")
    except json.JSONDecodeError:
        text = proc.stdout
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        raise RuntimeError("Claude's answer had no ideas in it. Try again.")
    return json.loads(m.group(0))


def validate(ideas, used):
    """Keeps only ideas with a real, unused perfume and three of its real notes."""
    perfumes = load_perfumes()
    ok, seen = [], set(used)
    for it in ideas:
        try:
            fid = int(it["fid"])
            p = perfumes[fid]
            all_notes = {n.lower(): n for n in p["top"] + p["heart"] + p["base"]}
            notes = [all_notes[n.strip().lower()] for n in it["notes"]]
            hook = it["hook"].strip()
            if fid in seen or len(notes) != 3 or len(set(notes)) != 3 or not hook:
                continue
            low = hook.lower() + " " + it.get("caption", "").lower()
            if p["name"].lower() in low or p["brand"].lower() in low:
                continue  # would give the answer away
            name = (it.get("name") or p["name"]).strip()
            reveal = (it.get("reveal") or "").strip()
            if not reveal or not re.fullmatch(r"[^{}]*(\{[a-z]{2}:[^{}]+\}[^{}]*)*", reveal):
                reveal = f"{name}, by {p['brand']}!"  # no or broken language marks: say it plainly
            wrong = lambda x: isinstance(x, str) and x.strip() and x.strip().lower() not in (name.lower(), p["name"].lower())
            choices = [c.strip() for c in it.get("choices") or [] if wrong(c)][:3]
            fake = (it.get("fake") or "").strip() if wrong(it.get("fake")) else ""
            seen.add(fid)
            ok.append({**it, "fid": fid, "notes": notes, "perfume": p, "name": name, "reveal": reveal, "choices": choices, "fake": fake,
                       "fake_say": (it.get("fake_say") or fake).strip() if fake else ""})
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
    return ok
