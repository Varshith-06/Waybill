"""Trials drawn, kept and redrawn (by reason), and kills in flight, for every arm of the crash study.

    python studies.py benchmarks/crashstudy/results [arms.csv]

Run against benchmarks/crashstudy/results as archived (git 7b7dfd4, Zenodo 10.5281/zenodo.23986523).
A trial is kept when its status is "ok" or "failed", as in summary_v2/summary_v3. Every other status
is a redraw, recorded by the harness with its reason. Two more trials are left out as the artifact's
own summaries leave them out: Groq survey crashes with a gap longer than one quota refill (the
admission count would be inexact), and one Temporal resume that ran past its limit while the
machine slept (summary_v2.SLEPT), counted here as a resume timeout.
"""
import collections
import csv
import fnmatch
import json
import math
import pathlib
import sys

R = pathlib.Path(sys.argv[1])
KEPT = ("ok", "failed")
SLEPT = {"temporal-u-11-cba417ab"}


def trialfiles():
    for f in sorted(R.rglob("*.jsonl")):
        rel = f.relative_to(R).as_posix()
        if f.name in ("calls.jsonl", "notes.jsonl") or f.name.startswith("caller-"):
            continue  # per-call and per-request logs, not trials
        if f.name.startswith("gateway-") and f.parent.name != "gateway":
            continue  # the gateway's own request logs
        if f.name.startswith("gateway-2"):
            continue
        if "/agentos/" in rel or (rel.count("/") > 3 and not rel.startswith("v2/")):
            continue
        yield rel


MECHANISMS = [f"v2/{d}/{a}.jsonl" for d in ("windows/fix", "linux", "real/allam", "multi/gemini-3.5-flash-lite",
                                         "multi/cohere-command-r7b")
           for a in ("agent-adopt-no", "agent-adopt-yes", "courier-off", "courier-on", "courier-contained")] + \
          [f"v2/real/{m}/{a}.jsonl" for m in ("qwen3.8-27b", "gpt-oss-120b")
           for a in ("agent-adopt-no", "agent-adopt-yes", "courier-off", "courier-on")]
STUDIES = [  # first match wins; the names are the paper's (Section IV-D)
    ("Framework survey", ["standin/main.jsonl", "real/real-main-*.jsonl"]),
    ("Signal fields", ["v2/signals/*"]),
    ("Window sweep", ["standin/sweep-T*", "real/real-sweep-T*"]),
    ("Changed prompts", ["v2/drift-frameworks/*"]),
    ("Mechanisms", MECHANISMS),
    ("Long calls", ["v2/long/L10/*", "v2/long/L30/*", "v2/long/linux/*", "v2/long/real/cohere*"]),
    ("Step kills", ["v2/barriers/*"]),
    ("Seeded bugs", ["v2/mutants/*"]),
    ("Set aside", ["v2/multi/bazaarlink*", "v2/windows/kill/courier-before-flag-fix.jsonl", "v2/long/real/gemini*",
                   "v2/windows/parallel/x8-on-before-spare-fix.jsonl", "agentos-fix/*"]),
    ("Not in the paper", ["real/real-chain.jsonl", "real/real-e2e.jsonl", "real/real-n12.jsonl",
                          "standin/crewai-1.15.2.jsonl", "standin/detect.jsonl"]),
    ("Limits", ["v2/*", "gateway/*", "standin/*", "real/*"]),
]


def study_of(rel):
    for name, pats in STUDIES:
        if any(fnmatch.fnmatch(rel, p) for p in pats):
            return name
    return "?"


def load(rel):
    out = []
    for line in (R / rel).open(encoding="utf-8"):
        if line.strip():
            r = json.loads(line)
            if isinstance(r, dict) and isinstance(r.get("status"), str):
                out.append(r)
    return out


def inflight(r):  # as summary_v2.inflight
    return bool(r["outstanding_at_kill"]) if "outstanding_at_kill" in r else bool(r.get("kill_in_call"))


def arms(rs):
    """A file can hold several conditions: split it by framework and by key setting."""
    split_fw = len({r.get("framework") for r in rs}) > 1
    split_key = len({r.get("keyed") for r in rs}) > 1
    groups = collections.OrderedDict()
    for r in rs:
        tag = []
        if split_fw:
            tag.append(str(r.get("framework")))
        if split_key:
            tag.append("key" if r.get("keyed") else "no key")
        groups.setdefault(", ".join(tag), []).append(r)
    return groups.items()


rows = []
for rel in trialfiles():
    every = load(rel)
    if not every:
        continue
    study = study_of(rel)
    for tag, rs in arms(every):
        status = collections.Counter(r["status"] for r in rs)
        kept = [r for r in rs if r["status"] in KEPT]
        reasons = {k: v for k, v in status.items() if k not in KEPT}
        gap = [r for r in kept if rel.startswith("real/real-main-") and not r.get("max_gap", 0) < r.get("refill", math.inf)]
        slept = [r for r in kept if r.get("run") in SLEPT]
        if gap:
            reasons["quota-gap"] = len(gap)
        if slept:
            reasons["resume-timeout"] = reasons.get("resume-timeout", 0) + len(slept)
        kept = [r for r in kept if r not in gap and r not in slept]
        rows.append(dict(study=study, arm=rel + (f" [{tag}]" if tag else ""), drawn=len(rs), kept=len(kept),
                         failed=sum(r["status"] == "failed" for r in kept),
                         in_flight=sum(inflight(r) for r in kept), reasons=reasons))

order = [s for s, _ in STUDIES]
tot = collections.OrderedDict((s, collections.Counter()) for s in order)
for r in rows:
    t = tot[r["study"]]
    for k in ("drawn", "kept", "failed", "in_flight"):
        t[k] += r[k]
    for k, v in r["reasons"].items():
        t["why:" + k] += v
for s, t in tot.items():
    why = " ".join(f"{k[4:]}={v}" for k, v in sorted(t.items()) if k.startswith("why:"))
    print(f"{s:18} drawn={t['drawn']:5} kept={t['kept']:5} failed={t['failed']:3} in_flight={t['in_flight']:5} {why}")

if len(sys.argv) > 2:
    reasons = sorted({k for r in rows for k in r["reasons"]})
    with open(sys.argv[2], "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["study", "arm", "drawn", "kept", "kept_failed", "kept_in_flight"] + ["redrawn_" + k for k in reasons])
        for r in sorted(rows, key=lambda r: (order.index(r["study"]), r["arm"])):
            w.writerow([r["study"], r["arm"], r["drawn"], r["kept"], r["failed"], r["in_flight"]]
                       + [r["reasons"].get(k, 0) for k in reasons])
