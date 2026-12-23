#!/bin/sh
# Build the fictional resume-import fixtures (add-onboarding-sources D19) in tests/fixtures/sources/:
#   demo-resume.pdf      tectonic, from demo-resume.tex
#   scanned.pdf          tectonic, from scanned.tex (a drawn rectangle, no text layer)
#   demo-resume.docx     zip, from docx/ (the minimal OOXML parts)
#   tracked-changes.docx zip, from docx/ with docx-tracked/word/document.xml (a w:delText "Invented Corp")
#   broken.docx          zip, without word/document.xml
# Idempotent: fixed timestamps and file order, so a rebuild with the same tools gives the same zips.
# Everything is local; nothing here downloads anything except tectonic's own TeX bundle on its
# very first run.
set -eu
cd "$(dirname "$0")/../tests/fixtures/sources"
export SOURCE_DATE_EPOCH=1700000000
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

for doc in demo-resume scanned; do
  tectonic --outdir "$out" "$doc.tex" >/dev/null 2>&1
  cp "$out/$doc.pdf" "$doc.pdf"
done

stamp() { find "$1" -type f -exec touch -t 202001010000 {} +; }
zipit() { # zipit <dir> <out.docx> <parts...>
  dir=$1; dest=$2; shift 2
  rm -f "$dest"
  (cd "$dir" && zip -X -D -q "$OLDPWD/$dest" "$@")
}

stamp docx
zipit docx demo-resume.docx '[Content_Types].xml' _rels/.rels word/document.xml

tracked="$out/tracked"
mkdir -p "$tracked"
cp -R docx/. "$tracked/"
cp docx-tracked/word/document.xml "$tracked/word/document.xml"
stamp "$tracked"
zipit "$tracked" tracked-changes.docx '[Content_Types].xml' _rels/.rels word/document.xml

zipit docx broken.docx '[Content_Types].xml' _rels/.rels

echo "built demo-resume.pdf, scanned.pdf, demo-resume.docx, tracked-changes.docx and broken.docx"
