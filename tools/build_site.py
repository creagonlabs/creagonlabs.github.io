#!/usr/bin/env python3
"""Build the Playloop catalogue pages from data/games.json and the quality proof.

Owns the parts of the site that depend on the quality gate:
  * data/home.json            what the home page and the catalogue may show
  * index.html               the curated rows, the honest counts and the link counts
  * all.html                 the full A-Z catalogue, notes for games that fail the gate

Games with no proof are held out of the home rows. A failed game is never in a
home row. Everything here is derived from data, so a new game cannot reach the
home page until tools/quality_check.js has proved it.

Usage: python3 tools/build_site.py
"""
from __future__ import annotations

import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
HOME_JSON = ROOT / "data/home.json"
INDEX = ROOT / "index.html"
ALL = ROOT / "all.html"

GENRE = {
    "platformer": "Platformer", "puzzle": "Puzzle", "shooter": "Shooter",
    "roguelike": "Roguelike", "strategy": "Strategy", "rpg": "Adventure & RPG",
    "racing": "Racing", "arcade": "Arcade", "sports": "Sports",
    "sandbox": "Sandbox", "horror": "Horror & survival", "sim": "Simulation",
    "other": "Everything else",
}
PLATFORM = {
    "html5": "HTML5 and JavaScript", "godot": "Godot, with a web export",
    "unity": "Unity, with a WebGL build", "pygame": "pygame (Python)",
    "love2d": "LÖVE, with a web build", "wasm": "WebAssembly", "other": "other languages",
}


def esc(value) -> str:
    return html.escape(str(value or ""), quote=True)


def initials(name: str) -> str:
    words = re.findall(r"[A-Za-z0-9]+", name or "")
    return "".join(w[0] for w in words[:2]).upper() or "?"


def one_line(game: dict) -> str:
    text = " ".join(str(game.get("repo_description") or "").split())
    if len(text) >= 24:
        return text[:150] + ("…" if len(text) > 150 else "")
    author = game.get("author") or str(game.get("repo", "/")).split("/")[0]
    genre = GENRE.get(game.get("genre"), "Game").lower()
    platform = PLATFORM.get(game.get("platform"), "an open stack")
    if game.get("genre") == "other":
        return f"{game['name']} is a game from {author}, built in {platform}."
    return f"{game['name']} is a {genre} from {author}, built in {platform}."


def cover(game: dict) -> str:
    dots = "".join(
        f'<circle cx="{58 + (i % 8) * 76}" cy="{46 + (i // 8) * 76}" r="2"/>'
        for i in range(40)
    )
    return (
        '<svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">'
        '<rect width="640" height="360" fill="var(--surface-2)"/>'
        f'<g class="cover-dots">{dots}</g>'
        '<text class="cover-mark" x="34" y="300" font-family="Inter, sans-serif" font-weight="600" '
        f'font-size="196" letter-spacing="-12">{esc(initials(game["name"]))}</text></svg>'
    )


def card(game: dict, checked: bool = True) -> str:
    minutes = game.get("minutes") or 10
    players = game.get("players") or 1
    author = game.get("author") or str(game.get("repo", "/")).split("/")[0]
    proof_badge = (
        '<span class="badge ok here"><span class="dot"></span>Checked</span>'
        if checked
        else '<span class="badge warn here"><span class="dot"></span>May not load</span>'
    )
    return (
        f'<article class="card" data-game-id="{esc(game["id"])}">'
        '<div class="shot" aria-hidden="true">' + cover(game) +
        f'<span class="badge">{esc(game.get("licence"))}</span>{proof_badge}'
        '<button class="star" type="button" aria-pressed="false" aria-label="Save this game" '
        f'data-save="{esc(game["id"])}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
        '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button>'
        '</div>'
        f'<div class="body"><h3><a href="games/{esc(game["id"])}.html">{esc(game["name"])}</a></h3>'
        f'<p class="one-line">{esc(one_line(game))}</p>'
        f'<div class="by"><span>{esc(author)}</span><span aria-hidden="true">·</span><span>{minutes} min</span>'
        f'<span aria-hidden="true">·</span><span>{"2 players" if players == 2 else "1 player"}</span></div>'
        "</div></article>"
    )


def load() -> tuple[list[dict], dict]:
    games = json.loads(GAMES.read_text(encoding="utf-8"))
    proof = {}
    if PROOF.exists():
        proof = json.loads(PROOF.read_text(encoding="utf-8")).get("games", {})
    return games, proof


