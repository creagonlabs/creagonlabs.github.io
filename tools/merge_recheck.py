#!/usr/bin/env python3
"""Merge the click-rule re-runs into data/quality-proof.json.

The re-run opens the games that were already marked "may not load" in the
catalogue. Only a pass is merged: a failed re-run keeps the hunt reason, so a
slow machine cannot turn a real verdict into a probe crash. Hunt-proven entries
also get a score so the home rows can rank them.

Usage:
  python3 tools/merge_recheck.py .quality/mnl-0.json .quality/mnl-1.json ...
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GAMES = ROOT / "data/games.json"
PROOF = ROOT / "data/quality-proof.json"
SPDX = {
    "MIT", "Apache-2.0", "GPL-2.0", "GPL-3.0", "LGPL-2.1", "LGPL-3.0", "AGPL-3.0",
    "MPL-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Unlicense", "CC0-1.0",
    "Zlib", "0BSD", "CC-BY-4.0", "CC-BY-SA-4.0", "EPL-2.0",
}


def score_of(entry: dict, game: dict) -> int:
    text = str(game.get("repo_description") or "").strip()
    words = len(text.split())
    desc = 1 if (words >= 8 and len(text) >= 40) else (0.6 if words >= 4 else 0.2)
    licence = 1 if game.get("licence") in SPDX else (0.5 if game.get("licence") else 0)
    popularity = min(1.0, math.log10((game.get("stars") or 0) + 1) / 3)
    coverage = float(entry.get("coverage") or 0)
    score = (0.35 * coverage + 0.2 * 1 + 0.1 * licence + 0.1 * desc +
             0.15 * popularity + 0.1 * 0)
    return round(score * 100)


def main(paths: list[str]) -> int:
    games = {g["id"]: g for g in json.loads(GAMES.read_text(encoding="utf-8"))}
    doc = json.loads(PROOF.read_text(encoding="utf-8"))
    proof = doc["games"]
    gained = []
    for name in paths:
        data = json.loads(Path(name).read_text(encoding="utf-8"))
        for gid, entry in (data.get("games") or {}).items():
            if not entry.get("pass") or gid not in games:
                continue
            old = proof.get(gid) or {}
            if old.get("pass"):
                continue
            entry["id"] = gid
            entry["source"] = "click-rule recheck"
            entry["previous"] = {"pass": old.get("pass"), "reasons": old.get("reasons")}
            proof[gid] = entry
            gained.append(gid)
    rescored = 0
    for gid, entry in proof.items():
        if entry.get("source") == "hunt4" and gid in games:
            entry["score"] = score_of(entry, games[gid])
            rescored += 1
    doc["updated"] = "2026-12-13T00:00:00.000Z"
    PROOF.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("new passes:", len(gained))
    for gid in gained:
        print("  +", gid, "|", games[gid]["name"])
    print("hunt scores:", rescored)
    print("proven now:", sum(1 for e in proof.values() if e.get("pass")))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
