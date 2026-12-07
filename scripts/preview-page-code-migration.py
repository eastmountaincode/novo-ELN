"""Build the read-only Novo migration preview from a notebook metadata snapshot."""
import argparse
import csv
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

# Infer only recognizable experiment identifiers. An explicitly configured prefix is literal.
CANDIDATE = re.compile(
    r"^([a-z][a-z0-9]*(?:[ _-]+[a-z0-9]+){0,3}?[-_ ]*"
    r"(?:experiments?|expt|exp|clon|protexpress|protexp))(?=\s*[-:]?\s*\d)", re.I | re.ASCII)
POSITION = re.compile(r"([1-9][0-9]*)([A-Z]{0,3})([0-9]*)", re.I | re.ASCII)
MAX_POSITION = 2147483646


def title_position(title, prefix):
    if not prefix:
        return None
    start = re.match(r"^\s*" + re.escape(prefix) + r"\s*", title, re.I | re.ASCII)
    if not start:
        return None
    match = POSITION.match(title, start.end())
    if not match:
        return None
    number, letters, revision = match.groups()
    if len(number) > 10 or int(number) > MAX_POSITION:
        return None
    if revision and (not letters or revision.startswith("0") or len(revision) > 10 or int(revision) > MAX_POSITION):
        return None
    tail = title[match.end():]
    if tail and not (tail[0].isspace() or tail[0] in ":;.,(/_-–—"):
        return None
    # A compound identifier such as 4+5 or 43-2 must stay in the original title.
    if re.match(r"^\s*[-+/.&,–—]\s*\d|^[./-][a-z0-9](?:\b|\d)", tail, re.I | re.ASCII):
        return None
    return int(number), letters.upper() + revision, title[start.start():match.end()].strip(), tail.lstrip(" \t\r\n:;._-–—")


def infer_prefix(titles):
    spellings = defaultdict(Counter)
    numbers = defaultdict(set)
    for title in titles:
        match = CANDIDATE.match(title.lstrip())
        if not match:
            continue
        # Keep the actual punctuation between the prefix and number if present.
        rest = title.lstrip()[match.end():]
        delimiter = re.match(r"\s*[-:]\s*", rest)
        prefix = match[1] + (delimiter[0].rstrip() if delimiter else "")
        result = title_position(title, prefix)
        if result:
            key = prefix.casefold()
            spellings[key][prefix] += 1
            numbers[key].add(result[0])
    for key, counts in spellings.items():
        if sum(counts.values()) * 2 > len(titles) and len(numbers[key]) >= 2:
            return sorted(counts, key=lambda text: (-counts[text], text))[0]
    return ""


def lettered_part(part, revision):
    letters = ""
    while part:
        part, remainder = divmod(part - 1, 26)
        letters = chr(65 + remainder) + letters
    return letters + (str(revision) if revision else "")


