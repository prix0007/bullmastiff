// Read a closed dropdown's options: open it, list what it offers, close it. Nothing is chosen.
// { options: [label] }, or { options: null } when it needs typing first (a location search, say).
async function (arg) {
  if (arg.expected_host && location.host !== arg.expected_host) return { options: null };
  const el = document.querySelector(arg.selector);
  if (!el) return { options: null };
  const input = el.matches('input') ? el : el.querySelector('input');
  const target = input ? input.closest('[class*="control"]') || input.parentElement || input : el;
  const visible = (o) => o.getBoundingClientRect().height > 0;
  const before = new Set(Array.from(document.querySelectorAll('[role="option"]')).filter(visible));
  const press = (names) => names.forEach((n) => target.dispatchEvent(new (n.startsWith('pointer') ? PointerEvent : MouseEvent)(n, { bubbles: true, cancelable: true, button: 0 })));
  if (input) input.focus();
  press(input ? ['mousedown'] : ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  let found = [];
  const until = Date.now() + 1200;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 60));
    const list = document.getElementById((input || el).getAttribute('aria-controls') || (input || el).getAttribute('aria-owns') || '');
    found = Array.from((list || document).querySelectorAll('[role="option"]')).filter((o) => visible(o) && !before.has(o));
    if (found.length) break;
  }
  // "No options" and "Start typing..." are the box talking, not answers.
  const talk = /^(no (options|results|matches)\b.*|(start|please|keep) (typing|type|enter)\b.*|type to search.*|loading\b.*|searching\b.*)$/i;
  const options = found.map((o) => (o.innerText || o.textContent || '').replace(/\s+/g, ' ').trim()).filter((t) => t && !talk.test(t));
  // Close it again: Escape, then away from it; a button still open is pressed once more.
  (input || el).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  if (input) input.blur();
  else if (el.getAttribute('aria-expanded') === 'true') press(['click']);
  await new Promise((r) => setTimeout(r, 60));
  // A very long list is likely a search: typing finds the answer.
  return { options: options.length && options.length <= 300 ? Array.from(new Set(options)) : null };
}
