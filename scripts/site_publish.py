"""Commit and push generated data files, after checking it is safe to do so."""

import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BRANCH = "master"


def git(*args):
    r = subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"git {args[0]} failed:\n{r.stderr.strip() or r.stdout.strip()}")
    return r.stdout.strip()


def publish(files, message):
    """Ask, then commit only these files and push them."""
    paths = [str(f.relative_to(REPO)) for f in files]
    if not git("status", "--porcelain", "--", *paths):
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
        print("Not published. The data is updated locally.")
        return
    git("add", "--", *paths)
    git("commit", "-m", message, "--", *paths)
    git("push", "origin", BRANCH)
    print("Pushed. GitHub Pages usually updates within a few minutes.")
