#!/usr/bin/env python3
"""Merge shard copies of the recovery queue back into data/recover-queue.json.

Two browsers test two halves of the queue at once. Each half writes its own
copy, so a stopped run loses nothing and never overwrites the other half. This
script copies back only the records a shard finished, then recounts the queue.

Usage: python3 tools/merge_queue_shards.py /tmp/q0.json /tmp/q1.json
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent / "data/recover-queue.json"
FIELDS = ("done", "result", "play_url", "last_tried", "fail_reason", "evidence",
          "framing", "tried", "last_reason")


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python3 tools/merge_queue_shards.py <shard.json> [...]")
        return 1
    base = json.loads(BASE.read_text(encoding="utf-8"))
    by_id = {e["id"]: e for e in base["entries"]}
    merged = 0
    for name in sys.argv[1:]:
        doc = json.loads(Path(name).read_text(encoding="utf-8"))
        for entry in doc.get("entries", []):
            if not entry.get("done"):
                continue
            target = by_id.get(entry["id"])
            if not target:
                continue
            for field in FIELDS:
                if field in entry:
                    target[field] = entry[field]
            merged += 1
    base["state"]["done"] = sum(1 for e in base["entries"] if e.get("done"))
    base["state"]["recovered"] = sum(1 for e in base["entries"] if e.get("result") == "offsite")
    base["state"]["still_broken"] = sum(1 for e in base["entries"] if e.get("result") == "still broken")
    base["updated"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    BASE.write_text(json.dumps(base, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("merged", merged, "records; queue", json.dumps(base["state"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
