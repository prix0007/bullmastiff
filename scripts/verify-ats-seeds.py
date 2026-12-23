#!/usr/bin/env python3
"""Verify company ATS job-board slugs against the public board APIs (dev script).

Used to build and re-check the starter list `resources/companies.toml` (job-index phase A). Stdlib only (Python 3.9+); re-check mode reads the simple TOML this script writes.

    python3 scripts/verify-ats-seeds.py --in scripts/ats-seed-candidates.txt --out seed.toml
    python3 scripts/verify-ats-seeds.py --in resources/companies.toml --out recheck.toml
    python3 scripts/verify-ats-seeds.py --in resources/companies.toml --ats smartrecruiters --out sr-recheck.toml

    python3 scripts/verify-ats-seeds.py --in scripts/ats-seed-candidates.txt --ats smartrecruiters --out sr.toml

Input: either the pipe-delimited candidates file (`name | ats | slug[,slug2] | category | region note`,
`ats` may be `?` to probe the four list ATSs) or a seed TOML with `[[company]]` tables (re-check mode).
`--ats X` keeps only the candidates guessed on X and probes X alone (SmartRecruiters candidates are
only ever probed this way: its API answers every identifier, so a guess is checked by its name).

Politeness: one request at a time per ATS host, at least HOST_INTERVAL seconds apart (Lever's
robots.txt asks for a 1 s crawl delay), a generic User-Agent, no cookies, nothing about the user.
Only the slug and counts are kept: no job content is written anywhere.

A company is kept when its board returns JSON with at least one job AND at least one job is in
India or remote (so a US-only board is dropped), unless its category is india-* (kept on any job).

SmartRecruiters (`api.smartrecruiters.com/v1/companies/{id}/postings`) answers any identifier with
`totalFound: 0`, so a board counts only with jobs AND a company name (`content[].company.name`) that
is the candidate's name, give or take a legal suffix (Inc, Ltd, Pvt, Private Limited, Technologies,
India, Group): a generic identifier owned by another company is dropped. Its canonical identifier
(`company.identifier`) is kept as the slug. Boards with more than SR_MAX_JOBS jobs are not kept (the
app pages 100 at a time; a giant global board would cost dozens of requests per refresh).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

UA = "resume-hud/0.1 (local job search tool; feed reader)"
HOST_INTERVAL = 1.05
TIMEOUT = 25
ATS_ORDER = ["greenhouse", "lever", "ashby", "workable"]
ALL_ATS = ATS_ORDER + ["smartrecruiters"]
SR_MAX_JOBS = 1000
INDIA = re.compile(r"\b(india|bengaluru|bangalore|mumbai|pune|hyderabad|chennai|gurgaon|gurugram|noida|delhi|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh|coimbatore|thiruvananthapuram|trivandrum|mysore|mysuru)\b", re.I)
REMOTE = re.compile(r"\b(remote|anywhere|worldwide|distributed|global)\b", re.I)
FRONTEND = re.compile(r"front[\s-]?end|\bui\b|react|web engineer|web developer|full[\s-]?stack|javascript|typescript", re.I)

_locks = {a: threading.Lock() for a in ALL_ATS}
_last = {a: 0.0 for a in ALL_ATS}


def url_for(ats: str, slug: str) -> str:
    return {
        "greenhouse": f"https://boards-api.greenhouse.io/v1/boards/{slug}/jobs",
        "lever": f"https://api.lever.co/v0/postings/{slug}?mode=json",
        "ashby": f"https://api.ashbyhq.com/posting-api/job-board/{slug}",
        "workable": f"https://apply.workable.com/api/v1/widget/accounts/{slug}",
        "smartrecruiters": f"https://api.smartrecruiters.com/v1/companies/{slug}/postings?limit=100",
    }[ats]


def get(ats: str, slug: str):
    with _locks[ats]:
        wait = _last[ats] + HOST_INTERVAL - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        try:
            req = urllib.request.Request(url_for(ats, slug), headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                body = r.read(20_000_000)
            return json.loads(body)
        except (urllib.error.URLError, TimeoutError, ValueError, ConnectionError):
            return None
        finally:
            _last[ats] = time.monotonic()


def jobs_of(ats: str, data) -> list[tuple[str, str, bool]]:
    """(title, location text, remote flag) per job; nothing else is read."""
    out = []
    if ats == "greenhouse" and isinstance(data, dict):
        for j in data.get("jobs") or []:
            out.append((j.get("title") or "", (j.get("location") or {}).get("name") or "", False))
    elif ats == "lever" and isinstance(data, list):
        for j in data:
            c = j.get("categories") or {}
            loc = " / ".join([c.get("location") or ""] + list(c.get("allLocations") or []) + [j.get("country") or ""])
            out.append((j.get("text") or "", loc, j.get("workplaceType") == "remote"))
    elif ats == "ashby" and isinstance(data, dict):
        for j in data.get("jobs") or []:
            if j.get("isListed") is False:
                continue
            sec = " / ".join((s or {}).get("location") or "" for s in j.get("secondaryLocations") or [])
            addr = ((j.get("address") or {}).get("postalAddress") or {}).get("addressCountry") or ""
            out.append((j.get("title") or "", f"{j.get('location') or ''} / {sec} / {addr}", bool(j.get("isRemote"))))
    elif ats == "workable" and isinstance(data, dict):
        for j in data.get("jobs") or []:
            locs = " / ".join(f"{l.get('city') or ''} {l.get('country') or ''}" for l in j.get("locations") or [])
            out.append((j.get("title") or "", f"{j.get('city') or ''} {j.get('country') or ''} / {locs}", bool(j.get("telecommuting"))))
    elif ats == "smartrecruiters" and isinstance(data, dict):
        for j in data.get("content") or []:
            loc = j.get("location") or {}
            country = "India" if (loc.get("country") or "").lower() == "in" else (loc.get("country") or "")
            out.append((j.get("name") or "", f"{loc.get('fullLocation') or ''} / {loc.get('city') or ''} / {country}", bool(loc.get("remote"))))
    return out


def board_name(ats: str, data) -> str:
    """The company name the board reports (Greenhouse jobs, Workable account), when it has one."""
    if ats == "greenhouse":
        return next((j.get("company_name") or "" for j in data.get("jobs") or [] if j.get("company_name")), "")
    if ats == "workable":
        return data.get("name") or ""
    if ats == "smartrecruiters":
        return next(((j.get("company") or {}).get("name") or "" for j in data.get("content") or [] if (j.get("company") or {}).get("name")), "")
    return ""


def sr_identifier(data) -> str:
    """SmartRecruiters' canonical company identifier (its case), from the first posting."""
    return next(((j.get("company") or {}).get("identifier") or "" for j in data.get("content") or [] if (j.get("company") or {}).get("identifier")), "")


