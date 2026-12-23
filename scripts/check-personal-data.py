#!/usr/bin/env python3
r"""Fail when a tracked file outside data/ names the real person behind this tool.

Test data, docs and goldens use the fictional Jordan Sample profile (tests/fixtures/profile.toml).
The real identifiers (name, email, phone, handles, employer, products) live only in data/, the
user's own workspace. This guard keeps them from leaking back into the rest of the repo. jobs/ is
scanned like any other folder (desktop-oss-release D4): only data/ is excluded.

The identifiers are SHA-256 hashes in data/personal-data-hashes.txt, which stays on the owner's
computer. Without that file only the --extra- hashes are checked, and the result says so. Each line of a tracked text file is read in two views:

  raw    the line lowercased and split into word tokens ([a-z0-9]+)
  split  the line with literal escape sequences (\n \t \r \0 \" \' \\ \u{..} \uXXXX \xXX) and
         URL escapes (%20) turned into spaces and camelCase boundaries (fooBar, HTTPServer) split,
         then lowercased and tokenised the same way (snake_case already splits at "_")

In both views every token, every pair of adjacent tokens ("a b") and every pair glued together
("ab") is hashed and compared against the list. A raw token right after a backslash or a URL
escape is also checked with its first letter removed, so "\\nName" (a doubled backslash, then
n) cannot hide "name".

Phrases (desktop-oss-release D4): every window of 2 and 3 adjacent tokens of both views, joined by
one space, is hashed and compared against the listed phrases, so a pseudonymized copy of real content
(the same metric phrase with the names swapped) is caught even when no single token is guarded.

  scripts/check-personal-data.py                 check every tracked file (git ls-files)
  scripts/check-personal-data.py FILE...         check only these files
  scripts/check-personal-data.py --history       check every blob reachable in git history
                                                 (git rev-list --objects --all, read with
                                                 git cat-file --batch), to re-check a scrub;
                                                 slow on a long history, so not run by cargo test
  scripts/check-personal-data.py --export        also use the list's export- entries
  scripts/check-personal-data.py --repo DIR      the repository to check (default: this one)
  scripts/check-personal-data.py --extra-hash H  also flag a token whose SHA-256 is H (self-test)
  scripts/check-personal-data.py --extra-phrase-hash H
                                                 also flag a 2- or 3-token phrase whose SHA-256
                                                 is H (self-test)

Exits 1 and prints path:line (never the matched text) for each hit; --history prints
blob <short id> path:line, the path being one the blob was committed at.
"""
import hashlib
import os
import re
import subprocess
import sys


# The owner's own list, in the git-ignored data/ folder. It is never committed, hashed or not: a
# phone number or a name can be recovered from its hash by trying them all. One entry per line:
#   token|phrase|export-token|export-phrase  <sha256>  <label>
# A token is lowercase [a-z0-9]+; a phrase is 2 or 3 of them joined by one space. The export-
# entries count only with --export (scripts/export-public.sh), for names the private repository may hold.
LOCAL_LIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "personal-data-hashes.txt")


