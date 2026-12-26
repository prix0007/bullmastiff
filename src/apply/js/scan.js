// add-auto-apply D9: read the application form. Pure DOM reads: no network, no listeners left
// behind, no attribute changes. Returns { found, fields: ScannedField[], collapsed }.
function (arg) {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  // apply-agent A1: the generic adapter reads the root with the most visible controls, so a search
  // or newsletter form never wins.
  const controls = (r) => Array.from(r.querySelectorAll('input:not([type=hidden]):not([type=password]), select, textarea')).filter(visible).length;
  const form = arg.pick_largest
    ? Array.from(document.querySelectorAll(arg.form_selector)).filter(visible).sort((a, b) => controls(b) - controls(a))[0]
    : document.querySelector(arg.form_selector);
  if (!form) return { found: false, fields: [] };
  const clean = (t) => (t || '').replace(/\s+/g, ' ').trim().replace(/\s*(\*|\(required\))\s*$/i, '').trim().slice(0, 300);
  const starred = (t) => /\*\s*$/.test((t || '').trim());
  const text = (el) => (el ? el.innerText || el.textContent || '' : '');
  const labelOf = (el, group) => {
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) return text(l);
    }
    const wrap = el.closest('label');
    if (wrap && !group) return text(wrap);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map((id) => text(document.getElementById(id))).join(' ');
      if (t.trim()) return t;
    }
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    const fs = el.closest('fieldset');
    if (fs && fs.querySelector('legend')) return text(fs.querySelector('legend'));
    if (wrap) return text(wrap);
    return el.getAttribute('placeholder') || '';
  };
  // apply-agent A2: the field's hint (aria-describedby, or a hint element in its wrapper) and the
  // nearest heading or legend before it. Page text: data only, clipped.
  const clip = (t, n) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const helpOf = (el) => {
    const by = el.getAttribute('aria-describedby');
    if (by) {
      const t = by.split(/\s+/).map((id) => text(document.getElementById(id))).join(' ');
      if (t.trim()) return clip(t, 300);
    }
    // Only a wrapper holding this one control, so another field's hint (or the job description) never counts.
    const wrap = el.closest('.field, .form-group, .form-field, [class*="field"], .row, li, div');
    if (!wrap || wrap.querySelectorAll('input:not([type=hidden]), select, textarea').length > (el.type === 'radio' ? wrap.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name || '') + '"]').length : 1)) return null;
    // Never the field's validation message (apply-agent-context: that is `error`).
    const hint = wrap.querySelector('small:not(.error):not([role="alert"]), .help, .hint, [class*="help-text"], [class*="hint"]');
    return hint && !hint.contains(el) ? clip(text(hint), 300) : null;
  };
  // apply-agent-context B: the site's validation message for the field (aria-errormessage, an
  // aria-invalid field's description, or an error element in a wrapper holding only this control).
  const errorOf = (el) => {
    const ids = [el.getAttribute('aria-errormessage'), el.getAttribute('aria-invalid') === 'true' ? el.getAttribute('aria-describedby') : null].filter(Boolean).join(' ');
    for (const id of ids.split(/\s+/).filter(Boolean)) {
      const e = document.getElementById(id);
      if (e && visible(e) && text(e).trim()) return clip(text(e), 200);
    }
    const wrap = el.closest('.field, .form-group, .form-field, [class*="field"], li, div');
    if (!wrap || wrap.querySelectorAll('input:not([type=hidden]), select, textarea').length > (el.type === 'radio' ? wrap.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name || '') + '"]').length : 1)) return null;
    const e = wrap.querySelector('.error, .field-error, .invalid-feedback, [role="alert"], [class*="error-message"]');
    return e && visible(e) && !e.contains(el) && text(e).trim() ? clip(text(e), 200) : null;
  };
  const sectionOf = (el) => {
    const fs = el.closest('fieldset');
    const legend = fs && fs.querySelector('legend');
    if (legend && !legend.contains(el)) return clip(text(legend), 120);
    const heads = Array.from(form.querySelectorAll('h1, h2, h3, h4, legend'));
    let best = null;
    for (const h of heads) {
      if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) best = h;
    }
    return best ? clip(text(best), 120) : null;
  };
  const unique = (sel) => {
    try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; }
  };
  const path = (el) => {
    const parts = [];
    let n = el;
    while (n && n !== document.body && n.parentElement) {
      const tag = n.tagName.toLowerCase();
      const same = Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName);
      parts.unshift(tag + ':nth-of-type(' + (same.indexOf(n) + 1) + ')');
      n = n.parentElement;
    }
    return 'body > ' + parts.join(' > ');
  };
  const selectorOf = (el, radio) => {
    if (el.id && unique('#' + CSS.escape(el.id)) && !radio) return '#' + CSS.escape(el.id);
    const tag = el.tagName.toLowerCase();
    if (el.name) {
      const sel = tag + '[name="' + CSS.escape(el.name) + '"]';
      if (radio) {
        const all = document.querySelectorAll(sel);
        if (Array.from(all).every((x) => x.type === 'radio')) return sel;
      } else if (unique(sel)) return sel;
    }
    if (el.id && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    return path(el);
  };
  const controlOf = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return 'textarea';
    if (tag === 'select') return 'select';
    if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list') return 'combobox';
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (['email', 'tel', 'url', 'number', 'radio', 'checkbox', 'file', 'date'].includes(t)) return t;
    return 'text';
  };
  // The text a closed custom dropdown shows; its "Select..." prompt is no value.
  const shownChoice = (t) => {
    const s = clip(t, 300);
    return /^(-+|(please )?(select|choose|pick)\b.*)$/i.test(s) ? '' : s;
  };
  // A react-select style box keeps the choice next to an empty input.
  const boxValue = (el) => {
    if (el.value) return el.value;
    const box = el.closest('[class*="control"]');
    const one = box && box.querySelector('[class*="single-value"], [class*="singleValue"]');
    return one ? clip(text(one), 300) : '';
  };
  // The element each entry came from: the list is put in page order at the end.
  const at = new Map();
  const out = [];
  const seenGroups = new Set();
  for (const el of form.querySelectorAll('input, select, textarea')) {
    const type = (el.getAttribute('type') || '').toLowerCase();
    // A2: a password is never read or filled (a sign-up form hands off as a login instead).
    if (el.tagName === 'INPUT' && ['hidden', 'submit', 'button', 'reset', 'image', 'password'].includes(type)) continue;
    // A CAPTCHA's answer is the user's and the site's: never read as a field, never filled.
    if (/^(g-recaptcha|h-captcha|cf-turnstile)-response/.test(el.name || '')) continue;
    const control = controlOf(el);
    // Styled upload buttons often hide the real input: its wrapper decides.
    const shown = control === 'file' ? visible(el) || visible(el.parentElement) : visible(el);
    if (!shown) continue;
    if (control === 'radio') {
      if (seenGroups.has(el.name)) continue;
      seenGroups.add(el.name);
      const group = el.name ? Array.from(form.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el];
      const raw = labelOf(el, true);
      const checked = group.find((r) => r.checked);
      at.set(out.length, el);
      out.push({
        selector: selectorOf(el, true), control, name: el.name || null, id: el.id || null,
        label: clean(raw),
        required: group.some((r) => r.required || r.getAttribute('aria-required') === 'true') || starred(raw),
        autocomplete: el.getAttribute('autocomplete'), max_length: null, accept: null,
        options: group.map((r) => ({ value: r.value, label: clean(labelOf(r, false)) })),
        value: checked ? checked.value : '', visible: true,
        help: helpOf(el), section: sectionOf(el), error: errorOf(el),
      });
      continue;
    }
    const raw = labelOf(el, control === 'checkbox' && !!el.closest('fieldset'));
    const ml = el.maxLength && el.maxLength > 0 ? el.maxLength : null;
    at.set(out.length, el);
    out.push({
      selector: selectorOf(el, false), control, name: el.getAttribute('name'), id: el.id || null,
      label: clean(raw),
      required: el.required || el.getAttribute('aria-required') === 'true' || starred(raw),
      autocomplete: el.getAttribute('autocomplete'),
      max_length: control === 'select' || control === 'file' || control === 'checkbox' ? null : ml,
      accept: control === 'file' ? el.getAttribute('accept') : null,
      options: control === 'select' ? Array.from(el.options).map((o) => ({ value: o.value, label: clean(o.text) })) : null,
      value: control === 'checkbox' ? String(el.checked) : control === 'file' ? (el.files && el.files[0] ? el.files[0].name : '') : control === 'combobox' ? boxValue(el) : el.value || '',
      visible: true,
      help: helpOf(el), section: sectionOf(el), error: errorOf(el),
    });
  }
  const captchaFrame = (f) => /recaptcha|hcaptcha|challenges\.cloudflare\.com/i.test(f.getAttribute('src') || '');
  // Parts built without a native input: a rich-text box is typed into, a custom dropdown, radio group
  // or tick box is pressed like the real one. Anything else (a frame, say) stays unknown.
  const RICH = '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
  const native = (el) => !!el.querySelector('input:not([type=hidden]), select, textarea');
  for (const el of form.querySelectorAll('[role="radiogroup"], [role="checkbox"], [role="switch"], button[aria-haspopup="listbox"], ' + RICH + ', [role="textbox"], [role="combobox"], iframe')) {
    if (!visible(el)) continue;
    if (el.tagName === 'IFRAME' && captchaFrame(el)) continue;
    if (el.matches('input, select, textarea')) continue;
    if (el.getAttribute('role') === 'textbox' && el.querySelector('input, textarea')) continue;
    if (el.getAttribute('role') === 'combobox' && el.querySelector('input')) continue;
    const role = el.getAttribute('role');
    if (['radiogroup', 'checkbox', 'switch'].includes(role) && (native(el) || (el.parentElement && el.parentElement.querySelector(':scope > input')))) continue;
    if (el.parentElement && el.parentElement.closest(RICH)) continue;
    const radios = role === 'radiogroup' ? Array.from(el.querySelectorAll('[role="radio"]')) : [];
    if (role === 'radiogroup' && !radios.length) continue;
    const on = radios.find((r) => r.getAttribute('aria-checked') === 'true');
    const name = (r) => clean(r.getAttribute('aria-label') || text(r));
    const control = radios.length ? 'radio'
      : role === 'checkbox' || role === 'switch' ? 'checkbox'
        : el.matches(RICH) ? 'textarea'
          : el.tagName !== 'IFRAME' && (role === 'combobox' || el.matches('button[aria-haspopup="listbox"]')) ? 'combobox' : 'unknown';
    // A custom dropdown's own text is its value, never its label.
    const named = labelOf(el, false);
    const raw = named || (control === 'combobox' && el.closest('.field, .form-group, .form-field, [class*="field"], .row, li, div') ? text(el.closest('.field, .form-group, .form-field, [class*="field"], .row, li, div').querySelector('label, legend')) : '');
    if (control !== 'unknown') {
      at.set(out.length, el);
      out.push({
        selector: selectorOf(el, false), control, name: el.getAttribute('name'), id: el.id || null,
        label: clean(raw), required: el.getAttribute('aria-required') === 'true' || starred(raw),
        autocomplete: null, max_length: null, accept: null,
        options: radios.length ? radios.map((r) => ({ value: name(r), label: name(r) })) : null,
        value: radios.length ? (on ? name(on) : '') : control === 'checkbox' ? String(el.getAttribute('aria-checked') === 'true') : control === 'textarea' ? (el.innerText || '').trim() : shownChoice(text(el)),
        visible: true, help: helpOf(el), section: sectionOf(el), error: errorOf(el),
      });
      continue;
    }
    at.set(out.length, el);
    out.push({
      selector: selectorOf(el, false), control: 'unknown', name: null, id: el.id || null,
      label: clean(raw), required: el.getAttribute('aria-required') === 'true' || starred(raw),
      autocomplete: null, max_length: null, accept: null, options: null, value: '', visible: true,
      help: helpOf(el), section: sectionOf(el),
    });
  }
  const fields = out.map((f, i) => [f, at.get(i)])
    .sort(([, a], [, b]) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map(([f]) => f);
  // Closed sections of the form that hold fields: the navigator opens them.
  const collapsed = Array.from(form.querySelectorAll('details:not([open]), [aria-expanded="false"][aria-controls]')).filter((el) => {
    if (!visible(el) || el.getAttribute('aria-haspopup') || el.getAttribute('role') === 'combobox') return false;
    const panel = el.tagName === 'DETAILS' ? el : document.getElementById(el.getAttribute('aria-controls'));
    return !!panel && (el === panel || !visible(panel)) && !!panel.querySelector('input:not([type=hidden]), select, textarea');
  }).length;
  // apply-agent-context A: the page's own text for the agent (untrusted, clipped): the main
  // heading, then the form's text.
  const h1 = document.querySelector('h1');
  // Never a value: options, textareas and any filled control are left out (review round 1).
  const copy = form.cloneNode(true);
  copy.querySelectorAll('select, option, textarea, input, script, style, [hidden], [role=combobox], button[aria-haspopup=listbox], ' + RICH).forEach((n) => n.remove());
  const page_text = clip((h1 && !form.contains(h1) ? text(h1) + ' \n ' : '') + (copy.textContent || ''), 4000);
  return { found: true, fields, page_text, collapsed };
}
