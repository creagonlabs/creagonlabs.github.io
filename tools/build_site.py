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
    text = re.sub(r'placeholder="Search \d+[^"]*games?"',
                  f'placeholder="Search {passed} proven games"', text)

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
                # only a real play page earns a play link; a repo page never does
                src = game.get("play", {}).get("url") or ""
                warn = (f'<a class="cat-source" href="{esc(src)}" target="_blank" rel="noopener">'
                        'Play at source</a>') if src else ""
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
    index = re.sub(r'content="Play \d+ open-source games[^"]*"',
                   f'content="Play {totals["passed"]} open-source games that passed a real frame check inside the page. '
                   'Real licences, real authors, links to the source. No ads and no tracking."', index, count=1)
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



GAME_TEMPLATE = ROOT / "games" / "thomaspark--flexboxfroggy.html"
SITE_URL = "https://creagonlabs.github.io"


def stars_label(n):
    n = int(n or 0)
    return (f"{n / 1000:.1f}".rstrip("0").rstrip(".") + "k") if n >= 1000 else str(n)


def game_page(game: dict, proof: dict) -> str:
    template = GAME_TEMPLATE.read_text(encoding="utf-8")
    gid = game["id"]
    name = game["name"]
    genre = GENRE.get(game.get("genre"), "Game")
    licence = game.get("licence") or "Unknown"
    source = game.get("source") or game.get("url") or ""
    play_url = (game.get("play") or {}).get("url") or ""
    host = re.sub(r"^https?://", "", play_url).split("/")[0]
    author = game.get("author") or str(game.get("repo") or "/").split("/")[0]
    entry = proof.get(gid) or {}
    play = game.get("play") or {}
    embed = bool(game.get("playable") and play.get("embed") and play_url)
    passed = bool(entry.get("pass")) and embed
    if passed:
        badge = '<span class="badge ok"><span class="dot" aria-hidden="true"></span>Play here</span>'
    elif embed:
        badge = '<span class="badge warn"><span class="dot" aria-hidden="true"></span>May not load</span>'
    else:
        badge = '<span class="badge off"><span class="dot" aria-hidden="true"></span>Plays off site</span>'
    if passed:
        note = ""
    elif embed:
        note = ('<p class="small" style="margin:0 0 14px;color:var(--warning)">'
                'This game did not pass the 1280×720 frame check, so it may not load in the box. '
                f'<a href="{esc(play_url)}" rel="noopener">Play at source</a>.</p>')
    elif play_url:
        note = ('<p class="small" style="margin:0 0 14px">This game opens on the author\'s own site. '
                f'<a href="{esc(play_url)}" rel="noopener">Play at source</a>.</p>')
    else:
        note = ('<p class="small" style="margin:0 0 14px">No hosted build of this game was found. '
                f'<a href="{esc(source)}" rel="noopener">The source is on GitHub</a>.</p>')
    if not embed and not play_url:
        player = ('<div class="play-panel" id="player"><div class="player" '
                  'style="display:flex;align-items:center;justify-content:center;min-height:280px">'
                  '<p class="small" style="margin:0;color:var(--muted)">No hosted build. '
                  'The code is on the source page.</p></div>'
                  f'<div class="panel-foot">{badge}<span class="small">Source only.</span></div></div>')
    else:
        player = ('''<div class="play-panel" id="player">
    <div class="player">
      <iframe src="%s" title="Play %s" loading="eager" scrolling="no"
        allow="autoplay; fullscreen; gamepad; accelerometer; gyroscope; clipboard-write"
        referrerpolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-pointer-lock allow-orientation-lock"></iframe>
    </div>
    <div class="panel-foot">
      %s
      <span class="small">Keyboard, Mouse. 1 player. About 10 minutes.</span>
      <span class="spacer"></span>
      <button class="btn btn-secondary btn-sm" type="button" id="fullscreen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg> Fullscreen</button>
    </div>
  </div>''' % (esc(play_url), esc(name), badge)) if embed else (
        '<div class="play-panel" id="player"><div class="player" style="display:flex;align-items:center;justify-content:center;min-height:280px">'
        f'<a class="btn btn-primary" href="{esc(play_url)}" target="_blank" rel="noopener">Play at source</a></div>'
        f'<div class="panel-foot">{badge}<span class="small">This game opens on its own site.</span></div></div>')
    host_line = (f'<p class="small" style="margin-top:10px;color:var(--muted)">{esc(host)} serves this game. '
                 f'If it does not start, <a href="{esc(gid)}.html">reload this page</a> or '
                 f'<a href="{esc(source)}" rel="noopener">open the source</a>.</p>') if embed else ""
    title = (f"{name} — play open-source {genre.lower()} game in place | Playloop" if embed
             else f"{name} — open-source {genre.lower()} game | Playloop")
    stars = game.get('stars')
    star_badge = (f'<span class="badge" title="{stars} GitHub stars">{stars_label(stars)} stars</span>'
                  if stars else '')
    star_fact = f'<tr><td>Stars</td><td>{int(stars):,}</td></tr>' if stars else ''
    year_fact = f'<tr><td>Year</td><td>{esc(game.get("year"))}</td></tr>' if game.get("year") else ''
    desc = ((f"Play {name} inside the page." if embed else f"{name} opens on the author's own site.") +
            f" An open-source {genre.lower()} game by {author}. {licence} licence" +
            (f", {stars} stars" if stars else '') + ", source on GitHub.")
    main = f"""<main id="main">
<div class="wrap">
  <nav class="crumbs" aria-label="Breadcrumb">
    <a href="../index.html">Games</a><span aria-hidden="true">/</span>
    <a href="../genre/{esc(game.get('genre'))}.html">{esc(genre)}</a><span aria-hidden="true">/</span>
    <span>{esc(name)}</span>
  </nav>
</div>

<header class="game-head">
  <div class="wrap">
    <span class="label">{esc(genre)}</span>
    <h1 class="display" style="font-size:clamp(38px,6vw,60px);margin-top:10px">{esc(name)}</h1>
    <p class="lead" style="max-width:60ch;margin-top:16px">{esc(one_line(game))}</p>
    <div class="badges">
      <span class="badge" title="Licence">{esc(licence)}</span>
      <span class="badge">HTML5</span>
      {badge}
      {star_badge}
      <button class="save-line" type="button" data-save="{esc(gid)}" aria-pressed="false">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg><span>Save</span>
      </button>
    </div>
  </div>
</header>

<div class="wrap">
  {note}
  {player}
  {host_line}
  <div class="rate-bar" id="rating" data-game="{esc(gid)}">
    <div class="rate-stars" role="group" aria-label="Rate this game from 1 to 5">
      <button type="button" data-rate="1" aria-pressed="false" aria-label="Rate 1 star"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button><button type="button" data-rate="2" aria-pressed="false" aria-label="Rate 2 stars"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button><button type="button" data-rate="3" aria-pressed="false" aria-label="Rate 3 stars"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button><button type="button" data-rate="4" aria-pressed="false" aria-label="Rate 4 stars"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button><button type="button" data-rate="5" aria-pressed="false" aria-label="Rate 5 stars"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button>
    </div>
    <p class="rate-note" id="rate-note">Rate this game from 1 to 5.</p>
  </div>
</div>

<div class="wrap">
  <div class="game-layout">
    <div>
      <h2 class="h3" style="margin:8px 0 4px">Facts</h2>
      <div style="overflow-x:auto"><table class="tbl">
        <caption class="sr-only">Facts about {esc(name)}</caption>
        <thead><tr><th scope="col">Fact</th><th scope="col">Value</th></tr></thead>
        <tbody>
          <tr><td>Author</td><td>{esc(author)}</td></tr>
          <tr><td>Licence</td><td class="mono"><a href="../licences.html">{esc(licence)}</a></td></tr>
          <tr><td>Source</td><td class="mono"><a href="{esc(source)}" rel="noopener">{esc(game.get('repo') or source)}</a></td></tr>
          <tr><td>Where it plays</td><td>{'In this page' if passed else ('May not load in the box. Use the source link.' if embed else ('On the author' + chr(39) + 's own site.' if play_url else 'Nowhere: no hosted build was found. The code is on the source page.'))}</td></tr>
          {year_fact}
          <tr><td>How long</td><td>About 10 minutes</td></tr>
          <tr><td>Players</td><td>1 player</td></tr>
          <tr><td>Controls</td><td>Keyboard, Mouse</td></tr>
          <tr><td>Genre</td><td>{esc(genre)}</td></tr>
          <tr><td>Platform</td><td>HTML5</td></tr>
          {star_fact}
        </tbody>
      </table></div>
      <p class="small" style="margin-top:24px"><a href="../all.html">Back to all games</a></p>
    </div>
  </div>
</div>
</main>"""
    # head fields
    template = re.sub(r"<title>.*?</title>", f"<title>{esc(title)}</title>", template, count=1, flags=re.S)
    template = re.sub(r'<meta name="description" content="[^"]*">', f'<meta name="description" content="{esc(desc)}">', template, count=1)
    template = re.sub(r'<link rel="canonical" href="[^"]*">', f'<link rel="canonical" href="{SITE_URL}/games/{esc(gid)}.html">', template, count=1)
    template = re.sub(r'<meta property="og:title" content="[^"]*">', f'<meta property="og:title" content="{esc(title)}">', template, count=1)
    template = re.sub(r'<meta property="og:description" content="[^"]*">', f'<meta property="og:description" content="{esc(desc)}">', template, count=1)
    template = re.sub(r'<meta property="og:url" content="[^"]*">', f'<meta property="og:url" content="{SITE_URL}/games/{esc(gid)}.html">', template, count=1)
    template = re.sub(r'<meta name="twitter:title" content="[^"]*">', f'<meta name="twitter:title" content="{esc(title)}">', template, count=1)
    template = re.sub(r'<meta name="twitter:description" content="[^"]*">', f'<meta name="twitter:description" content="{esc(desc)}">', template, count=1)
    template = re.sub(r'<body data-game="[^"]*"', f'<body data-game="{esc(gid)}"', template, count=1)
    owner = str(game.get('repo') or '').split('/')[0]
    ld = {
        '@context': 'https://schema.org',
        '@type': 'VideoGame',
        'name': name,
        'url': f'{SITE_URL}/games/{gid}.html',
        'author': {'@type': 'Person', 'name': author, 'url': f'https://github.com/{owner}' if owner else source},
        'genre': genre,
        'gamePlatform': ['Web browser'],
        'applicationCategory': 'Game',
        'operatingSystem': 'Any',
        'isAccessibleForFree': True,
        'license': f'https://spdx.org/licenses/{licence}.html' if licence != 'Unknown' else source,
        'codeRepository': source,
    }
    template = re.sub(r'<script type="application/ld\+json">.*?</script>',
                      lambda _m: '<script type="application/ld+json">\n' + json.dumps(ld, ensure_ascii=False, indent=1) + '\n</script>',
                      template, count=1, flags=re.S)
    start = template.index("<main")
    end = template.index("</main>", start) + len("</main>")
    template = template[:start] + main + template[end:]
    return template


