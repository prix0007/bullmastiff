#!/usr/bin/env bash
# Exports the tracked files of a sanitized commit into a NEW folder for the public repository
# (desktop-oss-release D1 steps 2-3; the whole checklist is docs/desktop/PUBLISHING.md).
#
#   scripts/export-public.sh --dest DIR [--repo DIR] [--ref REF] [-- GUARD-ARGS...]
#
#   --dest DIR   the new folder; it must not exist yet and must be outside the repository
#   --repo DIR   the private repository (default: this one)
#   --ref REF    the commit to export (default: HEAD; normally the release-sanitize branch)
#   -- ...       extra arguments for scripts/check-personal-data.py (its self-tests use --extra-hash)
#
# What it does, in order, and nothing else:
#   1. `git archive REF` into a staging folder (only tracked files leave; never data/ or untracked
#      files);
#   2. runs the personal-data guard over every exported file, and gitleaks when it is installed;
#      any hit stops here and nothing is written to DIR;
#   3. moves the files to DIR and runs `git init -b main` there: an empty repository with no
#      commit and no remote.
#
# It never creates a commit, a remote or a GitHub repository, and never uploads anything. The
# owner does those steps by hand under the public identity (PUBLISHING.md steps 4-7).
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest=""
ref="HEAD"
guard_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) dest="$2"; shift 2 ;;
    --repo) repo="$(cd "$2" && pwd)"; shift 2 ;;
    --ref) ref="$2"; shift 2 ;;
    --) shift; guard_args=("$@"); break ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "export-public: unknown argument $1 (see --help)" >&2; exit 2 ;;
  esac
done

if [ -z "$dest" ]; then
  echo "export-public: --dest DIR is required" >&2
  exit 2
fi
if [ -e "$dest" ]; then
  echo "export-public: $dest already exists; choose a new folder" >&2
  exit 1
fi
dest_parent="$(cd "$(dirname "$dest")" && pwd)"
dest="$dest_parent/$(basename "$dest")"
case "$dest/" in
  "$repo"/*) echo "export-public: $dest is inside the repository; choose a folder outside it" >&2; exit 1 ;;
esac

if [ ! -f "$repo/data/personal-data-hashes.txt" ] && [ ${#guard_args[@]} -eq 0 ]; then
  echo "export-public: data/personal-data-hashes.txt is missing, so your details can't be checked; nothing was exported" >&2
  exit 1
fi

guard="$repo/scripts/check-personal-data.py"
if [ ! -f "$guard" ]; then
  echo "export-public: $guard is missing" >&2
  exit 1
fi

staging="$(mktemp -d "$dest_parent/.export-public.XXXXXX")"
trap 'rm -rf "$staging"' EXIT

echo "export-public: archiving $ref from $repo"
git -C "$repo" archive --format=tar "$ref" | tar -x -C "$staging"

if [ -e "$staging/data" ]; then
  echo "export-public: data/ is tracked at $ref; remove it from git before exporting" >&2
  exit 1
fi

echo "export-public: running the personal-data guard over the exported files"
files=()
while IFS= read -r -d '' f; do
  files+=("${f#./}")
done < <(cd "$staging" && find . -type f -print0)
if ! (cd "$staging" && python3 "$guard" --export "${guard_args[@]+"${guard_args[@]}"}" "${files[@]}"); then
  echo "export-public: the guard found personal data; nothing was exported" >&2
  exit 1
fi

if command -v gitleaks >/dev/null 2>&1; then
  echo "export-public: running gitleaks over the exported files"
  if ! gitleaks dir --no-banner --redact "$staging"; then
    echo "export-public: gitleaks found a possible secret; nothing was exported" >&2
    exit 1
  fi
else
  echo "export-public: gitleaks is not installed; run it in step 6 of docs/desktop/PUBLISHING.md"
fi

mv "$staging" "$dest"
trap - EXIT
git -C "$dest" init -q -b main
echo "export-public: exported ${#files[@]} files to $dest (a new repository: no commit, no remote)"
echo "export-public: next, follow docs/desktop/PUBLISHING.md from step 4 (public identity, one commit, re-audit)"
