// apply-agent A6: click the form's Next/Continue button to reach the next page of a multi-step form.
// Never the final submit: a button whose text matches the final pattern (or no Next pattern) is
// refused; the agent's pick (apply-agent-context) passes the same guard. Only the runner's advance step runs it, after the host check (D22).
function (arg) {
  if (arg.expected_host && location.host !== arg.expected_host) return { ok: false, error: 'off_host' };
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const roots = Array.from(document.querySelectorAll(arg.form_selector)).filter(visible);
  const count = (r) => r.querySelectorAll('input:not([type=hidden]), select, textarea').length;
  const root = roots.sort((a, b) => count(b) - count(a))[0] || document.body;
  const next = new RegExp(arg.next, 'i');
  const fin = new RegExp(arg.final, 'i');
  const text = (b) => ((b.innerText || b.value || b.getAttribute('aria-label') || '') + '').replace(/\s+/g, ' ').trim();
  // A safe Next (review round 1): never a button that could send the form, unless the page says it
  // has steps ("Step 1 of 3", aria-current="step", a progress bar).
  const steps = /\bstep \d+ (of|\/) \d+\b|\bpage \d+ of \d+\b/i.test((document.body && document.body.innerText) || '')
    || !!document.querySelector('[aria-current="step"], [role="progressbar"], progress');
  const submits = (b) => (b.tagName === 'BUTTON' && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit' && !!b.form) || (b.tagName === 'INPUT' && b.type === 'submit');
  const safeNext = (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && (!submits(b) || steps);
  const buttons = Array.from(root.querySelectorAll('button, input[type=submit], input[type=button], [role=button]')).filter(visible);
  if (buttons.some((b) => fin.test(text(b)))) return { ok: false, error: 'final_page' };
  // apply-agent-context B: the agent's pick, only when this guard allows it (never a final submit,
  // a back/cancel/save-for-later button or one that could send the form); else the Next pattern.
  const avoid = new RegExp(arg.avoid || '^$', 'i');
  const forward = new RegExp(arg.pick_re || '^$', 'i');
  const safe = (b) => !fin.test(text(b)) && !avoid.test(text(b)) && safeNext(b);
  // The pick also reads like a forward step and is never a submit-type button (review round 1).
  const pickable = (b) => safe(b) && forward.test(text(b)) && !submits(b);
  const want = typeof arg.pick === 'string' ? arg.pick.trim().toLowerCase() : '';
  const picked = want ? buttons.find((b) => text(b).toLowerCase() === want && pickable(b)) : null;
  const btn = picked || buttons.find((b) => next.test(text(b)) && safe(b));
  if (!btn) return { ok: false, error: 'no_next' };
  btn.click();
  return { ok: true, clicked: text(btn).slice(0, 80), refused_pick: !!want && !picked };
}
