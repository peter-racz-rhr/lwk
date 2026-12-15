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
Every Reel: a hook line on a black screen, then a blurred bottle and three of its notes, then
"Can you guess it?". The answer is NEVER revealed, not in the hook, not in the caption.

Hooks that worked (study the voice):
- Your ex left you because of this.
- Your dad wore this the year he left for milk.
- This perfume has ended more marriages than lawyers.
- 9 out of 10 people get this wrong. / The 10th one is lying.
- The whole 2007 middle school hallway smelled like this.
- This smells like a rich divorce.
- It smells like someone who never texts back.
- Your aunt's hug at every wedding. / Name it.

Rules:
- Crazy, funny, edgy, a little unhinged. People in the viewer's life, nostalgia, ego bait, absurd lines.
- Never "I", "me", "my", "we". Talk to the viewer ("your ...") or about people.
- Line 1 at most 55 characters. Optional short line 2 (a punchline) at most 30 characters.
- Must fit the perfume (who wears it, era, vibe) without naming it, its brand or its bottle.
- No false facts (no invented sales numbers or vote counts).
- Nothing hateful or sexual.
"""

FORMAT = """Return ONLY a JSON array (no prose, no code fence), one object per Reel:
{
 "slug": "short-lowercase-id",
 "hook": "Line 1 as shown on screen.",
 "hook2": "Optional line 2 or empty string",
 "say": ["Line 1 as spoken.", "Line 2 as spoken, if any"],
 "fid": 1234,
 "notes": ["note", "note", "note"],
 "colors": ["#rrggbb", "#rrggbb", "#rrggbb"],
 "caption": "One short caption line ending with ⬇️ that invites a guess. No answer.",
 "tags": ["#twohashtags", "#fitting"]
}
"say" is what the narrator reads: spell numbers and years as words ("two thousand seven"),
write "P.O.V." instead of "POV", and avoid commas that break the flow.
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
            low = hook.lower() + " " + it.get("hook2", "").lower() + " " + it.get("caption", "").lower()
            if p["name"].lower() in low or p["brand"].lower() in low:
                continue  # would give the answer away
            seen.add(fid)
            ok.append({**it, "fid": fid, "notes": notes, "perfume": p})
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
    return ok