def state_of(game: dict, proof: dict) -> str:
    if not (game.get("playable") and game.get("play", {}).get("embed")):
        return "offsite"
    entry = proof.get(game["id"])
    if not entry:
        return "unchecked"
    return "pass" if entry.get("pass") else "fail"


def rank(game: dict, proof: dict) -> tuple:
    entry = proof.get(game["id"], {})
    return (-float(entry.get("score") or 0), -(game.get("stars") or 0), game["name"].lower())


def build_rows(passed: list[dict], proof: dict) -> dict:
    ordered = sorted(passed, key=lambda g: rank(g, proof))
    front = ordered[:24]
    used = {g["id"] for g in front}

    trending = [g for g in sorted(passed, key=lambda g: (-(g.get("stars") or 0), g["name"].lower())) if g["id"] not in used][:12]
    used |= {g["id"] for g in trending}

    new = [
        g for g in sorted(passed, key=lambda g: (g.get("updated") or "", -(g.get("stars") or 0)), reverse=True)
        if g["id"] not in used
    ][:12]
    used |= {g["id"] for g in new}

    quick = [
        g for g in sorted(passed, key=lambda g: (g.get("minutes") or 99, -(g.get("stars") or 0)))
        if (g.get("minutes") or 99) <= 5 and g["id"] not in used
    ][:12]
    if len(quick) < 8:
        quick += [g for g in ordered if g["id"] not in used and g not in quick][: 12 - len(quick)]

    return {"front": front, "trending": trending, "new": new, "quick": quick}


def rows_html(rows: dict, proof: dict) -> str:
    sections = []
    spec = [
        ("front-row", "Checked at 1280×720", "Front row",
         "The best of the games that passed the frame check. Every one rendered a real game, not an empty box."),
        ("trending-row", "Most stars", "Trending",
         "The proven games with the most GitHub stars."),
        ("new-row", "Recently updated", "New",
         "Proven games with the newest commits on their repositories."),
        ("quick-row", "Five minutes or less", "Quick plays",
         "Proven games that ask for five minutes or less."),
    ]
    for key, label, title, note in spec:
        items = rows.get(key.replace("-row", ""), [])
        if not items:
            continue
        cards = "".join(card(g, True) for g in items)
        sections.append(
            f'<section class="section home-row" id="{key}">\n'
            '  <div class="wrap">\n'
            '    <div class="section-head">\n'
            f'      <div><span class="label">{label}</span><h2>{title}</h2></div>\n'
            f'      <p class="row-count">{len(items)} games</p>\n'
            '    </div>\n'
            f'    <p class="row-note">{note}</p>\n'
            f'    <div class="grid">{cards}</div>\n'
            '  </div>\n'
            '</section>\n'
        )
    if not sections:
        sections.append(
            '<section class="section" id="front-row"><div class="wrap">'
            '<div class="empty"><b>No game has passed the quality check yet.</b>'
            '<span>The full catalogue still lists every game with its source link.</span>'
            '<a class="btn btn-secondary btn-sm" href="all.html">Open the full catalogue</a></div>'
            '</div></section>\n'
        )
    return "".join(sections)


def update_index(rows: dict, proof: dict, games: list[dict], totals: dict) -> None:
    text = INDEX.read_text(encoding="utf-8")
    start = text.index("<!-- home-rows:start -->") + len("<!-- home-rows:start -->")
    end = text.index("<!-- home-rows:end -->")
    text = text[:start] + "\n" + rows_html(rows, proof) + text[end:]

    passed = totals["passed"]
    offsite = totals["offsite"]
    line = (
        f'<p class="home-line"><b>{passed} proven games</b> play in the page. '
        f'{offsite} more open on the author\'s own site. '
        f'<a href="all.html">All {totals["catalogue"]} in the catalogue</a>.</p>'
    )
    text = re.sub(r'<p class="home-line">.*?</p>', line, text, count=1, flags=re.S)
    text = re.sub(
        r"(<h2 id=\"proven-title\">).*?(</h2>)",
        rf"\g<1>{passed} proven games, ready to play\g<2>",
        text, count=1, flags=re.S,
    )
    text = re.sub(
        r'(<a class="btn btn-ghost btn-sm" href="all.html">)All [0-9,]+ games',
        rf'\g<1>All {totals["catalogue"]:,} games',
        text, count=1,
    )
    text = re.sub(r'(<p class="filter-count" id="result-count" aria-live="polite">).*?(</p>)',
                  rf'\g<1>{passed} games\g<2>', text, count=1, flags=re.S)
    text = text.replace('placeholder="Search 1362 games"', f'placeholder="Search {passed} proven games"')
    text = text.replace('<meta name="description" content="Play 474 open-source games inside the page.',
                        f'<meta name="description" content="Play {passed} open-source games that passed a real frame check inside the page.')
    INDEX.write_text(text, encoding="utf-8")


