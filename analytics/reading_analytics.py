"""Weekly reading analytics over Recall's *metadata-only* export (no article text, no questions).

Pipeline stages (each a pure function, so they are unit-testable and reusable by the Airflow DAG):
    extract(path)        -> validated list of page records (bad rows are counted, not fatal)
    transform(pages, ..) -> metrics dict (week buckets, top domains, revisits, words read)
    load(metrics, dir)   -> writes report.json + report.md (idempotent: same input => same output)
"""

from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REQUIRED = ("id", "domain", "title", "firstSeenAt", "lastSeenAt", "visitTimestamps", "wordCount")


def extract(path: str | Path) -> tuple[list[dict[str, Any]], int]:
    """Load the export; return (valid_pages, rejected_count). Rejects structurally bad rows."""
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    if raw.get("kind") != "metadata-only":
        raise ValueError("Refusing input: expected a metadata-only export (kind='metadata-only').")
    good: list[dict[str, Any]] = []
    bad = 0
    seen: set[str] = set()
    for p in raw.get("pages", []):
        ok = (
            all(k in p for k in REQUIRED)
            and isinstance(p["visitTimestamps"], list)
            and len(p["visitTimestamps"]) > 0
            and isinstance(p["wordCount"], int)
            and p["wordCount"] >= 0
            and p["id"] not in seen  # de-duplicate on id (idempotent re-runs / overlapping exports)
        )
        if ok:
            seen.add(p["id"])
            good.append(p)
        else:
            bad += 1
    return good, bad


def _week(ts_ms: int) -> str:
    d = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc)
    y, w, _ = d.isocalendar()
    return f"{y}-W{w:02d}"


def transform(pages: list[dict[str, Any]], rejected: int = 0, top_n: int = 5) -> dict[str, Any]:
    visits_by_week: Counter[str] = Counter()
    new_pages_by_week: Counter[str] = Counter()
    words_by_week: Counter[str] = Counter()
    domains: Counter[str] = Counter()
    domain_words: dict[str, int] = defaultdict(int)
    revisited = 0
    for p in pages:
        new_pages_by_week[_week(p["firstSeenAt"])] += 1
        words_by_week[_week(p["firstSeenAt"])] += p["wordCount"]
        domains[p["domain"]] += 1
        domain_words[p["domain"]] += p["wordCount"]
        if len(p["visitTimestamps"]) > 1:
            revisited += 1
        for t in p["visitTimestamps"]:
            visits_by_week[_week(t)] += 1
    weeks = sorted(set(visits_by_week) | set(new_pages_by_week))
    return {
        "pages": len(pages),
        "rejectedRows": rejected,
        "revisitedPages": revisited,
        "totalWords": sum(p["wordCount"] for p in pages),
        "weeks": [
            {
                "week": w,
                "newPages": new_pages_by_week[w],
                "visits": visits_by_week[w],
                "wordsSaved": words_by_week[w],
            }
            for w in weeks
        ],
        "topDomains": [
            {"domain": d, "pages": n, "words": domain_words[d]}
            for d, n in sorted(domains.items(), key=lambda kv: (-kv[1], kv[0]))[:top_n]
        ],
    }


def render_markdown(m: dict[str, Any]) -> str:
    lines = [
        "# Recall weekly reading report",
        "",
        f"- Pages: **{m['pages']}** ({m['revisitedPages']} revisited) · words saved: **{m['totalWords']:,}**",
        f"- Rows rejected by validation: {m['rejectedRows']}",
        "",
        "## By week",
        "",
        "| Week | New pages | Visits | Words saved |",
        "|---|---:|---:|---:|",
    ]
    lines += [
        f"| {w['week']} | {w['newPages']} | {w['visits']} | {w['wordsSaved']:,} |" for w in m["weeks"]
    ]
    lines += ["", "## Top domains", "", "| Domain | Pages | Words |", "|---|---:|---:|"]
    lines += [f"| {d['domain']} | {d['pages']} | {d['words']:,} |" for d in m["topDomains"]]
    return "\n".join(lines) + "\n"


def load(metrics: dict[str, Any], out_dir: str | Path) -> Path:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "report.json").write_text(json.dumps(metrics, indent=2, sort_keys=True), encoding="utf-8")
    md = out / "report.md"
    md.write_text(render_markdown(metrics), encoding="utf-8")
    return md


def run(input_path: str | Path, out_dir: str | Path) -> dict[str, Any]:
    pages, rejected = extract(input_path)
    metrics = transform(pages, rejected)
    load(metrics, out_dir)
    return metrics


if __name__ == "__main__":
    import sys

    here = Path(__file__).parent
    src = sys.argv[1] if len(sys.argv) > 1 else str(here / "sample" / "recall-metadata-sample.json")
    dst = sys.argv[2] if len(sys.argv) > 2 else str(here / "out")
    print(render_markdown(run(src, dst)))
