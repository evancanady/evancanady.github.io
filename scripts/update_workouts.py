#!/usr/bin/env python3
"""Build _data/workouts.json from the Runestone workout log and publish it.

    python3 scripts/update_workouts.py             export, review, commit, push
    python3 scripts/update_workouts.py --no-push   only write the data file

The log is read, never modified. Session notes and bodyweight are never written
to the output: build() lists every published field explicitly.
"""

import argparse
import contextlib
import importlib.util
import io
import json
import re
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUTPUT = REPO / "_data" / "workouts.json"
LOG_DIR = (Path.home() / "Library/Mobile Documents"
           / "iCloud~dk~simonbs~RunestoneEditor/Documents")
BRANCH = "master"

WINDOW_DAYS = 28       # "current best" = best of this many days
MAX_1RM_REPS = 10      # 1RM estimates get unreliable above this
MAX_REAL_REPS = 30     # x(155) is a weight typed without its @, not 155 reps

MAIN_LIFTS = ["Squat", "Bench press", "Deadlift", "Overhead press",
              "Barbell row", "Pull-ups"]
ADDED_WEIGHT_LIFTS = {"Pull-ups"}   # charted by added weight, not estimated max

# Lowercase log name -> display name. Anything not listed keeps its own name.
ALIASES = {
    "squat": "Squat",
    "bench": "Bench press",
    "bench press": "Bench press",
    "bench press w/pause": "Bench press",
    "deadlift": "Deadlift",
    "ohp": "Overhead press",
    "barbell row": "Barbell row",
    "pull ups": "Pull-ups",
}

# Lowercase log name -> group for the weekly volume chart.
GROUPS = {
    "push": [
        "bench", "bench press", "bench press w/pause", "incline bench press",
        "incline db press", "incline inverted grip press", "arsenal press",
        "ohp", "behind the head ohp", "seated db shoulder press", "dips",
        "pec flys", "lateral raise", "lateral raises", "tricept extension",
        "kettlebell swing-press",
    ],
    "pull": [
        "pull ups", "chinups", "barbell row", "t bar row", "cable row",
        "seated row", "lat pulldowns", "barbell curls", "machine curls",
        "sand bag curls", "forearm curls", "db shrugs", "trap bar shrugs",
        "kettlebell shrugs", "db farmer carry",
    ],
    "legs": [
        "squat", "front squat", "zercher squat", "hack squat", "v squat",
        "v-squat", "leg press", "leg curl", "deadlift", "rdl",
        "standing calf raise",
    ],
}
# Lowercase log names logged per dumbbell; weekly weight counts both.
PER_DUMBBELL = {
    "incline db press", "seated db shoulder press", "db shrugs",
    "db farmer carry", "lateral raise", "lateral raises",
}
GROUP_OF = {name: group for group, names in GROUPS.items() for name in names}


# --- Reading the log -------------------------------------------------------

