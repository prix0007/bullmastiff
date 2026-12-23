## PDF text: Pdfium and pdftotext (Poppler)

The ATS report and resume import read the text layer of a PDF through one of two readers
(Settings, Privacy & data, Local tools, PDF text reader):

- **Pdfium**, Google's PDF library from the Chromium project, licensed under the BSD 3-Clause
  License and the Apache License 2.0. The app loads a prebuilt `libpdfium` from bblanchon/pdfium-binaries
  (build scripts under the MIT License), pinned by checksum in `desktop/pdfium.lock`. Its license
  files travel with the library. The Rust binding `pdfium-render` (MIT or Apache-2.0) is listed
  with the Rust crates.
- **pdftotext** from Poppler, when it is installed on this computer (for example with Homebrew). The
  app runs it as a separate program and never bundles it. Poppler is licensed under the GNU General
  Public License, version 2 or later; its source is at https://poppler.freedesktop.org.
