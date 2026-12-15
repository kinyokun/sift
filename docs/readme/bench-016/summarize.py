"""Reduce a single run of measure.rs. Pass 0 is a warm-up for each operation."""
import csv
import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path


def load(path):
    samples = defaultdict(lambda: defaultdict(dict))
    kinds = {}
    with path.open(encoding="utf-8") as f:
        for r in csv.DictReader(f, delimiter="\t"):
            file, task, run = r["file"], r["task"], int(r["pass"])
            if r["result"] == "error" or run in samples[task][file]:
                raise ValueError(f"Failed or duplicated result: {file}, {task}, {run}")
            samples[task][file][run] = float(r["us"])
            if task == "preview" and run == 0:
                kinds[file] = r["path"]
    if set(samples) != {"metadata", "preview", "thumb512", "develop"}:
        raise ValueError("Incomplete run")
    for task, files in samples.items():
        if task == "develop":
            if len(files) != 9 or not files.keys() <= kinds.keys():
                raise ValueError("Incomplete matched subset")
        elif files.keys() != kinds.keys():
            raise ValueError(f"Sample mismatch for {task}")
        expected = set(range(4 if task == "develop" else 6))
        for name, times in files.items():
            if times.keys() != expected:
                raise ValueError(f"Missing pass: {name}, {task}")
            del times[0]
    return samples, kinds


def summarize(task, files):
    values = sorted(statistics.median(task[f].values()) for f in files)
    n = len(values)
    return {
        "files": n,
        "trials": sum(len(task[f]) for f in files),
        "median_ms": round(statistics.median(values) / 1000, 6),
        "p95_ms": round(values[math.ceil(0.95 * n) - 1] / 1000, 6),
        "min_ms": round(values[0] / 1000, 6),
        "max_ms": round(values[-1] / 1000, 6),
    }


if __name__ == "__main__":
    data, paths = load(Path(sys.argv[1] if len(sys.argv) > 1 else "timings.tsv"))
    stats = {
        "formats": Counter(Path(f).suffix.lower()[1:] for f in paths),
        "preview_paths": Counter(paths.values()),
        "all": {k: summarize(data[k], paths) for k in ("metadata", "preview", "thumb512")},
        "jpeg_preview_only": summarize(data["preview"], [f for f, k in paths.items() if k == "jpeg"]),
        "same_nine": {k: summarize(task, data["develop"]) for k, task in data.items()},
    }
    print(json.dumps(stats, indent=2))