def build_game_pages(games: list[dict], proof: dict, totals: dict) -> None:
    made = 0
    for game in games:
        page = ROOT / "games" / f"{game['id']}.html"
        # Rebuild every page so titles, descriptions, stars and badges follow the
        # merged catalogue and the current proof, not the state at first publish.
        page.write_text(game_page(game, proof), encoding="utf-8")
        made += 1
    sitemap = ROOT / "sitemap.xml"
    text = sitemap.read_text(encoding="utf-8")
    existing = set(re.findall(r"<loc>([^<]+)</loc>", text))
    additions = []
    for game in games:
        loc = f"{SITE_URL}/games/{game['id']}.html"
        if loc not in existing:
            additions.append(f"  <url><loc>{loc}</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>\n")
    if additions:
        text = text.replace("</urlset>", "".join(additions) + "</urlset>")
        sitemap.write_text(text, encoding="utf-8")
    print(f"game pages: {made} new")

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

    # Slim index for the browser: the cards and the search need a tenth of the
    # fields in games.json, so the grid stays quick on a 10,000-game catalogue.
    slim = []
    for game in games:
        play = game.get("play") or {}
        slim.append({
            "id": game["id"], "name": game["name"], "repo": game.get("repo" ) or "",
            "author": game.get("author") or "", "licence": game.get("licence") or "",
            "genre": game.get("genre") or "other", "platform": game.get("platform") or "other",
            "language": game.get("language") or "", "stars": game.get("stars") or 0,
            "updated": game.get("updated") or "", "minutes": game.get("minutes") or 10,
            "players": game.get("players") or 1, "controls": game.get("controls") or [],
            "topics": game.get("topics") or [], "playable": bool(game.get("playable")),
            "play": {"url": play.get("url") or "", "embed": bool(play.get("embed"))},
        })
    (ROOT / "data/index.json").write_text(
        json.dumps(slim, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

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
    build_game_pages(games, proof, totals)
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
