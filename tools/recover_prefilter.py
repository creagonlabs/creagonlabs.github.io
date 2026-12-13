#!/usr/bin/env python3
"""Pass A of the recovery run: cheap HTTP checks, no browser.

For every untested record in data/recover-queue.json each remaining candidate
address is fetched once (plain HTTP, redirects followed). A candidate is dropped
when it is not a page at all (not 200, or not HTML) or when it is a text page:
no canvas, no script that could load a game, or mostly text and links.

Records with no candidate left cannot be tested in a browser, so they are marked
tried with that reason. Records with survivors keep their order and their
surviving addresses, and Pass B (tools/recover_play.js) tests those.

Usage: python3 tools/recover_prefilter.py [--limit N] [--threads N]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
QUEUE = ROOT / "data/recover-queue.json"
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0.0.0 Safari/537.36")
MAX_BYTES = 300_000
TIMEOUT = 5
CHUNK = 400  # records per fetch round, so the queue is saved as it goes

TAG = re.compile(r"<[^>]+>")
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.S | re.I)
STYLE = re.compile(r"<style\b.*?</style>", re.S | re.I)
CANVAS = re.compile(r"<canvas\b", re.I)
LINK = re.compile(r"<a\b", re.I)
FRAME = re.compile(r"<(?:iframe|embed|object)\b", re.I)


def fetch(url: str) -> dict:
    out = {"url": url, "status": 0, "type": "", "html": "", "note": ""}
    try:
        req = Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml"})
        with urlopen(req, timeout=TIMEOUT) as res:
            out["status"] = res.status
            out["type"] = (res.headers.get("content-type") or "").lower()
            if "text/html" in out["type"] or "application/xhtml" in out["type"]:
                out["html"] = res.read(MAX_BYTES).decode("utf-8", "replace")
    except HTTPError as exc:
        out["status"] = exc.code
        out["note"] = f"HTTP {exc.code}"
    except (URLError, OSError, ValueError) as exc:
        out["note"] = "request failed: " + str(getattr(exc, "reason", exc))[:70]
    return out


def classify(res: dict) -> tuple[str, str]:
    """Return (keep|dead|text, note)."""
    if res["note"] and not res["status"]:
        return "dead", res["note"]
    if res["status"] != 200:
        return "dead", f"HTTP {res['status']}"
    if "html" not in res["type"] and res["type"]:
        return "dead", "not a page (" + res["type"].split(";")[0] + ")"
    html = res["html"]
    if not html:
        return "dead", "empty page"
    low = html.lower()
    if re.search(r"<title>\s*(404|not found|error)", low):
        return "dead", "error page"
    document = STYLE.sub(" ", low)
    scripts = SCRIPT.findall(document)
    external = sum(1 for attrs, _ in scripts if "src=" in attrs)
    inline = sum(len(body.strip()) for _, body in scripts)
    has_canvas = bool(CANVAS.search(document))
    has_frame = bool(FRAME.search(document))
    text = TAG.sub(" ", SCRIPT.sub(" ", document))
    text = re.sub(r"\s+", " ", text).strip()
    links = len(LINK.findall(document))
    # no drawing surface and no script: a text page
    if not has_canvas and not has_frame and external == 0 and inline < 400:
        return "text", "text page: no canvas, no script"
    # a long read: docs, a README site, a list of links
    if not has_canvas and not has_frame and len(text) > 1200 and links >= 12:
        return "text", "text page: mostly text and links"
    if not has_canvas and not has_frame and external == 0 and inline < 1500 and len(text) > 800:
        return "text", "text page: long text, no game script"
    return "keep", ""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="records to filter in this run")
    ap.add_argument("--threads", type=int, default=40)
    args = ap.parse_args()

    doc = json.loads(QUEUE.read_text(encoding="utf-8"))
    pending = [e for e in doc["entries"] if not e.get("done")]
    if args.limit:
        pending = pending[: args.limit]
    print(f"pass A: {len(pending)} untested records", flush=True)

    stats = {"dead": 0, "text": 0, "keep": 0, "zero_left": 0, "records": 0, "addresses": 0}
    cache: dict[str, dict] = {}
    started = time.time()

    def save() -> None:
        doc["state"] = {
            "total": len(doc["entries"]),
            "done": sum(1 for e in doc["entries"] if e.get("done")),
            "recovered": sum(1 for e in doc["entries"] if e.get("result") == "offsite"),
            "still_broken": sum(1 for e in doc["entries"] if e.get("result") == "still broken"),
        }
        doc["pass_a"] = {
            "run": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "records": stats["records"],
            "addresses": stats["addresses"],
            "dropped_dead": stats["dead"],
            "dropped_text": stats["text"],
            "kept": stats["keep"],
            "records_without_a_candidate": stats["zero_left"],
            "seconds": round(time.time() - started),
        }
        tmp = QUEUE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        tmp.replace(QUEUE)

    for at in range(0, len(pending), CHUNK):
        chunk = pending[at:at + CHUNK]
        wanted = []
        for entry in chunk:
            for url in entry["candidates"]:
                if url not in cache and url not in wanted:
                    wanted.append(url)
        with ThreadPoolExecutor(max_workers=args.threads) as pool:
            for res in pool.map(fetch, wanted):
                cache[res["url"]] = res
        stats["addresses"] += len(wanted)
        for entry in chunk:
            keep, dropped = [], []
            for url in entry["candidates"]:
                verdict, note = classify(cache[url])
                stats[verdict] += 1
                if verdict == "keep":
                    keep.append(url)
                else:
                    dropped.append({"url": url, "verdict": verdict, "note": note})
            entry["tried"] = (entry.get("tried") or []) + [
                {"url": d["url"], "verdict": "dropped in pass A", "note": d["note"]} for d in dropped
            ]
            entry["candidates"] = keep
            entry["pass_a"] = {
                "kept": len(keep),
                "dead": sum(1 for d in dropped if d["verdict"] == "dead"),
                "text": sum(1 for d in dropped if d["verdict"] == "text"),
            }
            if not keep:
                totals = {}
                for d in dropped:
                    totals[d["note"]] = totals.get(d["note"], 0) + 1
                reason = "Pass A: no address is a game page (" + ", ".join(
                    f"{n} x {k}" for k, n in sorted(totals.items(), key=lambda p: -p[1])[:3]) + ")"
                entry.update(done=True, result="still broken", play_url="", evidence={},
                             last_tried=dropped[0]["url"] if dropped else entry.get("frame_url", ""),
                             fail_reason=reason)
                stats["zero_left"] += 1
        stats["records"] += len(chunk)
        save()
        rate = stats["records"] / max(1e-6, time.time() - started)
        print(f"  {stats['records']}/{len(pending)} records, {rate:.1f}/s, "
              f"dead {stats['dead']}, text {stats['text']}, kept {stats['keep']}, "
              f"none left {stats['zero_left']}", flush=True)

    print(json.dumps(doc["pass_a"], indent=1))
    print("state:", doc["state"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