LEGAL = {"inc", "ltd", "limited", "pvt", "private", "llc", "llp", "plc", "gmbh", "technologies", "technology", "india", "group", "co", "corp", "corporation", "solutions", "services", "software", "the"}


def _core(s: str) -> str:
    return " ".join(t for t in re.split(r"[^a-z0-9]+", s.lower()) if t and t not in LEGAL)


def strict_same_company(candidate: str, board: str) -> bool:
    """The board's company is the candidate, give or take a legal suffix ("SWIGGY" = "Swiggy",
    "Freshworks Inc." = "Freshworks"); "Ola" is not "Ola Electric" and "Zeta" is not "Zenith Global"."""
    a, b = _core(candidate), _core(board)
    return bool(a) and (a == b or a.replace(" ", "") == b.replace(" ", ""))


GENERIC = {"labs", "lab", "inc", "the", "foundation", "network", "finance", "money", "digital", "global", "technologies", "tech", "app", "protocol", "brands", "trading", "data", "security"}


def name_in_postings(candidate: str, ats: str, data) -> bool:
    """The candidate's distinctive name appears in some posting's description (read, never kept)."""
    toks = [t for t in re.split(r"[^a-z0-9.]+", candidate.lower()) if t and t not in GENERIC and len(t) >= 2]
    if not toks:
        return False
    jobs = data if isinstance(data, list) else (data.get("jobs") or [])
    pat = re.compile(r"\b" + re.escape(toks[0]) + r"\b", re.I)
    for j in jobs[:15]:
        text = " ".join(str(j.get(k) or "") for k in ("descriptionPlain", "additionalPlain", "openingPlain", "descriptionBodyPlain", "description"))
        if pat.search(text):
            return True
    return False


def _tokens(s: str) -> set[str]:
    return {t for t in re.split(r"[^a-z0-9]+", s.lower()) if len(t) >= 3} | {re.sub(r"[^a-z0-9]", "", s.lower())}


def same_company(candidate: str, board: str) -> bool:
    a, b = _tokens(candidate), _tokens(board)
    return bool(a & b) or any(x in y or y in x for x in a for y in b if len(x) >= 4 and len(y) >= 4)


def variants(name: str, slugs: list[str]) -> list[str]:
    base = name.lower()
    extra = [re.sub(r"[^a-z0-9]", "", base), re.sub(r"[^a-z0-9]+", "-", base).strip("-")]
    seen, out = set(), []
    for s in slugs + extra:
        if s and s not in seen:
            seen.add(s)
            out.append(s)
    return out[:3]