def grouped(games: list[dict]) -> list[tuple[str, list[dict]]]:
    def key(name: str) -> str:
        first = (name or "?")[0]
        if first.isdigit():
            return "0" + name.lower()
        if first == "@":
            return "1" + name.lower()
        if first.isascii() and first.isalpha():
            return "2" + name.lower()
        return "3" + name.lower()

    groups: dict[str, list[dict]] = {}
    for game in sorted(games, key=lambda g: key(g["name"])):
        first = (game["name"] or "?")[0]
        letter = first if first.isdigit() else ("@" if first == "@" else (first.upper() if first.isascii() else first))
        groups.setdefault(letter, []).append(game)
    return sorted(groups.items(), key=lambda pair: key(pair[1][0]["name"]))


def catalogue_items(games: list[dict], proof: dict) -> str:
    out = []
    for letter, items in grouped(games):
        lis = []
        for game in items:
            state = state_of(game, proof)
            if state == "offsite":
                tail_state = '<span class="off">plays off site</span>'
                warn = ""
            elif state == "pass":
                tail_state = '<span class="here-note">proven to play here</span>'
                warn = ""
            else:
                note = "may not load in the box" if state == "fail" else "not checked yet"
                tail_state = f'<span class="warn-note">{note}</span>'
                src = game.get("play", {}).get("url") or game.get("url")
                warn = (f'<a class="cat-source" href="{esc(src)}" target="_blank" rel="noopener">'
                        'Play at source</a>') if src else ""
            author = game.get("author") or str(game.get("repo", "/")).split("/")[0]
            lis.append(
                f'<li class="cat-item" data-genre="{esc(game.get("genre"))}" data-where="{state}" '
                f'data-quality="{state}" data-search="{esc((game["name"] + " " + author).lower())}">'
                f'<a class="cat-name" href="games/{esc(game["id"])}.html">{esc(game["name"])}</a>'
                f'<span class="tail">{esc(GENRE.get(game.get("genre"), "Game"))} · {esc(game.get("licence"))} · '
                f'{tail_state}</span>{warn}</li>'
            )
        out.append(f'<div class="letter-group" id="letter-{esc(letter)}"><h2>{esc(letter)}</h2>'
                   f'<ul class="all-list">{"".join(lis)}</ul></div>')
    return "".join(out)


def filters_markup() -> str:
    text = INDEX.read_text(encoding="utf-8")
    begin = text.index('<div class="filters" role="group" aria-label="Filter games">')
    end = text.index("<!-- home-rows:start -->")
    block = text[begin:end].strip()
    return block.replace('action="index.html"', 'action="all.html"')


