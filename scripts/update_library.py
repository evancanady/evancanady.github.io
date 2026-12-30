#!/usr/bin/env python3
"""Look up the books in _data/library_books.csv and publish the library page.

    python3 scripts/update_library.py             look up, review, publish
    python3 scripts/update_library.py --no-push   stop before publishing

Edit the CSV to change anything. Columns:
    fiction   yes or no
    read      yes, no, or blank for "not marked"
    note      shown publicly with the book
    subject, year, pages, cover_id    filled in only to override Open Library
    cover_id  0 shows a plain title card instead of a cover
    ol_key    e.g. OL468431W, to pin the right book when the match is wrong
              or flagged for checking; pinned books are not flagged again

Each book is looked up once and remembered in scripts/library_cache.json.
"""

import argparse
import csv
import html
import json
import re
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.dont_write_bytecode = True   # keep scripts/ free of __pycache__
from site_publish import REPO, publish

BOOKS = REPO / "_data" / "library_books.csv"
OUTPUT = REPO / "_data" / "library.json"
CACHE = REPO / "scripts" / "library_cache.json"
REVIEW = Path.home() / "Pictures" / "Library" / "review.html"

SEARCH = "https://openlibrary.org/search.json"
FIELDS = ("key,title,author_name,first_publish_year,number_of_pages_median,cover_i,lcc,edition_count,"
          "editions,editions.cover_i,editions.language")
AGENT = "personal-library-catalog/1.0"
PAUSE = 1.1                      # Open Library allows 1 request per second

# Library of Congress class -> group. The longest matching prefix wins.
SUBJECTS = {
    "B": "Philosophy", "BF": "Psychology", "BL": "Religion", "BM": "Religion",
    "BP": "Religion", "BQ": "Religion", "BR": "Religion", "BS": "Religion",
    "BT": "Religion", "BV": "Religion", "BX": "Religion",
    "C": "History & biography", "D": "History & biography",
    "E": "History & biography", "F": "History & biography",
    "G": "Nature & outdoors", "GN": "Science & technology", "GV": "Nature & outdoors",
    "H": "Economics & business", "HM": "Society & politics",
    "HN": "Society & politics", "HQ": "Society & politics",
    "HS": "Society & politics", "HT": "Society & politics",
    "HV": "Society & politics", "HX": "Society & politics",
    "J": "Society & politics", "K": "Society & politics", "L": "Society & politics",
    "M": "Arts", "N": "Arts", "TR": "Arts",
    "P": "Language & literature",
    "Q": "Science & technology", "S": "Nature & outdoors",
    "R": "Health & food", "TX": "Health & food",
    "T": "Science & technology", "U": "War & strategy", "V": "War & strategy",
}


def words(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = re.sub(r"['’]", "", text).replace("&", " and ")
    return [w for w in re.findall(r"\w+", text) if w not in ("the", "a", "an")]


def surnames(author):
    return {words(a)[-1] for a in author.split(",") if words(a)}


# --- Open Library ----------------------------------------------------------

_gate = threading.Lock()
_next_start = 0.0


def wait_turn():
    """Space out request starts by PAUSE, however many are waiting for replies."""
    global _next_start
    with _gate:
        now = time.monotonic()
        start = max(now, _next_start)
        _next_start = start + PAUSE
    time.sleep(start - now)


def search(**params):
    url = SEARCH + "?" + urllib.parse.urlencode({**params, "fields": FIELDS, "limit": 10, "lang": "en"})
    req = urllib.request.Request(url, headers={"User-Agent": AGENT})
    for attempt in range(3):
        wait_turn()
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)["docs"]
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            if attempt == 2:
                raise ConnectionError(f"Open Library is not responding ({e})")
            time.sleep(5 * (attempt + 1))


def score(book, doc):
    """0 to 4: how well a search result fits. 3 or more counts as confident."""
    want, got = words(book["title"]), words(doc.get("title"))
    main = words(re.split(r"[:;]", book["title"])[0])
    if not got:
        return 0
    if got == want or got == main:
        title = 2
    elif got[:len(main)] == main or want[:len(got)] == got:
        title = 1
    else:
        title = 0
    names = {w for a in doc.get("author_name", []) for w in words(a)}
    return title + (2 if surnames(book["author"]) & names else 0)