def verify(c: dict) -> Optional[dict]:
    ats_list = [c["ats"]] if c["ats"] in ALL_ATS else []
    if not c.get("strict") and not c.get("only"):
        ats_list += [a for a in ATS_ORDER if a not in ats_list]
    slugs = c["slugs"] if c.get("strict") else variants(c["name"], c["slugs"])
    if c["ats"] == "smartrecruiters" and not c.get("strict"):
        slugs = [x for x in slugs if "-" not in x][:2]
    for ats in ats_list:
        for slug in slugs if ats == ats_list[0] else slugs[:2]:
            data = get(ats, slug)
            if data is None:
                continue
            jobs = jobs_of(ats, data)
            if not jobs:
                continue
            india = sum(1 for _, loc, _ in jobs if INDIA.search(loc))
            remote = sum(1 for _, loc, r in jobs if r or REMOTE.search(loc))
            fe = sum(1 for t, _, _ in jobs if FRONTEND.search(t))
            board = board_name(ats, data)
            if ats == "smartrecruiters":
                if not strict_same_company(c["name"], board):
                    continue  # another company (or a generic identifier)
                total = data.get("totalFound") or len(jobs)
                keep = (india > 0 or remote > 0 or c["category"].startswith("india")) and total <= SR_MAX_JOBS
                return {**c, "ats": ats, "slug": sr_identifier(data) or slug, "board": board, "jobs": total, "india": india, "remote": remote, "frontend": fe, "keep": keep}
            if board and not same_company(c["name"], board):
                continue  # a different company owns this slug
            if not board and not name_in_postings(c["name"], ats, data):
                continue  # Lever and Ashby name no company: its name must appear in a posting's text
            keep = india > 0 or remote > 0 or c["category"].startswith("india")
            return {**c, "ats": ats, "slug": slug, "board": board, "jobs": len(jobs), "india": india, "remote": remote, "frontend": fe, "keep": keep}
    return None


def read_input(path: str) -> list[dict]:
    if path.endswith(".toml"):
        entries, cur = [], None
        for raw in open(path, encoding="utf-8"):
            line = raw.strip()
            if line == "[[company]]":
                cur = {}
                entries.append(cur)
            elif cur is not None and " = " in line and not line.startswith("#"):
                k, v = line.split(" = ", 1)
                cur[k] = json.loads(v) if v.startswith('"') else v
        return [{"name": e["name"], "ats": e["ats"], "slugs": [e["slug"]], "category": e["category"], "region": e.get("region", ""), "strict": True} for e in entries]
    out = []
    for raw in open(path, encoding="utf-8"):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) != 5:
            print(f"skip malformed: {line}", file=sys.stderr)
            continue
        name, ats, slugs, cat, region = parts
        out.append({"name": name, "ats": ats, "slugs": [s.strip() for s in slugs.split(",") if s.strip()], "category": cat, "region": region})
    return out


def q(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--date", default=time.strftime("%Y-%m-%d"))
    ap.add_argument("--report", help="also write a TSV of every candidate's outcome")
    ap.add_argument("--ats", choices=ALL_ATS, help="only the candidates guessed on this ATS, probed on it alone")
    a = ap.parse_args()
    cands = read_input(a.inp)
    if a.ats:
        cands = [{**c, "only": True} for c in cands if c["ats"] == a.ats]
    else:
        # SmartRecruiters candidates need --ats smartrecruiters (its API answers every identifier).
        cands = [c for c in cands if c["ats"] != "smartrecruiters" or c.get("strict")]
    # One worker per ATS: at most one in-flight request per ATS host (the per-host lock), so this is
    # sequential per host and only overlaps across different hosts.
    with ThreadPoolExecutor(max_workers=len(ALL_ATS)) as ex:
        results = list(ex.map(verify, cands))
    kept, seen = [], set()
    rows = []
    for c, r in zip(cands, results):
        if r is None:
            rows.append(f"{c['name']}\t-\t-\tnot found")
            continue
        rows.append(f"{c['name']}\t{r['ats']}\t{r['slug']}\tboard={r['board']!r} jobs={r['jobs']} india={r['india']} remote={r['remote']} fe={r['frontend']} keep={r['keep']}")
        key = (r["ats"], r["slug"])
        if r["keep"] and key not in seen:
            seen.add(key)
            kept.append(r)
    kept.sort(key=lambda r: (r["category"], r["name"].lower()))
    with open(a.out, "w", encoding="utf-8") as f:
        f.write("# Verified company job boards for the job index (openspec change job-index).\n")
        f.write(f"# Generated by scripts/verify-ats-seeds.py; every entry returned JSON with jobs on {a.date}.\n")
        f.write("# jobs/india/remote/frontend are counts seen at verification (titles and locations only; no job content kept).\n\n")
        for r in kept:
            f.write("[[company]]\n")
            f.write(f"name = {q(r['name'])}\nats = {q(r['ats'])}\nslug = {q(r['slug'])}\ncategory = {q(r['category'])}\nregion = {q(r['region'])}\n")
            f.write(f"verified_on = {a.date}\njobs_seen = {r['jobs']}\nindia_jobs = {r['india']}\nremote_jobs = {r['remote']}\nfrontend_jobs = {r['frontend']}\n\n")
    if a.report:
        with open(a.report, "w", encoding="utf-8") as f:
            f.write("\n".join(rows) + "\n")
    print(f"candidates={len(cands)} found={sum(r is not None for r in results)} kept={len(kept)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
