// Writes frontend/LICENSES.md: every package shipped in frontend/dist (the production dependency
// tree), the vendored Motion build and the Bootstrap Icons copied from Shoelace, each with its full
// license text (desktop-oss-release D7). scripts/notices.sh folds this file into
// THIRD_PARTY_NOTICES.md. Run after a dependency change: `npm run licenses` (needs `npm ci`).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');

/** Standard texts for a package that ships no license file (its copyright line comes from package.json). */
const TEMPLATES = {
  MIT: (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  'BSD-3-Clause': (holder) => `BSD 3-Clause License

Copyright (c) ${holder}

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
};

function author(pkg) {
  const a = pkg.author;
  const name = typeof a === 'string' ? a.replace(/\s*[<(].*$/, '') : a?.name;
  return name || `the ${pkg.name} authors`;
}

function licenseText(dir, pkg) {
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  if (file) return { text: readFileSync(join(dir, file), 'utf8').trim(), from: `${pkg.name}/${file}` };
  const make = TEMPLATES[pkg.license];
  if (!make) throw new Error(`${pkg.name}: no license file and no template for ${pkg.license}`);
  return { text: make(author(pkg)), from: `the standard ${pkg.license} text (the package ships none)` };
}

// The production tree from the lockfile: every installed package not marked dev-only.
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const dirs = Object.entries(lock.packages)
  .filter(([path, meta]) => path.startsWith('node_modules/') && !meta.dev && !meta.optional)
  .map(([path]) => join(root, path));
const entries = [];
for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (pkg.name.startsWith('@types/')) continue; // type declarations only: nothing ships
  entries.push({ name: pkg.name, version: pkg.version, license: pkg.license, ...licenseText(dir, pkg) });
}

const motion = join(root, 'src/shell/vendor/motion.LICENSE.md');
if (existsSync(motion)) {
  entries.push({ name: 'Motion (vendored UMD build, src/shell/vendor/motion.min.js)', version: '11.18.2', license: 'MIT', text: readFileSync(motion, 'utf8').trim(), from: relative(root, motion) });
}
entries.push({
  name: 'Bootstrap Icons (bundled with Shoelace, copied by scripts/icons.mjs)',
  version: 'bundled',
  license: 'MIT',
  text: TEMPLATES.MIT('2019-2024 The Bootstrap Authors'),
  from: 'the standard MIT text with the Bootstrap Icons copyright line',
});
entries.sort((a, b) => a.name.localeCompare(b.name));

const fence = (t) => (t.includes('```') ? '~~~~' : '```');
const out = [
  '# Third-party licences (frontend/)',
  '',
  'Shipped in `frontend/dist` (embedded in the binary). Generated by `frontend/scripts/licenses.mjs`',
  '(`npm run licenses`); do not edit by hand. Build and test tools (vite, typescript, vitest, happy-dom,',
  '@types/node) are not shipped.',
  '',
  '| Package | Version | Licence |',
  '|---|---|---|',
  ...entries.map((e) => `| ${e.name} | ${e.version} | ${e.license} |`),
  '',
  ...entries.flatMap((e) => [`### ${e.name} ${e.version} (${e.license})`, '', `From ${e.from}.`, '', fence(e.text), e.text, fence(e.text), '']),
].join('\n');
writeFileSync(join(root, 'LICENSES.md'), out);
console.log(`frontend/LICENSES.md: ${entries.length} packages`);
