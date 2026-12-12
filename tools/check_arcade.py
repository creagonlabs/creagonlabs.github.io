#!/usr/bin/env python3
"""Check the published Playloop site against the catalogue and the quality proof.

The important rule: a game may sit in a home row only when data/quality-proof.json
says it passed. If a game without a passing proof reaches the home page, this
script fails.

Usage: python3 tools/check_arcade.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GAMES_FILE = ROOT / "data/games.json"
PROOF_FILE = ROOT / "data/quality-proof.json"
HOME_FILE = ROOT / "data/home.json"
INDEX = ROOT / "index.html"
ALL = ROOT / "all.html"

FAILS: list[str] = []
NOTES: list[str] = []


def fail(message: str) -> None:
    FAILS.append(message)


def ok(message: str) -> None:
    NOTES.append(message)


def read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        fail(f"missing file: {path.relative_to(ROOT)}")
        return ""


def main() -> int:
    try:
        games = json.loads(GAMES_FILE.read_text(encoding="utf-8"))
    except Exception as exc:
        print("check_arcade: data/games.json is not valid JSON:", exc)
        return 1
    if not isinstance(games, list) or not games:
        print("check_arcade: data/games.json must be a non-empty list")
        return 1

    ids = [g.get("id") for g in games]
    if len(set(ids)) != len(ids):
        fail("data/games.json has duplicate game ids")
    by_id = {g["id"]: g for g in games}
    in_place = [g for g in games if g.get("playable") and g.get("play", {}).get("embed") and g.get("play", {}).get("url")]

    # ---- proof -------------------------------------------------------------
    if not PROOF_FILE.exists():
        print("check_arcade: missing data/quality-proof.json (run tools/quality_check.js)")
        return 1
    try:
        proof_raw = json.loads(PROOF_FILE.read_text(encoding="utf-8"))
    except Exception as exc:
        print("check_arcade: data/quality-proof.json is not valid JSON:", exc)
        return 1
    proof = proof_raw.get("games") or {}
    batch_list = proof_raw.get("batches") or []
    if proof_raw.get("viewport") != "1280x720":
        fail("proof viewport is not 1280x720")
    for gid, entry in proof.items():
        if gid not in by_id:
            fail(f"proof names an unknown game: {gid}")
        if entry.get("pass"):
            if not isinstance(entry.get("coverage"), (int, float)):
                fail(f"{gid}: passing proof has no coverage number")
            elif entry["coverage"] < float(proof_raw.get("coverageMin") or 0):
                fail(f"{gid}: marked passing with coverage {entry['coverage']} below the gate")
            if entry.get("pluginPrompt") or entry.get("errorPage") or entry.get("download"):
                fail(f"{gid}: marked passing but recorded an error, download or plugin page")
            if entry.get("needsScroll"):
                fail(f"{gid}: marked passing but needs a scroll at 1280x720")
        else:
            if not entry.get("reasons"):
                fail(f"{gid}: failed proof has no reason")
    for batch in batch_list:
        if len(batch.get("checked") or []) > 25:
            fail(f"batch {batch.get('n')} has more than 25 games")
    if batch_list:
        numbers = [b.get("n") for b in batch_list]
        if numbers != sorted(numbers):
            fail("proof batches are not in order")
    ok(f"proof: {len(proof)} games checked, {sum(1 for e in proof.values() if e.get('pass'))} pass")

    passed = {gid for gid, e in proof.items() if e.get("pass")}
    failed = {gid for gid, e in proof.items() if not e.get("pass")}
    unchecked = {g["id"] for g in in_place} - set(proof)
    offsite = {g["id"] for g in games} - {g["id"] for g in in_place}

    # ---- home.json ---------------------------------------------------------
    if not HOME_FILE.exists():
        print("check_arcade: missing data/home.json (run tools/build_site.py)")
        return 1
    home = json.loads(HOME_FILE.read_text(encoding="utf-8"))
    totals = home.get("totals") or {}
    expect = {
        "catalogue": len(games),
        "inPlace": len(in_place),
        "passed": len(passed),
        "failed": len(failed),
        "unchecked": len(unchecked),
        "offsite": len(offsite),
    }
    for key, value in expect.items():
        if int(totals.get(key, -1)) != value:
            fail(f"data/home.json totals.{key} is {totals.get(key)} but the data says {value}")
    if set(home.get("grid") or []) != passed:
        fail("data/home.json grid is not exactly the set of games with a passing proof")
    if set(home.get("failed") or []) != failed:
        fail("data/home.json failed list does not match the proof")
    for key in ("front", "trending", "new", "quick"):
        row = home.get("rows", {}).get(key) or []
        for gid in row:
            if gid not in passed:
                fail(f"data/home.json row {key} contains {gid}, which has no passing proof")
    if passed and len(home.get("rows", {}).get("front") or []) != min(24, len(passed)):
        fail("data/home.json front row is not 24 games (or every proven game when fewer than 24)")
    if not passed:
        NOTES.append("no game has passed the gate yet; home rows are empty by design")

    # ---- index.html --------------------------------------------------------
    index = read(INDEX)
    if not index:
        fail("index.html is empty")
    else:
        if re.search(r'<section class="hero"', index):
            fail("index.html still has a hero section")
        if "opener-frame" in index or "opener-iframe" in index:
            fail("index.html still has the large featured game frame")
        if "The source is open" in index:
            fail("index.html still has the landing-page headline")
        if 'id="account"' not in index or "Sign in" not in index or "Sign up" not in index:
            fail("index.html header is missing the Sign in button or the Sign up link")
        if 'data-grid="home"' not in index:
            fail("index.html has no home grid")
        if 'class="filters"' not in index:
            fail("index.html has no filter pills")
        try:
            start = index.index("<!-- home-rows:start -->")
            end = index.index("<!-- home-rows:end -->")
            rows_html = index[start:end]
        except ValueError:
            fail("index.html is missing the home-rows markers")
            rows_html = ""
        home_cards = re.findall(r'<article class="card" data-game-id="([^"]+)"', rows_html)
        if not passed:
            if home_cards:
                fail("index.html shows games in home rows while none has a passing proof")
        else:
            if not home_cards:
                fail("index.html home rows are empty although games passed the gate")
            for gid in home_cards:
                if gid not in passed:
                    fail(f"HOME GATE: {gid} is in a home row without a passing proof")
                if gid not in by_id:
                    fail(f"home row names an unknown game: {gid}")
        if 'class="badge warn' in rows_html or "may not load" in rows_html.lower():
            fail("a home row marks a game as may-not-load; failed games must stay out of the home rows")
        for row_id in ("front-row", "trending-row", "new-row", "quick-row"):
            if passed and f'id="{row_id}"' not in rows_html:
                NOTES.append(f"home row {row_id} is absent")
        front = home.get("rows", {}).get("front") or []
        if passed:
            front_block = re.search(r'id="front-row".*?(?=<section class="section home-row"|<!-- home-rows:end -->)', rows_html, re.S)
            if front_block:
                shown = re.findall(r'data-game-id="([^"]+)"', front_block.group(0))
                if shown[: len(front)] != front:
                    fail("the visible front row does not match data/home.json")
    # counts in the home page
    line = re.search(r'<p class="home-line">(.*?)</p>', index, re.S)
    if not line:
        fail("index.html has no honest home summary line")
    else:
        text = re.sub(r"<[^>]+>", "", line.group(1))
        numbers = [int(n.replace(",", "")) for n in re.findall(r"\d[\d,]*", text)]
        if numbers[:2] != [len(passed), len(offsite)]:
            fail(f"home summary says {numbers[:2]}, proof and data say {[len(passed), len(offsite)]}")
    proven_h2 = re.search(r'<h2 id="proven-title">(.*?)</h2>', index, re.S)
    if proven_h2:
        found = re.findall(r"\d[\d,]*", proven_h2.group(1))
        if not found or int(found[0].replace(",", "")) != len(passed):
            fail("the proven-games heading count does not match the proof")
    initial_count = re.search(r'id="result-count"[^>]*>([^<]*)<', index)
    if initial_count:
        found = re.findall(r"\d[\d,]*", initial_count.group(1))
        if found and int(found[0].replace(",", "")) != len(passed):
            fail("the result count on the home page does not match the proof")

    # ---- all.html ----------------------------------------------------------
    all_page = read(ALL)
    if not all_page:
        fail("all.html is empty")
    else:
        if "all playable here" in all_page.lower():
            fail("all.html still claims every game plays here")
        if 'data-grid="catalogue"' not in all_page:
            fail("all.html has no catalogue grid")
        if 'class="filters"' not in all_page:
            fail("all.html has no filters")
        items = re.findall(r'<li class="cat-item"[^>]*data-where="([^"]+)"[^>]*>(.*?)</li>', all_page, re.S)
        if len(items) != len(games):
            fail(f"all.html lists {len(items)} games, data has {len(games)}")
        listed = {}
        for where, body in items:
            href = re.search(r'href="games/([^"]+)\.html"', body)
            gid = href.group(1) if href else ""
            listed[gid] = (where, body)
        if set(listed) != set(by_id):
            fail("all.html A–Z list does not match data/games.json")
        for gid, game in by_id.items():
            where, body = listed.get(gid, ("", ""))
            if gid in passed:
                if where != "pass" or "may not load" in body:
                    fail(f"{gid}: passing game is not marked as proven in the catalogue")
            elif gid in failed:
                if where != "fail":
                    fail(f"{gid}: failed game has no failed marker in the catalogue")
                if "may not load in the box" not in body:
                    fail(f"{gid}: failed game has no “may not load in the box” note")
                if "cat-source" not in body:
                    fail(f"{gid}: failed game has no Play at source link")
            elif gid in unchecked:
                if where != "unchecked" or "not checked yet" not in body or "cat-source" not in body:
                    fail(f"{gid}: unproven game is not marked and linked in the catalogue")
            elif gid in offsite:
                if "plays off site" not in body:
                    fail(f"{gid}: off-site game is not marked off site")
        hero = re.search(r'<h1 class="display"[^>]*>(.*?)</h1>', all_page, re.S)
        if hero:
            found = re.findall(r"\d[\d,]*", hero.group(1))
            if found and int(found[0].replace(",", "")) != len(games):
                fail("all.html headline count does not match the catalogue")
        stats = dict(re.findall(r'<span class="label">([^<]+)</span><b>([^<]+)</b>', all_page))
        wanted = {"Proven here": len(passed), "May not load": len(failed) + len(unchecked), "Off site": len(offsite)}
        for label, value in wanted.items():
            if label in stats and stats[label].replace(",", "") != str(value):
                fail(f"all.html stat “{label}” says {stats[label]}, data says {value}")
        evidence = re.search(r'class="row-note">(\d+) proven · (\d+) may not load · (\d+) off site', all_page)
        if evidence:
            shown = tuple(int(n) for n in evidence.groups())
            if shown != (len(passed), len(failed) + len(unchecked), len(offsite)):
                fail(f"all.html evidence line says {shown}, data says {(len(passed), len(failed) + len(unchecked), len(offsite))}")

    # ---- best and new may only promote proven games -----------------------
    for page in ("best.html", "new.html"):
        text = read(ROOT / page)
        if not text:
            continue
        if "Every game here plays inside this page" in text:
            fail(f"{page} still claims every game plays inside this page")
        cards = re.findall(r'<article class="card" data-game-id="([^"]+)"', text)
        if not cards:
            fail(f"{page} has no game cards")
        for gid in cards:
            if gid not in passed:
                fail(f"{page} promotes {gid}, which has no passing proof")
        count = re.search(r'<span class="label">Games</span><b>(\d+)</b>', text)
        if count and int(count.group(1)) != len(cards):
            fail(f"{page} says {count.group(1)} games but shows {len(cards)}")

    # ---- pages, links, sitemap --------------------------------------------
    for game in games:
        page = ROOT / "games" / f"{game['id']}.html"
        if not page.exists():
            fail(f"missing game page: games/{game['id']}.html")
    for asset in ("css/site.css", "js/app.js", "js/account.js", "data/games.json", "data/home.json"):
        if not (ROOT / asset).exists():
            fail(f"missing asset: {asset}")
    sitemap = read(ROOT / "sitemap.xml")
    if sitemap:
        for game in games[:50]:
            if f"games/{game['id']}.html" not in sitemap:
                fail(f"sitemap is missing games/{game['id']}.html")
    for page in ("index.html", "all.html", "best.html", "new.html", "saved.html", "about.html", "licences.html"):
        text = read(ROOT / page)
        if not text:
            fail(f"{page} is empty")
        if re.search(r"<select\b", text):
            fail(f"{page} uses a default browser select control")
    leaked = []
    for path in ROOT.rglob("*"):
        if path.is_file() and ".git" not in path.parts and path.suffix in {".html", ".js", ".json", ".css", ".py", ".md"}:
            try:
                if ("gh" + "p_") in path.read_text(encoding="utf-8", errors="ignore"):
                    leaked.append(str(path.relative_to(ROOT)))
            except OSError:
                pass
    if leaked:
        fail("a GitHub token appears in: " + ", ".join(leaked))

    print(f"check_arcade: {len(games)} games, {len(in_place)} in place, {len(passed)} proven, "
          f"{len(failed)} failed, {len(unchecked)} unchecked, {len(offsite)} off site")
    for note in NOTES:
        print("  -", note)
    if FAILS:
        print(f"\ncheck_arcade: {len(FAILS)} problem(s)")
        for problem in FAILS[:60]:
            print("  x", problem)
        if len(FAILS) > 60:
            print(f"  ... and {len(FAILS) - 60} more")
        return 1
    print("check_arcade: all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