def english_cover(doc):
    """The best-matching English edition's cover; the default can be any language."""
    for e in doc.get("editions", {}).get("docs", []):
        if e.get("cover_i", 0) > 0 and "eng" in e.get("language", ["eng"]):
            return e["cover_i"]
    return doc.get("cover_i")


def look_up(book):
    if book["ol_key"]:
        docs = search(q=f"key:/works/{book['ol_key']}")
        best, status = (docs[0] if docs else None), "pinned"
    else:
        short = re.split(r"[:;]", book["title"])[0]
        first_author = sorted(surnames(book["author"]))
        docs = search(title=short, author=words(book["author"].split(",")[0])[-1]
                      if first_author else "")
        if not any(score(book, d) >= 3 for d in docs):
            docs += search(q=f"{short} {book['author'].split(',')[0]}")
        docs = [d for d in docs if score(book, d) > 0]
        # Among good matches, the record with the most editions is the real book;
        # stray one-off records often have the tidier title.
        # An exact title counts triple, so a same-author book that merely starts
        # the same way needs far more editions to win.
        docs.sort(key=lambda d: (score(book, d) < 3, not d.get("cover_i"),
                                 -d.get("edition_count", 0) * (3 if score(book, d) == 4 else 1)))
        best = docs[0] if docs else None
        status = "confident" if best and score(book, best) >= 3 else "doubtful"
    if not best:
        return {"status": "not found"}
    # If the main record has no cover, borrow one from another good match
    cover = english_cover(best) or next(
        (english_cover(d) for d in docs if score(book, d) >= 3 and english_cover(d)), None)
    return {
        "status": status,
        "key": best["key"].split("/")[-1],
        "title": best.get("title"),
        "authors": best.get("author_name", [])[:4],
        "year": best.get("first_publish_year"),
        "pages": best.get("number_of_pages_median"),
        "cover": cover,
        "lcc": sorted(set(best.get("lcc", [])))[:12],
    }


# --- Building the page data ------------------------------------------------

def subject_from(lcc):
    votes = Counter()
    for code in lcc:
        letters = re.match(r"[A-Z]*", code).group()
        for n in range(len(letters), 0, -1):
            if letters[:n] in SUBJECTS:
                votes[SUBJECTS[letters[:n]]] += 1
                break
    return min(votes, key=lambda s: (-votes[s], s)) if votes else None


def read_books():
    with BOOKS.open(newline="", encoding="utf-8-sig") as f:
        books = [{k: (v or "").strip() for k, v in row.items() if k} for row in csv.DictReader(f)]
    problems = []
    for b in books:
        name = f"#{b['id']} {b['title']}"
        if not b["id"].isdigit() or not b["title"]:
            problems.append(f"{name}: needs a number and a title")
        if b["read"].lower() not in ("", "yes", "no"):
            problems.append(f"{name}: read should be yes, no or blank, not '{b['read']}'")
        if b["fiction"].lower() not in ("", "yes", "no"):
            problems.append(f"{name}: fiction should be yes or no, not '{b['fiction']}'")
        if b["year"] and not re.fullmatch(r"-?\d{1,4}", b["year"]):
            problems.append(f"{name}: year '{b['year']}' is not a number")
        if b.get("pages") and not re.fullmatch(r"[1-9]\d{0,4}", b["pages"]):
            problems.append(f"{name}: pages '{b['pages']}' is not a number")
        if b["color"] and not re.fullmatch(r"#[0-9a-fA-F]{6}", b["color"]):
            problems.append(f"{name}: color '{b['color']}' is not like #1a2b3c")
        if b["ol_key"] and not re.fullmatch(r"OL\d+W", b["ol_key"]):
            problems.append(f"{name}: ol_key '{b['ol_key']}' is not like OL468431W")
        if b["cover_id"] and not b["cover_id"].isdigit():
            problems.append(f"{name}: cover_id '{b['cover_id']}' is not a number")
    problems += [f"id {i} is used {n} times" for i, n in Counter(b["id"] for b in books).items() if n > 1]
    if problems:
        sys.exit("Fix these rows in _data/library_books.csv first:\n  " + "\n  ".join(problems))
    return books


def cache_key(b):
    return f"{b['title']}|{b['author']}|{b['ol_key']}"


