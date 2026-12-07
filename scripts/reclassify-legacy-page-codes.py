"""Render the reviewed December 2026 PostgreSQL correction to stdout for psql."""
import csv
import hashlib
import json
from pathlib import Path
import sys

review = Path(sys.argv[1]).read_bytes()
source_hash = hashlib.sha256(review).hexdigest()
if source_hash != "0843e07072a97312d572f28ef0d614c3d296ed3b1fec72cf6d5b69051444cbbc":
    raise ValueError("Expected the reviewed production page code migration manifest")
rows = []
for book in json.loads(review)["books"]:
    if not book["prefix"]:
        continue
    fallback = sorted((r for r in book["rows"] if r["method"] == "Keep full title"), key=lambda r: r["number"])
    for index, row in enumerate(fallback, 1):
        if row["tail"] or row["number"] != book["prodHigh"] + index:
            raise ValueError(f"Unexpected original fallback in {book['name']}")
        rows.append((row["id"], book["id"], row["code"], row["number"], book["prefix"], index))
if len(rows) != 238 or len({r[1] for r in rows}) != 12:
    raise ValueError("Unexpected number of fallback pages or notebooks")
batch = hashlib.sha256(json.dumps(sorted(rows)).encode()).hexdigest()
print(r"\set ON_ERROR_STOP on")
print("BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s';")
print("CREATE TEMP TABLE planned (page_id text PRIMARY KEY, book text, old_code text, old_number int, prefix text, ordinal int, UNIQUE(book,ordinal)) ON COMMIT DROP;")
print("COPY planned FROM STDIN WITH (FORMAT csv);")
csv.writer(sys.stdout, lineterminator="\n").writerows(rows)
print(r"\.")
print(r"\set batch " + batch)
print(r"\set original " + source_hash)
print(Path(__file__).with_suffix(".sql").read_text())