def local_list(export):
    """(token hashes, phrase hashes) from LOCAL_LIST; both empty when there is no list."""
    tokens, phrases = {}, {}
    if not os.path.isfile(LOCAL_LIST):
        return tokens, phrases
    with open(LOCAL_LIST, encoding="utf-8") as fh:
        for n, line in enumerate(fh, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split(None, 2)
            kind = parts[0].replace("export-", "") if parts else ""
            if len(parts) != 3 or kind not in ("token", "phrase") or not re.fullmatch(r"[0-9a-f]{64}", parts[1]):
                sys.exit(f"check-personal-data: line {n} of data/personal-data-hashes.txt is not readable")
            if parts[0].startswith("export-") and not export:
                continue
            (tokens if kind == "token" else phrases)[parts[1]] = parts[2]
    return tokens, phrases


# The user's own data folder is the only place the real identifiers belong. jobs/ is scanned: it
# is git-ignored except the example, so anything force-added there is checked.
EXCLUDED = ("data/",)
TOKEN = re.compile(r"[a-z0-9]+")
# Literal escapes as written in source text. Longest forms first so "\u{2014}" is one escape.
ESCAPE = re.compile(r"\\u\{[0-9A-Fa-f]*\}|\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}|\\[ntr0\"'\\]|%[0-9A-Fa-f]{2}")
# A raw token that starts right after a backslash or a URL escape.
AFTER_ESCAPE = re.compile(r"(?:\\|%[0-9a-f]{2})([a-z0-9]+)")
CAMEL_LOWER_UPPER = re.compile(r"([a-z0-9])([A-Z])")
CAMEL_ACRONYM = re.compile(r"([A-Z])([A-Z][a-z])")


# The project's own public addresses (repository and website) hold the owner's account name on purpose; nothing else may.
PUBLIC_REPO = re.compile(r"(?<![\w-])(?:prix0007/bullmastiff|prix0007.github.io/bullmastiff)(?![\w-])")


def sha(s):
    return hashlib.sha256(s.encode()).hexdigest()


def split_view(line):
    """The line with escapes as separators and camelCase boundaries split, lowercased."""
    line = ESCAPE.sub(" ", line)
    line = CAMEL_ACRONYM.sub(r"\1 \2", line)
    line = CAMEL_LOWER_UPPER.sub(r"\1 \2", line)
    return line.lower()


def candidates(line):
    cands = set()
    raw = line.lower()
    for view in (raw, split_view(line)):
        toks = TOKEN.findall(view)
        cands.update(toks)
        cands.update(f"{a} {b}" for a, b in zip(toks, toks[1:]))
        cands.update(a + b for a, b in zip(toks, toks[1:]))
    for tok in AFTER_ESCAPE.findall(raw):
        if len(tok) > 1:
            cands.add(tok[1:])
    return cands


def phrase_windows(line):
    """Every 2- and 3-token window of both views, words joined by one space."""
    wins = set()
    for view in (line.lower(), split_view(line)):
        toks = TOKEN.findall(view)
        for size in (2, 3):
            wins.update(" ".join(toks[i:i + size]) for i in range(len(toks) - size + 1))
    return wins


def hits_in(text, hashes, phrases):
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        line = PUBLIC_REPO.sub("OWNER/REPO", line)
        for c in candidates(line):
            label = hashes.get(sha(c))
            if label:
                out.append((n, label))
        if phrases:
            for w in phrase_windows(line):
                label = phrases.get(sha(w))
                if label:
                    out.append((n, f"phrase ({label})"))
    return sorted(set(out))


def history_blobs(repo):
    """Yield (blob id, path, bytes) for every blob reachable from any ref, each blob once.

    `git rev-list --objects --all` lists commits, trees and blobs (a blob with the first path it
    was seen at); `git cat-file --batch` streams each object as "<id> <type> <size>" + content.
    """
    listing = subprocess.check_output(["git", "-C", repo, "rev-list", "--objects", "--all"]).decode("utf-8", "replace")
    paths = {}
    for line in listing.splitlines():
        oid, _, path = line.partition(" ")
        if path and oid not in paths:
            paths[oid] = path
    if not paths:
        return
    proc = subprocess.Popen(["git", "-C", repo, "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    # cat-file answers in order; write the ids in chunks and read each chunk's answers before the
    # next, so neither pipe fills up on a long history.
    ids = list(paths)
    out = proc.stdout
    pending = 0
    for n, oid in enumerate(ids):
        proc.stdin.write(oid.encode() + b"\n")
        pending += 1
        if pending == 256 or n == len(ids) - 1:
            proc.stdin.flush()
            for _ in range(pending):
                header = out.readline().decode().split()
                if len(header) < 3:
                    continue  # "<id> missing"
                got, kind, size = header[0], header[1], int(header[2])
                body = out.read(size)
                out.read(1)  # the newline after the content
                if kind == "blob":
                    yield got, paths.get(got, "?"), body
            pending = 0
    proc.stdin.close()
    proc.wait()


def check_history(repo, hashes, phrases):
    found = 0
    blobs = 0
    for oid, path, raw in history_blobs(repo):
        if path.startswith(EXCLUDED):
            continue  # the user's own data folder (git-ignored; never expected here)
        blobs += 1
        if b"\0" in raw:
            continue  # binary
        for n, label in hits_in(raw.decode("utf-8", "ignore"), hashes, phrases):
            print(f"blob {oid[:12]} {path}:{n}: real personal identifier ({label})")
            found += 1
    if found:
        print(f"check-personal-data: {found} hit(s) in git history; rewrite the history to remove them (see README)", file=sys.stderr)
        return 1
    print(f"check-personal-data: ok ({blobs} blobs in history)")
    return 0


def main(argv):
    hashes, phrases = local_list("--export" in argv)
    argv = [a for a in argv if a != "--export"]
    if not hashes and not phrases:
        print("check-personal-data: no data/personal-data-hashes.txt here, so your own details are not checked")
    files = []
    history = False
    repo = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    i = 0
    while i < len(argv):
        if argv[i] == "--extra-phrase-hash":
            phrases[argv[i + 1].lower()] = "extra"
            i += 2
        elif argv[i] == "--extra-hash":
            hashes[argv[i + 1].lower()] = "extra"
            i += 2
        elif argv[i] == "--repo":
            repo = argv[i + 1]
            i += 2
        elif argv[i] == "--history":
            history = True
            i += 1
        else:
            files.append(argv[i])
            i += 1
    if history:
        return check_history(os.path.abspath(repo), hashes, phrases)
    if not files:
        os.chdir(repo)
        files = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
        files = [f for f in files if f and not f.startswith(EXCLUDED)]
    found = 0
    for f in files:
        if not os.path.isfile(f) or os.path.islink(f):
            continue
        with open(f, "rb") as fh:
            raw = fh.read()
        if b"\0" in raw:
            continue  # binary (images, fonts): no text tokens to check
        for n, label in hits_in(raw.decode("utf-8", "ignore"), hashes, phrases):
            print(f"{f}:{n}: real personal identifier ({label})")
            found += 1
    if found:
        print(f"check-personal-data: {found} hit(s); use the fictional profile instead (see tests/fixtures/profile.toml)", file=sys.stderr)
        return 1
    print(f"check-personal-data: ok ({len(files)} files)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
