#!/usr/bin/env python3
"""Build data/recover-queue.json: the may-not-load records still to re-check.

One entry per in-place record that has a failing proof (a page we framed, but no
proof that the game played). Each entry lists the addresses still to try, in the
order the recovery run must use:

  1. the frame address (play.url) and the address it finally served (final_url)
  2. the record's own url (its repository page)
  3. the author's homepage, when it is a different address
  4. a likely web build on the repository (/dist/, /build/, /docs/, /public/,
     /demo/, /play/), served from the repo's own files
  5. the repository's GitHub Pages site, at its root and at the same builds

The file is written once and committed, so a later run resumes from `done`.
Usage: python3 tools/recover_queue.py [--force]
"""
from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
QUEUE = ROOT / "data/recover-queue.json"

BUILDS = ("dist", "build", "docs", "public", "demo", "play")


def clean(url: str) -> str:
    return (url or "").strip()


def repo_slug(repo: str) -> tuple[str, str]:
    parts = [p for p in (repo or "").split("/") if p]
    if len(parts) >= 2:
        return parts[0], re.sub(r"\.git$", "", parts[1])
    return "", ""


def candidates(game: dict) -> list[str]:
    play = game.get("play") or {}
    proof = play.get("proof") or {}
    out: list[str] = []

    def add(url: str) -> None:
        url = clean(url)
        if url and url not in out:
            out.append(url)

    # 1. the address we framed, then the address it finally served
    add(play.get("url"))
    add(proof.get("final_url"))
    # 2. the record's own url (its repository page)
    add(game.get("url"))
    # 3. the author's homepage, when it is a separate address
    add(game.get("homepage"))

    owner, repo = repo_slug(game.get("repo") or "")
    branch = game.get("default_branch") or "main"
    if owner and repo:
        # 4. a likely web build inside the repository, served from its files
        for build in BUILDS:
            add(f"https://raw.githack.com/{owner}/{repo}/{branch}/{build}/index.html")
        # 5. the repository's GitHub Pages site
        base = f"https://{owner.lower()}.github.io/{repo}/"
        add(base)
        for build in BUILDS:
            add(base + f"{build}/index.html")
    return out


def main() -> int:
    games = json.loads(GAMES.read_text(encoding="utf-8"))
    proof = json.loads(PROOF.read_text(encoding="utf-8")).get("games", {})

    if QUEUE.exists():
        print("data/recover-queue.json exists; keeping it (delete it to rebuild)")
        return 0

    entries = []
    for game in games:
        play = game.get("play") or {}
        if not (game.get("playable") and play.get("embed") and play.get("url")):
            continue
        entry = proof.get(game["id"])
        if not entry or entry.get("pass"):
            continue
        entries.append({
            "id": game["id"],
            "name": game.get("name") or "",
            "repo": game.get("repo") or "",
            "frame_url": play.get("url") or "",
            "last_reason": (entry.get("reasons") or [""])[0],
            "candidates": candidates(game),
            "done": False,
            "tried": [],
            "result": "",
            "play_url": "",
            "last_tried": "",
            "fail_reason": "",
        })

    doc = {
        "version": 1,
        "created": date.today().isoformat(),
        "rule": ("A record is recovered only when the game itself played on the address: "
                 "a canvas, WebGL scene or board is present, the pixels change between two "
                 "samples one second apart, and they change again after a click plus "
                 "ArrowRight or Space. A recovered record is offered off site and is never "
                 "counted as proven."),
        "candidate_order": ["frame_url (play.url)", "final_url", "record url", "homepage",
                            "repo web build: " + ", ".join(BUILDS), "GitHub Pages site"],
        "state": {"total": len(entries), "done": 0, "recovered": 0, "still_broken": 0},
        "entries": entries,
    }
    QUEUE.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"wrote data/recover-queue.json: {len(entries)} may-not-load records")
    print("candidates per record: min %d, max %d, average %.1f" % (
        min(len(e["candidates"]) for e in entries),
        max(len(e["candidates"]) for e in entries),
        sum(len(e["candidates"]) for e in entries) / len(entries)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