def load_parser(path):
    """Import workout_import.py without leaving a __pycache__ in iCloud."""
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("workout_import", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules["workout_import"] = module   # dataclasses need this
    spec.loader.exec_module(module)
    return module


def clean_line(line):
    """Rewrite shorthand the parser can't read. Returns the line to parse."""
    if line.lstrip().startswith("#") or re.match(r"\s*(NOTES?|BW):", line, re.I):
        return line
    line = re.sub(r"@\s*bw\b", "@0", line, flags=re.I)
    # "DB farmer carry 3@85" has no reps; x0 is turned back into "no reps" later
    line = re.sub(r"^([^|\d]+\s)(\d+)@([\d.]+)", r"\1\2x0@\3", line)
    if not re.search(r"\d+x\d+", line):
        return line
    line = re.sub(r"(\d+x\d+)\s+@", r"\1@", line)
    if "|" not in line:                                     # missing |
        line = re.sub(r"(\d+x\d+@[\d.]+)\s+(x.*)$", r"\1 | \2", line)
    plan, bar, result = line.partition("|")
    plan = re.sub(r"(\d+x\d+)(?!\d)(?:@(?![\d.])|(?!@))", r"\1@0", plan)
    result = re.sub(r"\b(x+)[a-qs-wyz]+(?=\s|$)", r"\1", result)     # xxxq
    return plan + bar + result


def read_log(log_path, parser):
    """Return ([(date, exercise, reps, weight)], [messages])."""
    messages = []
    cleaned = []
    current = "?"
    for line in log_path.read_text(encoding="utf-8").splitlines():
        d = parser.parse_date(line)
        if d:
            current = d
        new = clean_line(line)
        # Only mention rewrites of lines that hold results, and not plain @bw
        if new != line and re.search(r"\|\s*x", new):
            if new != re.sub(r"@\s*bw\b", "@0", line, flags=re.I):
                messages.append(f"{current}  read '{line.strip()}' as '{new.strip()}'")
        cleaned.append(new)

    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "log.txt"
        copy.write_text("\n".join(cleaned), encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            sessions = parser.parse_log_file(copy)

    for warning in out.getvalue().splitlines():
        # Blank or free-text headers are expected; anything else is worth seeing
        if not re.search(r"skipping: '(NOTES?|BW):", warning, re.I):
            messages.append(warning.strip())

    sets = []
    for session in sessions:
        for s in session.executed_sets:
            reps, weight = s.actual_reps, s.actual_weight
            if reps is not None and reps > MAX_REAL_REPS:
                messages.append(f"{session.date}  {s.exercise} set {s.set_number}: "
                                f"read x({reps}) as {reps} lb x {s.planned_reps}")
                reps, weight = s.planned_reps, float(reps)
            if reps == 0 and not weight:
                messages.append(f"{session.date}  {s.exercise} set {s.set_number}: "
                                "missed set, not counted")
                continue
            sets.append((session.date, s.exercise, reps or None, weight))
    return sets, messages


# --- Turning sets into chart data ------------------------------------------

def tidy(n):
    n = round(n, 1)
    return int(n) if n == int(n) else n


def one_rep_max(weight, reps):
    """Epley estimate; a single is its own max."""
    return weight if reps == 1 else weight * (1 + reps / 30)


def build_lift(name, sets):
    by_day = defaultdict(list)
    for d, exercise, reps, weight in sets:
        if ALIASES.get(exercise.lower()) == name and reps and weight is not None:
            by_day[d].append((weight, reps))

    added = name in ADDED_WEIGHT_LIFTS
    points = []
    for d in sorted(by_day):
        if added:
            best = max(by_day[d])
            value = best[0]
        else:
            usable = [s for s in by_day[d] if s[1] <= MAX_1RM_REPS and s[0] > 0]
            if not usable:
                continue
            best = max(usable, key=lambda s: one_rep_max(*s))
            value = one_rep_max(*best)
        points.append({"date": d, "value": value, "weight": best[0], "reps": best[1]})
    return points


def build(sets):
    """Every published field is named here; notes and bodyweight are not."""
    days = sorted({s[0] for s in sets})
    first, last = days[0], days[-1]
    set_count = Counter(s[0] for s in sets)

    lifts = []
    for name in MAIN_LIFTS:
        points = build_lift(name, sets)
        window = timedelta(days=WINDOW_DAYS)
        start = [p["value"] for p in points if p["date"] < first + window]
        now = [p["value"] for p in points if p["date"] > last - window]
        lifts.append({
            "name": name,
            "metric": "added" if name in ADDED_WEIGHT_LIFTS else "e1rm",
            "start": round(max(start)) if start else None,
            "current": round(max(now)) if now else None,
            "points": [{
                "date": p["date"].isoformat(),
                "value": round(p["value"]),
                "weight": tidy(p["weight"]),
                "reps": p["reps"],
            } for p in points],
        })

    week_sets = defaultdict(Counter)
    week_lb = defaultdict(Counter)      # reps x weight; bodyweight counts as 0
    for d, exercise, reps, weight in sets:
        monday = d - timedelta(days=d.weekday())
        group = GROUP_OF.get(exercise.lower(), "other")
        week_sets[monday][group] += 1
        dumbbells = 2 if exercise.lower() in PER_DUMBBELL else 1
        week_lb[monday][group] += (reps or 0) * (weight or 0) * dumbbells
    weeks = []
    monday = first - timedelta(days=first.weekday())
    while monday <= last:
        weeks.append({
            "week": monday.isoformat(),
            "sets": {g: week_sets[monday][g] for g in (*GROUPS, "other")},
            "lb": {g: round(week_lb[monday][g]) for g in (*GROUPS, "other")},
        })
        monday += timedelta(days=7)

    return {
        "first": first.isoformat(),
        "last": last.isoformat(),
        "sessions": len(days),
        "per_week": round(len(days) / (((last - first).days + 1) / 7), 1),
        "window_days": WINDOW_DAYS,
        "days": [{"date": d.isoformat(), "sets": set_count[d]} for d in days],
        "lifts": lifts,
        "weeks": weeks,
    }


def summarize(old, new):
    print(f"\n{new['sessions']} sessions, {new['first']} to {new['last']}")
    if not old:
        return
    seen = {d["date"] for d in old["days"]}
    added = [d["date"] for d in new["days"] if d["date"] not in seen]
    print("New sessions: " + (", ".join(added) if added else "none"))
    old_best = {l["name"]: max((p["value"] for p in l["points"]), default=0)
                for l in old["lifts"]}
    for lift in new["lifts"]:
        best = max((p["value"] for p in lift["points"]), default=0)
        if best > old_best.get(lift["name"], 0):
            print(f"New best: {lift['name']} {best} lb (was {old_best.get(lift['name'], 0)})")


# --- Publishing ------------------------------------------------------------

def git(*args):
    r = subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"git {args[0]} failed:\n{r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()


def publish(last):
    path = str(OUTPUT.relative_to(REPO))
    if not git("status", "--porcelain", "--", path):
        print("\nNo changes to publish.")
        return
    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    if branch != BRANCH:
        sys.exit(f"\nNot published: on branch '{branch}', expected '{BRANCH}'.")
    git("fetch", "origin", BRANCH)
    behind, ahead = git("rev-list", "--left-right", "--count",
                        f"origin/{BRANCH}...HEAD").split()
    if behind != "0":
        sys.exit("\nNot published: GitHub has newer commits. Pull first, then rerun.")
    if ahead != "0":
        sys.exit(f"\nNot published: {ahead} other unpushed commit(s) would go out too. "
                 "Push those first, then rerun.")
    try:
        answer = input("\nPublish to the live site? [y/N] ")
    except EOFError:
        answer = ""
    if answer.strip().lower() not in ("y", "yes"):
        print("Not published. The data file is updated locally.")
        return
    git("add", "--", path)
    git("commit", "-m", f"Update workout data through {last}", "--", path)
    git("push", "origin", BRANCH)
    print("Pushed. GitHub Pages usually updates within a few minutes.")


def main():
    ap = argparse.ArgumentParser(description="Update the workouts page.")
    ap.add_argument("--no-push", action="store_true", help="only write the data file")
    ap.add_argument("--log", type=Path, default=LOG_DIR / "workouts.txt")
    ap.add_argument("--parser", type=Path, default=LOG_DIR / "workout_import.py")
    args = ap.parse_args()
    for p in (args.log, args.parser):
        if not p.exists():
            sys.exit(f"File not found: {p}")

    sets, messages = read_log(args.log, load_parser(args.parser))
    if not sets:
        sys.exit("No completed sets found in the log; nothing written.")
    future = sorted({s[0] for s in sets if s[0] > date.today()})
    if future:
        sys.exit("Completed sets dated in the future, check the log: "
                 + ", ".join(map(str, future)))
    unknown = sorted({s[1] for s in sets if s[1].lower() not in GROUP_OF})
    if messages:
        print("Check these lines in the log:")
        for m in messages:
            print("  " + m)
    for name in unknown:
        print(f"  '{name}' has no push/pull/legs group (counted as other); "
              "add it to GROUPS in this script")

    old = json.loads(OUTPUT.read_text()) if OUTPUT.exists() else None
    new = build(sets)
    OUTPUT.write_text(json.dumps(new, indent=1) + "\n", encoding="utf-8")
    summarize(old, new)
    print(f"Wrote {OUTPUT.relative_to(REPO)}")
    if not args.no_push:
        publish(new["last"])


if __name__ == "__main__":
    main()
