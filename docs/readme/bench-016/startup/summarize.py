"""Summarize the published CSV, or a new three-run batch written by run.sh."""
import csv
import json
from pathlib import Path
import statistics
import sys


def collect(batch, n):
    if batch.is_file():
        with batch.open() as f:
            return [r for r in csv.DictReader(f) if int(r["run"]) == n]
    directory = batch / f"run-{n}"
    result = json.loads((directory / "result.json").read_text())
    if result["issues"]:
        raise ValueError(result["issues"])
    with (directory / "frames.csv").open() as f:
        return list(csv.DictReader(f))


def metrics(rows):
    times = [float(r["pts_ms"]) for r in rows]
    if not rows or times != sorted(times) or any(
        (float(row["max_mae"]) <= 4) != (int(row["n_ready"]) == 20) for row in rows
    ):
        raise ValueError("Check frame timing or thresholds")
    last_bad = max(i for i, row in enumerate(rows) if int(row["n_ready"]) < 20)
    before, ready = times[last_bad], times[last_bad + 1]
    return before, ready, ready - before


batch = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("frames.csv")
measurements = [metrics(collect(batch, n)) for n in (1, 2, 3)]
for n, (before, ready, gap) in enumerate(measurements, start=1):
    print(f"{n}: {before:.3f} < ready ≤ {ready:.3f} ms, gap {gap:.1f} ms")
print(f"Median: {statistics.median(r[1] for r in measurements):.3f} ms")
