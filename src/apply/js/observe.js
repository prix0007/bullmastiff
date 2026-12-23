// The navigator's eyes: what a person could press on this page, without pressing anything. Pure DOM
// reads. Which of these may be pressed is decided in navigate.rs, and checked again by act.js.
// Returns { url, host, title, heading, text, elements: [...], frames: [src] }.
function (arg) {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const clip = (t, n) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const label = (el) => clip(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '', 100);
  const INPUTS = 'input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea';
  const unique = (sel) => {
    try { return document.querySelectorAll(sel).length === 1; } catch (e) { return false; }
  };
  const selectorOf = (el) => {
    if (el.id && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    const parts = [];
    let n = el;
    while (n && n !== document.body && n.parentElement) {
      const same = Array.from(n.parentElement.children).filter((c) => c.tagName === n.tagName);
      parts.unshift(n.tagName.toLowerCase() + ':nth-of-type(' + (same.indexOf(n) + 1) + ')');
      n = n.parentElement;
    }
    return 'body > ' + parts.join(' > ');
  };
  const region = (el) => {
    if (el.closest('[role="dialog"], dialog')) return 'dialog';
    if (el.closest('form, [role="form"]')) return 'form';
    if (el.closest('nav, header, [role="navigation"], [role="banner"]')) return 'menu';
    if (el.closest('footer, [role="contentinfo"]')) return 'footer';
    return 'main';
  };
  // Pressing it would send a form that asks for something, or that posts.
  const sends = (el) => {
    const form = el.form || el.closest('form');
    const submits = (el.tagName === 'BUTTON' && (el.getAttribute('type') || 'submit').toLowerCase() === 'submit') || (el.tagName === 'INPUT' && el.type === 'submit');
    if (!form || !submits) return false;
    return (form.getAttribute('method') || 'get').toLowerCase() === 'post' || Array.from(form.querySelectorAll(INPUTS)).some(visible);
  };
  // A closed part of the page that holds form fields.
  const hides = (el) => {
    if (el.tagName === 'SUMMARY') {
      const d = el.closest('details');
      return !!d && !d.open && !!d.querySelector(INPUTS);
    }
    if (el.getAttribute('aria-expanded') !== 'false' || el.getAttribute('aria-haspopup') || el.getAttribute('role') === 'combobox') return false;
    const panel = document.getElementById(el.getAttribute('aria-controls') || '');
    return !!panel && !visible(panel) && !!panel.querySelector(INPUTS);
  };
  const order = { dialog: 0, form: 1, main: 2, menu: 3, footer: 4 };
  // The same page at another #anchor: nothing loads, so it is pressed, not opened.
  const samePage = (u) => u.includes('#') && u.split('#')[0] === location.href.split('#')[0];
  const elements = [];
  for (const el of document.querySelectorAll('a[href], button, input[type=submit], input[type=button], summary, [role=button], [role=link], [role=tab], [role=menuitem]')) {
    if (!visible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const text = label(el);
    if (!text) continue;
    const href = el.tagName === 'A' ? el.href : null;
    elements.push({
      selector: selectorOf(el), text, region: region(el), sends: sends(el), hides: hides(el),
      in_form: !!el.closest(arg.form_selector || 'form, [role="form"]'),
      kind: href ? 'link' : el.getAttribute('role') === 'tab' ? 'tab' : 'button',
      href: href && /^https?:/i.test(href) ? href : null,
      // A link on this same page (or a script one) is pressed; any other link is opened by address.
      here: !href || !/^https?:/i.test(href) || (el.getAttribute('href') || '').startsWith('#') || samePage(href),
      // mailto:, tel: and the like never lead to a form.
      dead: !!href && !/^(https?|javascript):/i.test(href),
    });
  }
  elements.sort((a, b) => order[a.region] - order[b.region]);
  const h1 = document.querySelector('h1');
  return {
    url: location.href, host: location.host, title: clip(document.title, 200),
    heading: clip(h1 ? h1.innerText : '', 200),
    text: clip(document.body ? document.body.innerText : '', 3000),
    elements: elements.slice(0, 120),
    frames: Array.from(document.querySelectorAll('iframe[src]')).filter(visible).map((f) => f.src).slice(0, 10),
  };
}
