// The navigator's hand: press ONE element that observe.js listed and navigate.rs allowed. Refused
// when the page moved, the element now says something else, or pressing it would send a form.
// A page that would open a new window has its address returned instead: the app checks it first.
async function (arg) {
  if (arg.expected_host && location.host !== arg.expected_host) return { ok: false, error: 'off_host' };
  let el = null;
  try { el = document.querySelector(arg.selector); } catch (e) { /* not a selector here any more */ }
  if (!el || !el.isConnected) return { ok: false, error: 'not_found' };
  const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (text !== arg.text) return { ok: false, error: 'changed' };
  const form = el.form || el.closest('form');
  const submits = (el.tagName === 'BUTTON' && (el.getAttribute('type') || 'submit').toLowerCase() === 'submit') || (el.tagName === 'INPUT' && el.type === 'submit');
  if (form && submits) {
    const asks = Array.from(form.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea')).some((x) => x.getBoundingClientRect().width > 0);
    if (asks || (form.getAttribute('method') || 'get').toLowerCase() === 'post') return { ok: false, error: 'sends' };
  }
  let opened = null;
  const open = window.open;
  window.open = (u) => {
    try { opened = new URL(u, location.href).href; } catch (e) { /* no address */ }
    return null;
  };
  try {
    el.click();
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    window.open = open;
  }
  return { ok: true, opened };
}
