// The round-3/round-4 audit probe (docs/ux-audits/2026-12-05-round-3.md, 2026-12-06-round-4.md),
// shared by the specs: controls with no accessible name, targets under 24px, and panels with more
// than one primary. Runs in the page (pass it to page.evaluate) and walks open shadow roots.
// A disabled primary renders as a default button (round 4, S6), so it is not counted.
// Round 10: a panel's slotted content counts as inside it (a `hud-drawer`'s open dialog: the
// Tutorials hub, X6), and
// `menus` lists every open [role=menu] that runs past the viewport or past its own box (X1).

/** In page: the probe from docs/ux-audits/2026-12-05-round-3.md, through open shadow roots. */
export function probe(rootSel) {
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  const start = document.querySelector('hud-app');
  walk(start.shadowRoot || start);
  const scope = all.find((el) => el.matches(rootSel));
  const inScope = (el) => {
    for (let n = el; n; n = n.parentNode || n.host) if (n === scope) return true;
    return false;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    for (let n = el; n && n.nodeType === 1; n = n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    }
    return true;
  };
  // Text as a screen reader gets it: a <slot> contributes what is slotted into it (Shoelace controls
  // such as sl-switch and sl-radio-button take their label from slotted text; polish G2).
  const flatText = (n) => {
    if (n.nodeType === 3) return n.textContent;
    if (n.nodeType !== 1 && n.nodeType !== 11) return '';
    if (n.localName === 'slot') {
      const got = n.assignedNodes({ flatten: true });
      return (got.length ? got : [...n.childNodes]).map(flatText).join('');
    }
    return [...n.childNodes].map(flatText).join('');
  };
  const textOf = (el) => flatText(el).replace(/\s+/g, ' ').trim();
  // Polish G3: a control inside an sl-* shadow root is named by its host's slotted text, and its target
  // is the host's box.
  const slHost = (el) => {
    const h = el.getRootNode().host;
    return h && h.localName.startsWith('sl-') ? h : null;
  };
  const nameOf = (el) => {
    const root = el.getRootNode();
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => textOf(root.getElementById(id) || document.createElement('i'))).join(' ').trim();
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
    if (el.id && root.querySelector) {
      const lab = root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab && textOf(lab)) return textOf(lab);
    }
    const wrap = el.closest('label');
    if (wrap && textOf(wrap)) return textOf(wrap);
    return textOf(el) || (slHost(el) ? textOf(slHost(el)) : '') || (el.getAttribute('title') || '').trim();
  };
  // Not a control: anything aria-hidden, itself or by an ancestor (sl-select's form value input, G5;
  // Shoelace internals, G3).
  const controls = all.filter(
    (el) => inScope(el) && visible(el) && el.matches('button, a[href], select, input:not([type=hidden]), textarea, [role=button]') && !el.closest('[aria-hidden="true"]'),
  );
  const nameless = controls.filter((el) => !nameOf(el)).map((el) => el.outerHTML.slice(0, 120));
  const small = controls
    // Inline targets in a sentence are exempt (WCAG 2.5.8): links, and link-styled buttons (.link-btn, polish G2).
    .filter((el) => !(el.matches('a[href], .link-btn') && !el.matches('.btn') && el.closest('p, .hint, .src, .status, nav, .filtered, .note-bar, .provider, .jm')))
    .filter((el) => !(el.matches('input[type=checkbox], input[type=radio]') && el.closest('label')))
    .filter((el) => {
      // The click target: an sl-select's combobox (G5), else the Shoelace host (G3), else the element.
      const r = (el.closest('[part~="combobox"]') || slHost(el) || el).getBoundingClientRect();
      return r.width < 24 || r.height < 24;
    })
    .map((el) => `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') || nameOf(el)}] ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
  const panels = all.filter((el) => inScope(el) && visible(el) && el.matches('.panel, dialog[open], .undo-toast, hud-resume-chat'));
  const primaries = panels
    .map((p) => {
      const inner = [];
      const seen = new Set();
      const walkP = (root, top) => {
        for (const el of [...(root.matches?.('*') && root !== p ? [root] : []), ...root.querySelectorAll('*')]) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (el !== p && el.matches('.panel, hud-resume-chat') && top) continue;
          if (el.matches('.btn.primary:not(:disabled)') && visible(el)) inner.push(textOf(el));
          if (el.shadowRoot && !el.matches('hud-resume-chat')) walkP(el.shadowRoot, false);
          // Round 10 (X6): a drawer's or dialog's content is slotted into it: walk what fills a slot.
          if (el.localName === 'slot') for (const a of el.assignedElements({ flatten: true })) walkP(a, false);
        }
      };
      walkP(p.shadowRoot || p, true);
      return { panel: p.getAttribute('aria-labelledby') || p.getAttribute('aria-label') || p.tagName, n: inner.length, inner };
    })
    .filter((x) => x.n > 1);
  const menus = all
    .filter((el) => inScope(el) && visible(el) && el.matches('[role=menu]'))
    .map((m) => {
      const r = m.getBoundingClientRect();
      const out = r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5;
      // A descendant's box past the menu's, or text past its own box (a nowrap title in a narrow item).
      const spill = [...m.querySelectorAll('*')].some((c) => {
        const b = c.getBoundingClientRect();
        if (!b.width) return false;
        return b.left < r.left - 0.5 || b.right > r.right + 0.5 || c.scrollWidth > c.clientWidth + 1;
      });
      return { menu: m.getAttribute('aria-label') || m.id || 'menu', out, spill, box: [Math.round(r.left), Math.round(r.right)] };
    })
    .filter((x) => x.out || x.spill);
  return { controls: controls.length, nameless, small, primaries, menus };
}

/**
 * In page (no-hidden-text D4): text the HUD clips with no way to read it. Pass to page.evaluate:
 *   page.evaluate(clippedText)                                   the whole page
 *   page.evaluate(clippedText, '[data-testid="col-applied"]')    inside the first match (deep)
 *   page.evaluate(clippedText, { root, visualOnly: true })       an aria-label does not count
 * Self-contained: it references nothing outside itself.
 *
 * Walks the document and every open shadow root. An element is flagged when
 * - it is visible and clips (overflow hidden/clip on an axis, `text-overflow: ellipsis` or a line
 *   clamp), its content is larger than its box (`scrollWidth > clientWidth + 1` or
 *   `scrollHeight > clientHeight + 1`), and some of its text (flattened through shadow roots and
 *   slots) is laid out past its box, and
 * - neither it nor a composed ancestor offers the full text (nor an sl-tooltip inside it around the
 *   clipped text): no `hud-clamp`, and no `title`,
 *   `aria-label` (unless `visualOnly`) or `sl-tooltip` content that contains the element's text.
 *   `visualOnly` is the stricter check of the "No hidden text" requirement (hover and focus): an
 *   aria-label alone gives a screen reader the text, but not a sighted mouse user.
 * Skipped: fields (input, textarea, select, contenteditable: they scroll), scroll containers
 * (overflow auto/scroll), visually hidden text (a box of 2px or less), anything aria-hidden, and
 * Shoelace's own text inside an sl-* shadow root (text we slot into one is still checked), and an
 * sl-tooltip's content slot (its popup text, not the text it wraps).
 * Each text node is reported once, on the innermost box that clips it.
 * The page scrolling sideways is reported as `{ path: 'document', text: 'the page scrolls sideways' }`.
 *
 * Returns `[{ path, text, scrollW, clientW, scrollH, clientH }]` (empty: nothing hidden).
 */
export function clippedText(arg) {
  const { root: rootSel, visualOnly = false } = typeof arg === 'string' || !arg ? { root: arg } : arg;
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const up = (n) => (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode);
  let scope = null;
  if (rootSel) {
    scope = all.find((el) => el.matches(rootSel));
    if (!scope) throw new Error(`clippedText: nothing matches ${rootSel}`);
  }
  const inScope = (el) => {
    if (!scope) return true;
    for (let n = el; n; n = up(n)) if (n === scope) return true;
    return false;
  };
  const shown = (el) => {
    for (let n = el; n && n.nodeType === 1; n = up(n)) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (n.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };
  const slHost = (n) => {
    const h = n.getRootNode().host;
    return h && h.localName.startsWith('sl-') ? h : null;
  };
  // An element's text nodes as laid out: into shadow roots and through slots.
  const texts = (n, out = []) => {
    if (n.nodeType === 3) {
      if (n.textContent.trim()) out.push(n);
      return out;
    }
    if (n.nodeType !== 1 && n.nodeType !== 11) return out;
    if (n.nodeType === 1 && /^(script|style|template|svg|sl-icon)$/.test(n.localName)) return out;
    if (n.localName === 'slot') {
      // An sl-tooltip's content slot (its fallback is the `content` attribute) is the tooltip's
      // popup, not the text it wraps: counting it would read "X X" for an element that offers X.
      if (n.name === 'content' && n.getRootNode().host?.localName === 'sl-tooltip') return out;
      const got = n.assignedNodes({ flatten: true });
      for (const c of got.length ? got : n.childNodes) texts(c, out);
      return out;
    }
    for (const c of n.shadowRoot ? n.shadowRoot.childNodes : n.childNodes) texts(c, out);
    return out;
  };
  const offers = (el, text) => {
    const want = text.toLowerCase();
    for (let n = el; n && n.nodeType === 1; n = up(n)) {
      if (n.localName === 'hud-clamp') return true;
      for (const a of visualOnly ? ['title'] : ['title', 'aria-label']) {
        const v = norm(n.getAttribute(a)).toLowerCase();
        if (v && v.includes(want)) return true;
      }
      // An sl-tooltip around it whose content holds the text (hover and focus).
      if (n.localName === 'sl-tooltip') {
        const v = norm(n.getAttribute('content') || n.content).toLowerCase();
        if (v && v.includes(want)) return true;
      }
    }
    return false;
  };
  // An sl-tooltip inside the box, around every clipped text node, whose content holds the box's
  // text (`<dd class="clamp"><sl-tooltip content=X><span tabindex=0>X</span></sl-tooltip></dd>`).
  const tipped = (el, cut, text) => {
    const want = text.toLowerCase();
    return cut.every((t) => {
      for (let n = up(t); n && n !== el; n = up(n)) {
        if (n.localName !== 'sl-tooltip') continue;
        const v = norm(n.getAttribute('content') || n.content).toLowerCase();
        if (v && v.includes(want)) return true;
      }
      return false;
    });
  };
  const clips = (cs) =>
    ['hidden', 'clip'].includes(cs.overflowX) ||
    ['hidden', 'clip'].includes(cs.overflowY) ||
    cs.textOverflow === 'ellipsis' ||
    (cs.webkitLineClamp && cs.webkitLineClamp !== 'none');
  const pathOf = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 5; n = up(n)) {
      let p = n.localName;
      if (n.dataset && n.dataset.testid) p += `[data-testid="${n.dataset.testid}"]`;
      else if (n.id) p += `#${n.id}`;
      else if (typeof n.className === 'string' && n.className.trim()) p += `.${n.className.trim().split(/\s+/)[0]}`;
      parts.unshift(p);
    }
    return parts.join(' > ');
  };

  const claimed = new Set();
  const found = [];
  // Innermost first, so a text node is reported on the box that clips it, not on every ancestor.
  for (const el of [...all].reverse()) {
    if (!inScope(el)) continue;
    if (el.matches('input, textarea, select, option, [contenteditable=""], [contenteditable="true"], [role="tooltip"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    const cs = getComputedStyle(el);
    if (!clips(cs)) continue;
    if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) continue;
    if (!shown(el)) continue;
    // The box's inner (client) edges: text laid out past them is not seen.
    const left = r.left + el.clientLeft;
    const top = r.top + el.clientTop;
    const right = left + el.clientWidth;
    const bottom = top + el.clientHeight;
    const cut = [];
    for (const t of texts(el)) {
      if (claimed.has(t)) continue;
      // Shoelace's own text (inside an sl-* shadow root, not slotted from our tree) is its business.
      if (slHost(t)) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      const past = [...range.getClientRects()].some((b) => b.width > 0 && (b.right > right + 1 || b.bottom > bottom + 1 || b.left < left - 1 || b.top < top - 1));
      if (past) cut.push(t);
    }
    if (!cut.length) continue;
    for (const t of cut) claimed.add(t);
    const text = norm(texts(el).map((t) => t.textContent).join(' '));
    if (offers(el, text) || tipped(el, cut, text)) continue;
    found.push({ path: pathOf(el), text, scrollW: el.scrollWidth, clientW: el.clientWidth, scrollH: el.scrollHeight, clientH: el.clientHeight });
  }
  found.reverse();
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) {
    found.push({ path: 'document', text: 'the page scrolls sideways', scrollW: doc.scrollWidth, clientW: doc.clientWidth, scrollH: doc.scrollHeight, clientH: doc.clientHeight });
  }
  return found;
}