def build_catalogue(games: list[dict], proof: dict, totals: dict) -> None:
    text = ALL.read_text(encoding="utf-8")
    start = text.index("<main id=\"main\">") + len("<main id=\"main\">")
    end = text.index("</main>", start)

    unchecked_phrase = (
        f"{totals['failed']} failed the frame check and {totals['unchecked']} are not checked yet."
        if totals['unchecked'] else f"{totals['failed']} failed the frame check."
    )
    letters = "".join(
        f'<a href="#letter-{esc(letter)}">{esc(letter)}</a>' for letter, _ in grouped(games)
    )
    main = f"""
<section class="hero">
  <div class="wrap">
    <span class="label">The full list</span>
    <h1 class="display" style="margin-top:18px">All {totals['catalogue']:,} games, A to Z.</h1>
    <p class="lead">{totals['passed']} in-place games are proven to play in the box. {unchecked_phrase} They stay in the list, marked, with a link to the author's own site. {totals['offsite']} games open off site by design.</p>
    <div class="hero-meta"><div><span class="label">The rule</span><p>A game needs a public repository, a clear licence and a passing frame check to sit on the home page.</p></div><div class="stat"><span class="label">Games</span><b>{totals['catalogue']}</b></div><div class="stat"><span class="label">Proven here</span><b>{totals['passed']}</b></div><div class="stat"><span class="label">May not load</span><b>{totals['not_proven']}</b></div><div class="stat"><span class="label">Off site</span><b>{totals['offsite']}</b></div></div>
  </div>
</section>
{filters_markup()}
<section class="section" id="games" aria-label="Filtered games">
  <div class="wrap">
    <div class="section-head">
      <div><span class="label">Filter the catalogue</span><h2>{totals['catalogue']} games</h2></div>
      <p class="row-note">Cards with a “May not load” badge open at the author's site.</p>
    </div>
    <div class="grid" id="grid" data-grid="catalogue"></div>
    <div class="load-row" id="load-more-wrap" hidden>
      <button class="btn btn-secondary" type="button" id="load-more">Load more</button>
    </div>
    <noscript><div class="empty"><b>The filter grid needs JavaScript.</b><span>The A–Z list below lists every game.</span></div></noscript>
  </div>
</section>
<section class="section" style="border-bottom:0">
  <div class="wrap">
    <div class="section-head"><div><span class="label">Every entry</span><h2>A–Z</h2></div>
      <p class="row-note">{totals['passed']} proven · {totals['not_proven']} may not load · {totals['offsite']} off site</p></div>
    <nav class="alpha" aria-label="Jump to letter">{letters}</nav>
    {catalogue_items(games, proof)}
  </div>
</section>
"""
    text = text[:start] + main + text[end:]
    text = re.sub(
        r'<div class="stat"><span class="label">All play here</span><b>[^<]*</b></div>',
        f'<div class="stat"><span class="label">Proven here</span><b>{totals["passed"]}</b></div>',
        text,
    )
    text = re.sub(r"(<p class=\"filter-count\" id=\"result-count\" aria-live=\"polite\">).*?(</p>)",
                  rf"\g<1>{totals['catalogue']} games\g<2>", text, count=1, flags=re.S)
    text = re.sub(r'placeholder="Search \d+[^"]*games?"', f'placeholder="Search {totals["catalogue"]} games"', text)
    text = re.sub(r'<meta name="description" content="[^"]*">',
                  f'<meta name="description" content="Every open-source game in the Playloop directory, A to Z. '
                  f'{totals["passed"]} are proven to play in the box; games that fail the check link to their author\'s site.">',
                  text, count=1)
    ALL.write_text(text, encoding="utf-8")


def build_collection(path: Path, label: str, title: str, lead: str, listed: list[dict], proof: dict,
                     stat_label: str, stat_value: str) -> None:
    """Rewrite the main block of best.html or new.html from proven games only."""
    text = path.read_text(encoding="utf-8")
    start = text.index('<main id="main">') + len('<main id="main">')
    end = text.index('</main>', start)
    cards = "".join(card(g, True) for g in listed)
    main = f'''
<section class="hero">
  <div class="wrap">
    <span class="label">{esc(label)}</span>
    <h1 class="display" style="margin-top:18px">{esc(title)}</h1>
    <p class="lead">{esc(lead)}</p>
    <div class="hero-meta"><div><span class="label">The rule</span><p>Only games that passed the 1280×720 frame check appear here. No link-outs for unproven builds.</p></div><div class="stat"><span class="label">Games</span><b>{len(listed)}</b></div><div class="stat"><span class="label">{esc(stat_label)}</span><b>{esc(stat_value)}</b></div></div>
  </div>
</section>
<section class="wrap" style="padding-top:32px;padding-bottom:40px">
  <div class="grid">{cards}</div>
</section>
'''
    text = text[:start] + main + text[end:]
    text = re.sub(r'<meta name="description" content="[^"]*">',
                  f'<meta name="description" content="{lead}">', text, count=1)
    path.write_text(text, encoding="utf-8")


