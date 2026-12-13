#!/usr/bin/env python3
"""Merge a hunt batch into the Playloop catalogue.

The hunt file is the authority for the games it covers: a proven record becomes
proven, a rejected record becomes "may not load" (or off site when the page
cannot be framed). Records the hunt names as tools, docs, panels, databases or
engines leave the catalogue, pages included. Real games are never dropped.

Matching is by normalised url, frame_url and source_url, so most records update
an existing game instead of adding a copy.

Usage:
  python3 tools/merge_hunt.py --file hunt-inbox/batch4-candidates.json --dry-run
  python3 tools/merge_hunt.py --file hunt-inbox/batch4-candidates.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
PAGES = ROOT / "games"
SITEMAP = ROOT / "sitemap.xml"

# Reasons that name the thing itself as a non-game.
EXPLICIT_KINDS = (
    "not a game: a tool, panel or other software",
    "not a game: a long text page, no game surface",
    "not a game: tool, database or mirror",
    "not a game: the repo is a tool, library, engine or list",
    "not a game: documentation or a project site",
    "not a game: error or information page",
)
# A page that drew nothing is a failed page, not proof of a docs site. Only drop
# it when the repository itself says it is a tool, docs, engine or database.
TEXT_PAGE = "text page, no game drawn"

NON_GAME_WORDS = re.compile(
    r"\b(tool|tools|toolchain|library|framework|database|panel|dashboard|server|"
    r"bot|plugin|sdk|compiler|assembler|runtime|translation|marketplace|showcase|"
    r"boilerplate|template|engine|docs|documentation|decrypter|calculator|asset|"
    r"pack|mod)\b", re.I)
GAME_WORDS = re.compile(
    r"\b(game|games|gameplay|rpg|platformer|roguelike|arcade|puzzle|board|card|"
    r"chess|sudoku|snake|shooter|racing|ludo|tic-tac-toe|pong|solitaire|tetris|"
    r"minesweeper|breakout|sumo|maze|adventure|strategy|videogame|bomberman|"
    r"clone|horror|rts|golf|poker|holdem|jass|schnapsen|gomoku|city builder|"
    r"tower defense|minigame|dungeon|multiplayer|sandbox|survival)\b", re.I)

GENRE = {
    "platformer": "platformer", "puzzle": "puzzle", "shooter": "shooter",
    "roguelike": "roguelike", "strategy": "strategy", "rpg": "rpg",
    "adventure": "rpg", "racing": "racing", "arcade": "arcade",
    "sports": "sports", "sandbox": "sandbox", "horror": "horror",
    "sim": "sim", "simulation": "sim", "physics": "sim",
    "board": "strategy", "card": "puzzle", "chess": "strategy",
    "sudoku": "puzzle", "memory": "puzzle", "tetris": "puzzle",
    "minesweeper": "puzzle", "2048": "puzzle", "match-3": "puzzle",
    "word": "puzzle", "pong": "puzzle", "breakout": "puzzle",
    "snake": "arcade", "flappy": "arcade", "runner": "arcade",
    "idle": "arcade", "toy": "arcade", "multiplayer": "arcade",
    "action": "arcade", "asteroids": "shooter", "tower-defence": "strategy",
}


def norm(url: str) -> str:
    if not url:
        return ""
    value = url.strip().lower()
    value = re.sub(r"^https?://", "", value)
    value = re.sub(r"^www\.", "", value)
    value = value.split("#")[0].rstrip("/")
    value = re.sub(r"/index\.html?$", "", value)
    return value


def host_of(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower()
    except ValueError:
        return ""


def repo_parts(source: str) -> tuple[str, str]:
    path = urlsplit(source or "").path.strip("/")
    parts = [p for p in path.split("/") if p]
    if len(parts) >= 2:
        return parts[0], re.sub(r"\.git$", "", parts[1])
    return "", ""


def slug(text: str) -> str:
    text = re.sub(r"[^A-Za-z0-9]+", "-", text or "").strip("-")
    return text or "game"


# Reviewed by hand: these read like tools in the description but are games.
KEEP_TITLES = {"yang", "delivery job"}


def is_gameish(record: dict) -> bool:
    """A game description never loses to a tool word in the title (GameServerManager)."""
    return bool(GAME_WORDS.search(str(record.get("description") or "")))


def is_non_game(record: dict) -> bool:
    if str(record.get("title") or "").strip().lower() in KEEP_TITLES:
        return False
    reason = str(record.get("reason") or "")
    title = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", str(record.get("title") or ""))
    text = " ".join((title, str(record.get("description") or ""), str(record.get("repo") or "")))
    if reason.startswith(EXPLICIT_KINDS) or reason.startswith(TEXT_PAGE):
        # The name or the description must say tool, docs, engine, database or server,
        # and the description must not read like a game. A game with a dead page stays.
        return bool(NON_GAME_WORDS.search(text)) and not is_gameish(record)
    return False


def proof_entry(record: dict, checked_default: str) -> dict:
    hunt = record.get("proof") or {}
    passed = record.get("status") == "proven"
    coverage = hunt.get("coverage")
    if isinstance(coverage, (int, float)):
        coverage = round(min(1.0, max(0.0, coverage / 100.0)), 4)
    else:
        coverage = 0.0
    if passed:
        coverage = max(0.25, coverage)
        reasons: list[str] = []
    else:
        reasons = ["hunt gate: " + (str(record.get("reason") or "rejected by the hunt gate"))]
    entry = {
        "id": None,  # filled by the caller
        "url": record.get("frame_url") or record.get("url") or "",
        "viewport": "1280x720",
        "checked": hunt.get("checked_at") or checked_default,
        "pass": passed,
        "reasons": reasons,
        "coverage": coverage,
        "visible": bool(hunt.get("rendered")),
        "consoleErrors": [str(e)[:300] for e in (hunt.get("console_errors") or [])][:12],
        "frameEscape": bool(hunt.get("frame_escape")),
        "needsScroll": False,
        "pluginPrompt": False,
        "errorPage": False,
        "download": False,
        "httpStatus": hunt.get("http_status"),
        "finalUrl": record.get("frame_url") or record.get("url") or "",
        "title": str(record.get("title") or "")[:160],
        "loadMs": None,
        "stable": True,
        "screenshot": None,
        "score": 0,
        "parts": {},
        "source": "hunt4",
        "hunt": {
            "status": record.get("status"),
            "reason": record.get("reason"),
            "framing": hunt.get("framing"),
            "canvas": hunt.get("canvas_count"),
            "canvas_ratio": hunt.get("canvas_ratio"),
            "text_len": hunt.get("text_len"),
            "checked_at": hunt.get("checked_at"),
            "screenshot": hunt.get("screenshot"),
        },
    }
    return entry


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", required=True)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    hunt = json.loads(Path(args.file).read_text(encoding="utf-8"))
    games: list[dict] = json.loads(GAMES.read_text(encoding="utf-8"))
    proof_doc = json.loads(PROOF.read_text(encoding="utf-8")) if PROOF.exists() else {"games": {}}
    proof: dict = proof_doc.setdefault("games", {})
    checked_default = date.today().isoformat()

    by_url: dict[str, str] = {}
    for game in games:
        play = game.get("play") or {}
        for url in (game.get("url"), game.get("source"), game.get("homepage"), play.get("url")):
            if url:
                by_url.setdefault(norm(url), game["id"])
    by_id = {g["id"]: g for g in games}

    # dedupe the hunt file by its own page / source key, proven wins
    unique: dict[str, dict] = {}
    for record in hunt:
        key = norm(record.get("source_url") or record.get("url") or record.get("frame_url"))
        key = key or json.dumps(record, sort_keys=True)[:120]
        old = unique.get(key)
        if old is None or (old.get("status") != "proven" and record.get("status") == "proven"):
            unique[key] = record
    records = list(unique.values())

    stats = {
        "hunt": len(hunt), "unique": len(records), "proven": 0, "rejected": 0,
        "updated": 0, "added": 0, "removed": 0, "removed_existing": 0,
        "removed_new": 0, "proof_added": 0, "offsite": 0, "offsite_added": 0,
        "kept_pass": 0,
    }
    removed: list[dict] = []
    touched_ids: set[str] = set()

    for record in records:
        if is_non_game(record):
            stats["removed"] += 1
            hit = next((by_url[norm(u)] for u in (record.get("frame_url"), record.get("url"),
                                                  record.get("source_url")) if norm(u) in by_url), None)
            removed.append({"id": hit or "", "title": record.get("title"),
                            "reason": record.get("reason")})
            if hit:
                stats["removed_existing"] += 1
                touched_ids.add(hit)
            else:
                stats["removed_new"] += 1
            continue

        url = record.get("frame_url") or record.get("url") or ""
        source = record.get("source_url") or record.get("url") or ""
        key = next((by_url[norm(u)] for u in (record.get("frame_url"), record.get("url"),
                                              record.get("source_url")) if norm(u) in by_url), None)
        status = record.get("status")
        proven = status == "proven"
        offsite_only = status == "offsite"
        framing = str((record.get("proof") or {}).get("framing") or "")
        embed = proven or (not offsite_only and framing == "allowed")
        if offsite_only:
            stats["offsite_added"] += 1
        else:
            stats["proven" if proven else "rejected"] += 1
            if not embed:
                stats["offsite"] += 1

        if key:
            game = by_id[key]
            stats["updated"] += 1
        else:
            owner, repo = repo_parts(source)
            js13k = "js13kgames.com" in host_of(source) or "js13kgames.com" in host_of(url)
            if js13k:
                year = str(record.get("year") or "")
                base = "js13k-" + slug(str(record.get("title") or "game").lower())
                if year:
                    base += "-" + year
                owner, repo = "js13kgames", base[5:]
            else:
                if not owner:
                    owner = slug((record.get("author") or "unknown").lower())
                if not repo:
                    repo = slug(str(record.get("title") or "game"))
                base = f"{owner}--{repo}"
            gid = base
            n = 2
            while gid in by_id:
                gid = f"{base}-{n}"
                n += 1
            game = {
                "repo": f"{owner}/{repo}" if not js13k else f"js13kgames.com/{record.get('year') or ''}",
                "name": str(record.get("title") or repo),
                "url": source or url, "homepage": url,
                "repo_description": str(record.get("description") or ""),
                "genre": GENRE.get(str(record.get("genre") or "").lower(), "other"),
                "platform": "html5", "language": "", "licence": record.get("licence") or "",
                "forks": 0, "size_kb": 0, "updated": "", "created": "",
                "topics": [], "default_branch": "main",
                "author": record.get("author") or owner,
                "minutes": 10, "players": 1, "controls": ["keyboard", "mouse"],
                "id": gid, "source": source or url, "origin": "hunt5",
            }
            if record.get("year"):
                game["year"] = str(record["year"])
            games.append(game)
            by_id[gid] = game
            stats["added"] += 1
            key = gid
        touched_ids.add(game["id"])
        old_entry = proof.get(game["id"])
        old_url = norm((game.get("play") or {}).get("url") or "")

        if record.get("title"):
            game["name"] = str(record["title"]).strip()
        if record.get("description"):
            game["repo_description"] = re.sub(r"\s+", " ", str(record["description"])).strip()
        if record.get("stars"):
            game["stars"] = int(record["stars"])
        elif "stars" in game:
            game.pop("stars", None)
        if record.get("licence"):
            game["licence"] = record["licence"]
        if record.get("author"):
            game["author"] = record["author"]
        if record.get("year"):
            game["year"] = str(record["year"])
        genre = GENRE.get(str(record.get("genre") or "").lower())
        if genre:
            game["genre"] = genre
        if source:
            game["source"] = source
            if "js13kgames.com" not in host_of(source) and "js13kgames.com" not in host_of(url):
                game["repo"] = "/".join(x for x in repo_parts(source) if x) or game.get("repo")
        game["url"] = source or game.get("url")
        if url:
            game["homepage"] = url
        play = game.setdefault("play", {})
        play["url"] = url
        play["embed"] = embed
        play["mode"] = "embed" if embed else "link"
        play["proof"] = {
            "status": (record.get("proof") or {}).get("http_status"),
            "checked": (record.get("proof") or {}).get("checked_at") or checked_default,
            "final_url": url,
        }
        game["playable"] = bool(embed and url)

        if offsite_only:
            # off-site games have no frame proof and can never count as proven
            proof.pop(game["id"], None)
        elif (not proven and old_entry and old_entry.get("pass")
              and old_url == norm(url)):
            # our own gate already proved this game at the same URL; a hunt
            # rejection must not throw away a passing proof
            stats["kept_pass"] += 1
        else:
            entry = proof_entry(record, checked_default)
            entry["id"] = game["id"]
            if game["id"] in proof:
                entry["previous"] = {"pass": proof[game["id"]].get("pass"),
                                     "reasons": proof[game["id"]].get("reasons")}
            proof[game["id"]] = entry
            stats["proof_added"] += 1

    # drop removed games, their proof and their pages
    stale_pages = []
    for item in removed:
        gid = item["id"]
        if not gid:
            continue
        game = by_id.pop(gid, None)
        if not game:
            continue
        games = [g for g in games if g["id"] != gid]
        proof.pop(gid, None)
        page = PAGES / f"{gid}.html"
        if page.exists():
            stale_pages.append(page)
    # a proven game that the hunt rejects may lose its home-row place, but stays

    # duplicate ids or duplicate urls would break the build
    seen_ids = set()
    for g in games:
        if g["id"] in seen_ids:
            print("duplicate id:", g["id"], file=sys.stderr)
            return 1
        seen_ids.add(g["id"])

    print(json.dumps({k: stats[k] for k in ("hunt", "unique", "proven", "rejected", "updated",
                                           "added", "removed", "removed_existing",
                                           "removed_new", "offsite", "offsite_added",
                                           "kept_pass")}, indent=2))
    print("catalogue:", len(games), "| proof:", len(proof),
          "| proven:", sum(1 for e in proof.values() if e.get("pass")))
    print("removed examples:")
    for item in removed[:10]:
        print("  -", item["title"], "|", item["id"] or "new", "|", str(item["reason"])[:70])

    if args.dry_run:
        return 0

    GAMES.write_text(json.dumps(games, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    proof_doc["updated"] = checked_default + "T00:00:00.000Z"
    PROOF.write_text(json.dumps(proof_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for page in stale_pages:
        page.unlink()
    if stale_pages and SITEMAP.exists():
        text = SITEMAP.read_text(encoding="utf-8")
        for page in stale_pages:
            text = re.sub(r"\s*<url><loc>[^<]*/games/" + re.escape(page.stem) +
                          r"\.html</loc>.*?</url>", "", text)
        SITEMAP.write_text(text, encoding="utf-8")
    print("wrote", GAMES.relative_to(ROOT), "and", PROOF.relative_to(ROOT),
          "| deleted", len(stale_pages), "pages")
    return 0


if __name__ == "__main__":
    sys.exit(main())
