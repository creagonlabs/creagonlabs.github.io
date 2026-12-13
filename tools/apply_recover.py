#!/usr/bin/env python3
"""Turn the recovered records in data/recover-queue.json into off-site records.

A record is recovered only when tools/recover_play.js saw the game itself play on
the address (a canvas, WebGL scene or board, motion between two samples, and a
change after a click plus ArrowRight or Space). For each recovered record this
script:

  * points play.url at the page that played,
  * sets play.embed to false and play.mode to "link", so the game page shows a
    Play at source button and no iframe,
  * sets playable to false (it does not play in our page),
  * keeps the licence, the year and every other field,
  * removes the frame proof, so the record can never count as proven.

A record that still does not play is not touched. The script is idempotent.

Usage: python3 tools/apply_recover.py [--dry-run]
"""
from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path

# A repository page is documentation, never a game: it must never be a play address.
REPO_PAGE = re.compile(r"^https?://(www\.)?(github|gitlab)\.com/[^/]+/[^/?#]+/?$", re.I)

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
QUEUE = ROOT / "data/recover-queue.json"


def main() -> int:
    import sys
    dry = "--dry-run" in sys.argv

    games = json.loads(GAMES.read_text(encoding="utf-8"))
    proof_doc = json.loads(PROOF.read_text(encoding="utf-8"))
    proof = proof_doc.setdefault("games", {})
    queue = json.loads(QUEUE.read_text(encoding="utf-8"))

    by_id = {g["id"]: g for g in games}
    applied = 0
    already = 0
    missing = 0
    for entry in queue["entries"]:
        if entry.get("result") != "offsite" or not entry.get("play_url"):
            continue
        game = by_id.get(entry["id"])
        if not game:
            missing += 1
            continue
        if REPO_PAGE.match(str(entry["play_url"])):
            # refuse the one address that is never a game page
            missing += 1
            continue
        play = game.setdefault("play", {})
        if not play.get("embed") and play.get("url") == entry["play_url"]:
            already += 1
            continue
        play["url"] = entry["play_url"]
        play["embed"] = False
        play["mode"] = "link"
        play["proof"] = {
            "status": 200,
            "checked": (entry.get("evidence") or {}).get("checked", date.today().isoformat())[:10],
            "final_url": entry["play_url"],
            "canvas": True,
            "render": True,
            "recovery": {
                "coverage": (entry.get("evidence") or {}).get("coverage"),
                "idle_motion": (entry.get("evidence") or {}).get("idle"),
                "input_motion": (entry.get("evidence") or {}).get("input"),
                "framing": entry.get("framing", "allowed"),
                "checked_by": "tools/recover_play.js",
            },
        }
        game["playable"] = False
        proof.pop(game["id"], None)
        applied += 1

    offsite = sum(1 for g in games
                  if not (g.get("playable") and (g.get("play") or {}).get("embed")
                          and (g.get("play") or {}).get("url")))
    print(f"applied {applied} off-site records, {already} already applied, {missing} not found")
    print(f"catalogue {len(games)}: {offsite} off site, {len(games) - offsite} offered in place")

    if dry or not applied:
        return 0
    GAMES.write_text(json.dumps(games, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    proof_doc["updated"] = date.today().isoformat() + "T00:00:00.000Z"
    PROOF.write_text(json.dumps(proof_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
