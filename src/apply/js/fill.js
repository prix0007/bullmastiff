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
      const group = el.name ? Array.from(document.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el];
      const r = group.find((x) => x.value === want);
      if (!r) return { ok: false, value: '', error: 'no_option' };
      if (!r.checked) r.click();
      const now = group.find((x) => x.checked);
      return { ok: !!now && now.value === want, value: now ? now.value : '' };
    }
    case 'checkbox': {
      const on = want === 'true';
      if (el.checked !== on) el.click();
      return { ok: el.checked === on, value: String(el.checked) };
    }
    case 'combobox': {
      const input = el.matches('input') ? el : el.querySelector('input');
      if (!input) return { ok: false, value: '', error: 'not_fillable' };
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