def update_static_facts(games: list[dict], totals: dict) -> None:
    index = INDEX.read_text(encoding="utf-8")
    index = re.sub(r"Play \d+ open-source games inside the page\.",
                   f"Play {totals['passed']} open-source games that passed a frame check inside the page.", index)
    index = re.sub(r"Play \d+ open-source games inside the page\.",
                   f"Play {totals['passed']} open-source games that passed a frame check inside the page.", index)
    INDEX.write_text(index, encoding="utf-8")

    about = ROOT / "about.html"
    if not about.exists():
        return
    text = about.read_text(encoding="utf-8")
    text = text.replace(
        "<div><span class=\"label\">The rule</span><p>Every game here plays inside this page. No link-outs, no store pages.</p></div>"
        "<div class=\"stat\"><span class=\"label\">Games</span><b>1362</b></div>"
        "<div class=\"stat\"><span class=\"label\">Play here</span><b>1362</b></div>"
        "<div class=\"stat\"><span class=\"label\">Plays off site</span><b>0</b></div>",
        "<div><span class=\"label\">The rule</span><p>Every game has a public repository, a clear licence and a named author. A game plays in the box only when the frame check proves it.</p></div>"
        f"<div class=\"stat\"><span class=\"label\">Games</span><b>{totals['catalogue']}</b></div>"
        f"<div class=\"stat\"><span class=\"label\">Proven here</span><b>{totals['passed']}</b></div>"
        f"<div class=\"stat\"><span class=\"label\">May not load</span><b>{totals['not_proven']}</b></div>"
        f"<div class=\"stat\"><span class=\"label\">Plays off site</span><b>{totals['offsite']}</b></div>",
    )
    # the old rule line can also appear in a longer paragraph
    text = re.sub(r"Every game here plays inside this page\. No link-outs, no store pages\.",
                  "Every game has a public repository and a clear licence. A game plays in the box only when the frame check proves it.", text)
    text = re.sub(r"<b>\d+ of \d+ games are proven to play in the box\.</b>|<b>\d+ games, all playable here\.</b>",
                  f"<b>{totals['passed']} of {totals['catalogue']} games are proven to play in the box.</b>", text)
    for label, value in (("Proven here", totals["passed"]), ("May not load", totals["not_proven"]),
                         ("Plays off site", totals["offsite"]), ("Games", totals["catalogue"])):
        text = re.sub(rf'(<span class="label">{label}</span><b>)\d+(</b>)', rf'\g<1>{value}\g<2>', text)
    about.write_text(text, encoding="utf-8")


def main() -> None:
    games, proof = load()
    in_place = [g for g in games if g.get("playable") and g.get("play", {}).get("embed") and g.get("play", {}).get("url")]
    offsite = len(games) - len(in_place)
    passed = [g for g in in_place if proof.get(g["id"], {}).get("pass")]
    not_proven = len(in_place) - len(passed)
    totals = {
        "catalogue": len(games),
        "inPlace": len(in_place),
        "passed": len(passed),
        "failed": sum(1 for g in in_place if proof.get(g["id"]) and not proof[g["id"]].get("pass")),
        "unchecked": sum(1 for g in in_place if g["id"] not in proof),
        "not_proven": not_proven,
        "offsite": offsite,
    }
    rows = build_rows(passed, proof)

    HOME_JSON.write_text(json.dumps({
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "viewport": "1280x720",
        "coverageMin": 0.25,
        "totals": totals,
        "rows": {key: [g["id"] for g in items] for key, items in rows.items()},
        "grid": [g["id"] for g in sorted(passed, key=lambda g: rank(g, proof))],
        "failed": [g["id"] for g in in_place if proof.get(g["id"]) and not proof[g["id"]].get("pass")],
    }, indent=2) + "\n", encoding="utf-8")

    update_index(rows, proof, games, totals)
    build_catalogue(games, proof, totals)
    update_static_facts(games, totals)
    by_stars = sorted(passed, key=lambda g: (-(g.get("stars") or 0), g["name"].lower()))[:60]
    build_collection(ROOT / "best.html", f"Top {len(by_stars)}", "The best of the open.",
                     "Ranked by GitHub stars and recent updates. Only games that passed the frame check are listed.",
                     by_stars, proof, "Ranked by", "Stars + updates")
    recent = sorted((g for g in passed if (g.get("updated") or "") >= "2026-11-11"),
                    key=lambda g: g.get("updated") or "", reverse=True)
    build_collection(ROOT / "new.html", "New this month", "Fresh out of the repo.",
                     "Games with a commit since 11 Nov 2026. Only games that passed the frame check are listed.",
                     recent, proof, "Since", "11 Nov 2026")
    print(
        f"home: {totals['passed']} proven in place, {totals['failed']} failed, "
        f"{totals['unchecked']} unchecked, {totals['offsite']} off site; "
        f"rows {len(rows['front'])}/{len(rows['trending'])}/{len(rows['new'])}/{len(rows['quick'])}"
    )


if __name__ == "__main__":
    main()
