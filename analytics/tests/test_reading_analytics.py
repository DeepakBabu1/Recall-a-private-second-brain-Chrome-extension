import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reading_analytics as ra  # noqa: E402

DAY = 86_400_000
T0 = 1_767_225_600_000  # Thu 2026-01-01 -> ISO week 2026-W01


def page(i, first, visits=None, words=1000, domain="a.com"):
    v = visits or [first]
    return {
        "id": i,
        "url": f"https://{domain}/{i}",
        "title": i,
        "domain": domain,
        "firstSeenAt": first,
        "lastSeenAt": max(v),
        "visitTimestamps": v,
        "wordCount": words,
    }


def write(pages, kind="metadata-only"):
    f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    json.dump({"kind": kind, "pages": pages}, f)
    f.close()
    return f.name


class Analytics(unittest.TestCase):
    def test_rejects_non_metadata_export(self):
        with self.assertRaises(ValueError):
            ra.extract(write([], kind="full"))

    def test_validation_drops_bad_and_duplicate_rows(self):
        good = page("g", T0)
        pages, bad = ra.extract(write([good, dict(good), {"id": "x"}, page("n", T0, words=-1)]))
        self.assertEqual([p["id"] for p in pages], ["g"])
        self.assertEqual(bad, 3)

    def test_weekly_buckets_and_revisits(self):
        ps = [page("a", T0, [T0, T0 + 8 * DAY]), page("b", T0 + 8 * DAY, domain="b.com")]
        m = ra.transform(ps)
        weeks = {w["week"]: w for w in m["weeks"]}
        self.assertEqual(weeks["2026-W01"]["newPages"], 1)
        self.assertEqual(weeks["2026-W02"]["visits"], 2)  # revisit of a + first visit of b
        self.assertEqual(m["revisitedPages"], 1)
        self.assertEqual(m["totalWords"], 2000)

    def test_top_domains_sorted_with_stable_ties(self):
        ps = [page("1", T0, domain="z.com"), page("2", T0, domain="a.com"), page("3", T0, domain="a.com")]
        self.assertEqual([d["domain"] for d in ra.transform(ps)["topDomains"]], ["a.com", "z.com"])

    def test_load_is_idempotent(self):
        m = ra.transform([page("a", T0)])
        with tempfile.TemporaryDirectory() as d:
            ra.load(m, d)
            first = (Path(d) / "report.md").read_text(encoding="utf-8")
            ra.load(m, d)
            self.assertEqual(first, (Path(d) / "report.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