def preview(data, production, activity):
    page_groups = defaultdict(list)
    for page in data["pages"]:
        page_groups[page["notebook_id"]].append(page)
    defaults = {s["notebook_id"]: s for s in data["series"] if s["is_default"]}
    assigned = {c["page_id"]: c for c in data["codes"] if c["page_id"]}
    history = {event["page_id"]: json.loads(event["metadata_json"]) for event in data["assigned"]}
    high = defaultdict(int)
    reserved = defaultdict(set)
    for family in data["families"]:
        key = family["series_id"]
        high[key] = max(high[key], family["number"])
    for entry in data["codes"]:
        key = entry["series_id"]
        high[key] = max(high[key], entry["number"])
        if not entry["page_id"]:
            reserved[entry["issuing_notebook_id"]].add(entry["code"].casefold())

    books = []
    for book in data["books"]:
        bid = book["id"]
        pages = sorted(page_groups[bid], key=lambda p: (p["created_at"], p["id"]))
        series = defaults[bid]
        template = book["page_title_template"] or ""
        template_prefix = template.partition("{number}")[0] if book["page_title_template_enabled"] and template.count("{number}") == 1 else ""
        originals = [history.get(p["id"], {}).get("oldTitle") or p["title"] for p in pages]
        if series["prefix"] or series["last_number"] or high[series["id"]]:
            prefix = series["prefix"]
            # A notebook can have an established new display prefix and an older title template.
            source = (template_prefix or prefix) if prefix else ""
            basis = "Configured notebook prefix" if prefix else "Configured numeric series"
        elif template_prefix:
            prefix = source = template_prefix
            basis = "Saved title template"
        else:
            prefix = source = infer_prefix(originals)
            basis = "Majority of titles" if prefix else "Numbers only"
        production_high = max((g["high"] for g in production["groups"] if g["notebook_id"] == bid and g["stem"]
                               and g["stem"].strip().casefold() in {source.strip().casefold(), prefix.strip().casefold()}), default=0)
        largest = max(series["last_number"], high[series["id"]], production_high)
        rows = []
        for p, original in zip(pages, originals):
            pid, title = p["id"], p["title"]
            existing = assigned.get(pid)
            row = dict(id=pid, book=bid, title=title, oldTitle=original, subject=title, created=p["created_at"],
                       protection="Signed" if p["signed"] else "Locked" if p["locked"] else "Editable",
                       current="", source="", code="", number=0, tail="", issues=[], method="Keep full title")
            rows.append(row)
            if existing:
                if existing["issuing_notebook_id"] != bid:
                    # Preserve the issuing notebook's allocation when viewing a moved page.
                    row["issues"].append("Page code issued in another notebook")
                head = p["title_head"]
                if head and title.startswith(head):
                    row["subject"] = title[len(head):]
                row.update(code=existing["code"], current=existing["code"], number=existing["number"],
                           tail=lettered_part(existing["part"], existing["revision"]), method="Keep assigned page code",
                           source=history.get(pid, {}).get("pageCode") or existing["code"])
                largest = max(largest, existing["number"])
                continue
            result = title_position(title, source)
            if result:
                number, tail, token, subject = result
                largest = max(largest, number)
                code = prefix + str(number) + tail
                if code.casefold() not in reserved[bid]:
                    row.update(number=number, tail=tail, subject=subject, code=code, source=token, method="Extract matching page code")
        # Number all unmatched notes chronologically, after reserving every matched and issued number.
        for row in rows:
            if not row["code"]:
                largest += 1
                if largest > MAX_POSITION:
                    raise ValueError("Notebook has exhausted its page numbers: " + bid)
                row.update(number=largest, code=prefix + str(largest))
        counts = Counter(r["code"].casefold() for r in rows)
        for row in rows:
            if counts[row["code"].casefold()] > 1:
                if row["method"] == "Keep full title":
                    raise ValueError("New page code collision: " + row["code"])
                row["issues"].append("Duplicate page code")
            if row["method"] == "Keep full title":
                assert row["subject"] == row["title"] and row["code"] == prefix + str(row["number"])
        evidence = activity.get(bid, {})
        notes = ["Titles use " + source + " and the configured page code prefix is " + prefix] if source != prefix else []
        books.append(dict(id=bid, name=book["name"], prefix=prefix, historic=source, prefixBasis=basis, notes=notes,
                          devPrefix=series["prefix"], prodHigh=production_high, activity=evidence.get("2026 activity evidence","Dev only"),
                          active=evidence.get("2026 activity evidence") == "Logged content activity", rows=rows,
                          review=sum(bool(r["issues"]) for r in rows), dup=sum(count>1 for count in counts.values())))
    books.sort(key=lambda b: (not b["active"], b["name"].casefold(), b["id"]))
    return dict(asOf=data["snapshot"], productionAsOf=production.get("snapshot"), books=books)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--production-ranges", type=Path, help="Read-only high-water marks for a Dev rehearsal")
    parser.add_argument("--activity", type=Path, help="Optional notebook activity TSV for display order")
    args = parser.parse_args()
    activity = {}
    if args.activity:
        with args.activity.open() as f:
            activity = {r["Production notebook link"].split("=")[-1]: r for r in csv.DictReader(f, delimiter="\t")}
    production = json.loads(args.production_ranges.read_text()) if args.production_ranges else {"groups":[]}
    result = preview(json.loads(args.snapshot.read_text()), production, activity)
    args.output.write_text(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
