"""Generates a deterministic sample metadata-only export (with a few deliberately bad rows)."""

import json
import random
from pathlib import Path

random.seed(7)
DAY = 86_400_000
BASE = 1_767_225_600_000  # 2026-01-01 UTC
domains = [
    "en.wikipedia.org",
    "arxiv.org",
    "news.ycombinator.com",
    "docs.python.org",
    "medium.com",
    "github.com",
]
pages = []
for i in range(60):
    first = BASE + random.randint(0, 27) * DAY + random.randint(0, DAY - 1)
    visits = [first] + [first + random.randint(1, 20) * DAY for _ in range(random.choice([0, 0, 0, 1, 2]))]
    pages.append(
        {
            "id": f"p{i}",
            "url": f"https://{domains[i % 6]}/a/{i}",
            "title": f"Article {i}",
            "domain": domains[i % 6],
            "firstSeenAt": first,
            "lastSeenAt": max(visits),
            "visitTimestamps": sorted(visits),
            "wordCount": random.randint(300, 4500),
        }
    )
pages.append({"id": "bad1", "domain": "x.com"})  # missing fields
pages.append({**pages[0]})  # duplicate id
pages.append({**pages[1], "id": "bad3", "wordCount": -5})  # invalid wordCount
Path(__file__).with_name("recall-metadata-sample.json").write_text(
    json.dumps({"exportedAt": "2026-01-31T00:00:00Z", "kind": "metadata-only", "pages": pages}, indent=1),
    encoding="utf-8",
)
print(len(pages), "rows written")
