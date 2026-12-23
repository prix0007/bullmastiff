// add-auto-apply D9: put one value into one form control the way typing would (the native
// setter, then input/change/blur), read it back and say whether it took. Only `value` and
// `checked` ever change; no network, no listeners left behind.
async function (arg) {
  // D22: only on the application's own site, checked in the same evaluation as the change.
  if (arg.expected_host && location.host !== arg.expected_host) return { ok: false, value: '', error: 'off_host' };
  const el = document.querySelector(arg.selector);
  if (!el) return { ok: false, value: '', error: 'not_found' };
  // apply-agent A2: never a password.
  if (el.matches('input[type=password]') || (el.querySelector && el.querySelector('input[type=password]'))) return { ok: false, value: '', error: 'password' };
  const fire = (t, name) => t.dispatchEvent(new Event(name, { bubbles: true }));
  const setNative = (target, value) => {
    const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : target instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(target, value);
  };
  const want = String(arg.value);
  switch (arg.control) {
    case 'text': case 'email': case 'tel': case 'url': case 'number': case 'textarea': {
      if (el.isContentEditable) {
        // A rich-text box: replace what it holds the way typing would.
        el.focus();
        const all = document.createRange();
        all.selectNodeContents(el);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(all);
        document.execCommand(want ? 'insertText' : 'delete', false, want);
        el.dispatchEvent(new FocusEvent('blur'));
        const flat = (t) => (t || '').replace(/\s+/g, ' ').trim();
        return { ok: flat(el.innerText) === flat(want), value: el.innerText };
      }
      setNative(el, want);
      fire(el, 'input');
      fire(el, 'change');
      el.dispatchEvent(new FocusEvent('blur'));
      return { ok: el.value === want, value: el.value };
    }
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(want)) return { ok: false, value: el.value, error: 'not_a_date' };
      setNative(el, want);
      fire(el, 'input');
      fire(el, 'change');
      el.dispatchEvent(new FocusEvent('blur'));
      return { ok: el.value === want, value: el.value };
    }
    case 'select': {
      if (!Array.from(el.options).some((o) => o.value === want)) return { ok: false, value: el.value, error: 'no_option' };
      setNative(el, want);
      fire(el, 'change');
      return { ok: el.value === want, value: el.value };
    }
    case 'radio': {
      if (el.getAttribute('role') === 'radiogroup') {
        const name = (r) => (r.getAttribute('aria-label') || r.innerText || r.textContent || '').replace(/\s+/g, ' ').trim().replace(/\s*(\*|\(required\))\s*$/i, '').trim();
        const r = Array.from(el.querySelectorAll('[role="radio"]')).find((x) => name(x) === want);
        if (!r) return { ok: false, value: '', error: 'no_option' };
        if (r.getAttribute('aria-checked') !== 'true') r.click();
        await new Promise((d) => setTimeout(d, 50));
        return { ok: r.getAttribute('aria-checked') === 'true', value: want };
      }
      const group = el.name ? Array.from(document.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el];
      const r = group.find((x) => x.value === want);
      if (!r) return { ok: false, value: '', error: 'no_option' };
      if (!r.checked) r.click();
      const now = group.find((x) => x.checked);
      return { ok: !!now && now.value === want, value: now ? now.value : '' };
    }
    case 'checkbox': {
      const on = want === 'true';
      if (!el.matches('input')) {
        if ((el.getAttribute('aria-checked') === 'true') !== on) el.click();
        await new Promise((d) => setTimeout(d, 50));
        const now = el.getAttribute('aria-checked') === 'true';
        return { ok: now === on, value: String(now) };
      }
      if (el.checked !== on) el.click();
      return { ok: el.checked === on, value: String(el.checked) };
    }
    case 'combobox': {
      const input = el.matches('input') ? el : el.querySelector('input');
      const label = (o) => (o.innerText || o.textContent || '').replace(/\s+/g, ' ').trim();
      if (!input) {
        // A dropdown made of a button: press it, then the option with exactly this text.
        const seen = new Set(Array.from(document.querySelectorAll('[role="option"]')).filter((o) => o.getBoundingClientRect().height > 0));
        for (const n of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (n.startsWith('pointer') ? PointerEvent : MouseEvent)(n, { bubbles: true, cancelable: true, button: 0 }));
        for (const until = Date.now() + 2000; Date.now() < until;) {
          await new Promise((r) => setTimeout(r, 60));
          const opt = Array.from(document.querySelectorAll('[role="option"]')).find((o) => !seen.has(o) && o.getBoundingClientRect().height > 0 && label(o).toLowerCase() === want.toLowerCase());
          if (!opt) continue;
          for (const n of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) opt.dispatchEvent(new (n.startsWith('pointer') ? PointerEvent : MouseEvent)(n, { bubbles: true, cancelable: true, button: 0 }));
          await new Promise((r) => setTimeout(r, 100));
          return { ok: label(el).toLowerCase().includes(want.toLowerCase()), value: label(el) };
        }
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: false, value: label(el), error: 'no_option' };
      }
      // A2: react-select style comboboxes open on focus/mousedown and filter on input; the option
      // whose text equals the value exactly is clicked (never a near match, D11).
      input.focus();
      const control = input.closest('[class*="control"]') || input.parentElement;
      if (control) control.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      setNative(input, want);
      fire(input, 'input');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        const opt = Array.from(document.querySelectorAll('[role="option"]')).find((o) => (o.innerText || o.textContent || '').trim().toLowerCase() === want.toLowerCase());
        if (opt) {
          opt.click();
          return { ok: true, value: input.value };
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      return { ok: false, value: input.value, error: 'no_option' };
    }
    default:
      return { ok: false, value: '', error: 'not_fillable' };
  }
}