def entry(b, m):
    yes_no = {"yes": True, "no": False}
    return {
        "id": int(b["id"]),
        "title": b["title"],
        "author": b["author"],
        "year": int(b["year"]) if b["year"] else m.get("year"),
        "pages": int(b["pages"]) if b.get("pages") else m.get("pages"),
        "subject": b["subject"] or subject_from(m.get("lcc", [])) or "Other",
        "fiction": yes_no.get(b["fiction"].lower()),
        "read": yes_no.get(b["read"].lower()),
        "note": b["note"],
        "color": b["color"] or None,
        "cover": int(b["cover_id"]) if b["cover_id"] else m.get("cover"),
        "key": m.get("key"),
    }


def write_review(books, cache, entries):
    order = {"not found": 0, "doubtful": 1, "confident": 2, "pinned": 3}
    rows = sorted(zip(books, entries), key=lambda p: (order[cache[cache_key(p[0])]["status"]], p[1]["id"]))
    e = lambda x: html.escape(str(x if x not in (None, "") else "–"))
    cards = []
    for b, x in rows:
        m = cache[cache_key(b)]
        img = (f'<img loading="lazy" src="https://covers.openlibrary.org/b/id/{x["cover"]}-M.jpg" alt="">'
               if x["cover"] else "<i>no cover</i>")
        cards.append(
            f'<div class="{m["status"].split()[0]}"><div class="c">{img}</div><b>#{x["id"]} {e(x["title"])}</b>'
            f'<br>{e(x["author"])}<p>{e(m["status"])} · {e(b["photo"])}<br>Matched: {e(m.get("title"))}'
            f' by {e(", ".join(m.get("authors", [])))}<br>{e(x["year"])} · {e(x["pages"])} pages · {e(x["subject"])}</p></div>')
    REVIEW.parent.mkdir(parents=True, exist_ok=True)
    REVIEW.write_text(
        '<!doctype html><meta charset="utf-8"><title>Library review</title><style>'
        'body{font:14px system-ui;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:16px}'
        'main>div{border:1px solid #ccc;border-radius:6px;padding:10px}.c{height:190px}img{max-height:180px;max-width:100%}'
        'p{color:#555;font-size:12px}.doubtful,.not{border:2px solid #d9480f!important}</style>'
        f'<h1>{len(books)} books to check</h1><p>Orange borders need a look first.</p><main>'
        + "".join(cards) + "</main>", encoding="utf-8")


def save_cache(cache):
    CACHE.write_text(json.dumps(dict(sorted(cache.items())), indent=1, ensure_ascii=False) + "\n",
                     encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Update the library page.")
    ap.add_argument("--no-push", action="store_true", help="stop before publishing")
    args = ap.parse_args()

    books = read_books()
    cache = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else {}
    todo = [b for b in books if cache_key(b) not in cache]
    if todo:
        print(f"Looking up {len(todo)} book(s) on Open Library...", flush=True)
    failed = None
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(look_up, b): b for b in todo}
        for job in as_completed(jobs):
            if job.cancelled():
                continue
            try:
                cache[cache_key(jobs[job])] = job.result()
                save_cache(cache)        # so stopping partway loses nothing
            except ConnectionError as err:
                failed = err
                for other in jobs:
                    other.cancel()
    if failed:
        sys.exit(f"{failed}. Progress is saved; run this again later.")
    save_cache({k: cache[k] for k in {cache_key(b) for b in books}})

    entries = [entry(b, cache[cache_key(b)]) for b in books]
    OUTPUT.write_text(json.dumps(entries, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    write_review(books, cache, entries)

    status = Counter(cache[cache_key(b)]["status"] for b in books)
    print(f"{len(books)} books: " + ", ".join(f"{n} {s}" for s, n in status.most_common()))
    for b, x in zip(books, entries):
        missing = [f for f in ("year", "pages", "cover") if not x[f]]
        if x["subject"] == "Other":
            missing.append("subject")
        if x["fiction"] is None:
            missing.append("fiction yes/no")
        s = cache[cache_key(b)]["status"]
        if s in ("doubtful", "not found") or missing:
            print(f"  #{b['id']} {b['title']}: {s}" + (f", no {', '.join(missing)}" if missing else ""))
    twice = Counter(x["key"] for x in entries if x["key"])
    for b, x in zip(books, entries):
        if twice.get(x["key"], 0) > 1 and not b["ol_key"]:   # volumes can share one, if pinned
            print(f"  #{x['id']} {x['title']}: same Open Library book as another row")
    print(f"Review page: {REVIEW}")
    if not args.no_push:
        publish([BOOKS, CACHE, OUTPUT], f"Update library ({len(books)} books)")


if __name__ == "__main__":
    main()
