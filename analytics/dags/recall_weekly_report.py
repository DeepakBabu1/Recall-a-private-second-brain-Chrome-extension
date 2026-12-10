"""Airflow DAG: weekly reading-analytics report from Recall's metadata-only export.

Put the exported file (Settings -> "Export metadata only") in $RECALL_INBOX as
`recall-metadata-latest.json`. The DAG validates, transforms and writes a dated report. Every task is
idempotent: re-running a week overwrites that week's output with identical content.
"""

from __future__ import annotations

import os
import sys
from datetime import datetime
from pathlib import Path

from airflow.decorators import dag, task

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import reading_analytics as ra  # noqa: E402

INBOX = Path(os.environ.get("RECALL_INBOX", "/opt/airflow/recall/inbox"))
OUT = Path(os.environ.get("RECALL_OUT", "/opt/airflow/recall/reports"))


@dag(
    dag_id="recall_weekly_report",
    schedule="@weekly",
    start_date=datetime(2026, 1, 1),
    catchup=False,
    default_args={"retries": 2},
    tags=["recall", "analytics"],
)
def recall_weekly_report():
    @task
    def extract() -> dict:
        pages, rejected = ra.extract(INBOX / "recall-metadata-latest.json")
        if not pages:
            raise ValueError("No valid pages in export; failing the run so it is visible.")
        return {"pages": pages, "rejected": rejected}

    @task
    def transform(payload: dict) -> dict:
        return ra.transform(payload["pages"], payload["rejected"])

    @task
    def load(metrics: dict, ds=None) -> str:
        return str(ra.load(metrics, OUT / (ds or "latest")))

    load(transform(extract()))


recall_weekly_report()
