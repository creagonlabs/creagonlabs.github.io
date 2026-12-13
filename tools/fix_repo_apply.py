#!/usr/bin/env python3
"""Apply the results of tools/fix_repo_links.js to the catalogue.

A record whose play address is a repository page gets one of two outcomes:

  fixed    a real page played, so play.url becomes that page and the record stays
           off site (no iframe, a Play at source button, the proof of the check).
  nothing  no page played, so the record keeps no play address at all. The repo
           stays as its source link and the site shows no play button.

A repository page is never written back as a play address.

Usage: python3 tools/fix_repo_apply.py /tmp/fix0.json /tmp/fix1.json [--dry-run]
"""
from __future__ import annotations

import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
REPO_PAGE = re.compile(r"^https?://(www\.)?(github|gitlab)\.com/[^/]+/[^/?#]+/?$", re.I)


def main() -> int:
    files = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    if not files:
        print("usage: python3 tools/fix_repo_apply.py <results.json> [...]")
        return 1

    games = json.loads(GAMES.read_text(encoding="utf-8"))
    proof_doc = json.loads(PROOF.read_text(encoding="utf-8"))
    proof = proof_doc.setdefault("games", {})
    by_id = {g["id"]: g for g in games}

    results = []
    for name in files:
        results.extend(json.loads(Path(name).read_text(encoding="utf-8")).get("results", []))

    fixed = empty = skipped = 0
    for entry in results:
        game = by_id.get(entry["id"])
        if not game:
            skipped += 1
            continue
        play = game.setdefault("play", {})
        url = str(entry.get("fixed_url") or "").strip()
        checked = str(entry.get("checked") or date.today().isoformat())[:10]
        if url and REPO_PAGE.match(url):
            url = ""  # a repository page is never a play address
        if url:
            play["url"] = url
            play["embed"] = False
            play["mode"] = "link"
            play["proof"] = {
                "status": 200,
                "checked": checked,
                "final_url": url,
                "canvas": True,
                "render": True,
                "repo_fix": {
                    "coverage": (entry.get("evidence") or {}).get("coverage"),
                    "idle_motion": (entry.get("evidence") or {}).get("idle"),
                    "input_motion": (entry.get("evidence") or {}).get("input"),
                    "checked_by": "tools/fix_repo_links.js",
                },
            }
            fixed += 1
        else:
            play["url"] = ""
            play["embed"] = False
            play["mode"] = "none"
            play["proof"] = {
                "status": 0,
                "checked": checked,
                "final_url": "",
                "render": False,
                "reason": "no hosted build found: every candidate failed the proof rule",
                "checked_by": "tools/fix_repo_links.js",
            }
            empty += 1
        game["playable"] = False
        proof.pop(game["id"], None)

    left = sum(1 for g in games if REPO_PAGE.match(str((g.get("play") or {}).get("url") or "")))
    in_place = sum(1 for g in games if g.get("playable") and (g.get("play") or {}).get("embed")
                   and (g.get("play") or {}).get("url"))
    print(f"fixed {fixed}, nothing found {empty}, skipped {skipped}")
    print(f"catalogue {len(games)}: {in_place} in place, {len(games) - in_place} off site, "
          f"{left} repo-page play links left")
    if dry:
        return 0
    GAMES.write_text(json.dumps(games, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    proof_doc["updated"] = date.today().isoformat() + "T00:00:00.000Z"
    PROOF.write_text(json.dumps(proof_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
