// add-auto-apply D9: what the page shows now (the watcher runs it once a second). Pure DOM reads.
// Markers come from the adapter (D8): {kind: "selector" | "url_path" | "text", value}.
function (arg) {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
  };
  const body = document.body ? (document.body.innerText || '').slice(0, 20000) : '';
  const matches = (m) => {
    try {
      if (m.kind === 'selector') return Array.from(document.querySelectorAll(m.value)).some(visible);
      if (m.kind === 'url_path') return new RegExp(m.value).test(location.pathname);
      if (m.kind === 'text') return new RegExp(m.value, 'i').test(body);
    } catch (e) { return false; }
    return false;
  };
  const any = (list) => (list || []).some(matches);
  const page = any(arg.page_markers);
  const anyVisible = (sel) => Array.from(document.querySelectorAll(sel)).some(visible);
  // A solved challenge leaves its response token (a real reCAPTCHA v2 widget stays visible).
  const solved = Array.from(document.querySelectorAll('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]'))
    .some((el) => (el.value || '').trim() !== '');
  const captcha = !solved && (anyVisible('iframe[src*="recaptcha/api2/bframe"], iframe[title*="recaptcha challenge" i]')
    || Array.from(document.querySelectorAll('.g-recaptcha')).some((el) => el.getAttribute('data-size') !== 'invisible' && visible(el))
    || anyVisible('.h-captcha, iframe[src*="hcaptcha.com"]')
    || anyVisible('.cf-turnstile, iframe[src*="challenges.cloudflare.com"]'));
  // An open challenge (the picture puzzle) covers the page, unlike the box waiting on the form.
  const onScreen = (el) => visible(el) && el.getBoundingClientRect().bottom > 0;
  const challenge = Array.from(document.querySelectorAll('iframe[src*="recaptcha/api2/bframe"], iframe[title*="recaptcha challenge" i], iframe[src*="hcaptcha.com"][src*="frame=challenge"]')).some(onScreen);
  const login = anyVisible('input[type="password"]') || /\/(login|signin|sign_in|sso|auth)(\/|$)/i.test(location.pathname);
  const mfa = !!document.querySelector('input[autocomplete="one-time-code"]')
    || Array.from(document.querySelectorAll('label')).some((l) => visible(l) && /verification code|one-time (pass)?code|two-factor|2fa/i.test(l.innerText || ''));
  const bot_check = /just a moment|attention required|access denied|are you a robot/i.test(document.title) || !!document.querySelector('#challenge-form');
  const site_errors = [];
  if (any(arg.errors)) {
    const seen = new Set();
    for (const el of document.querySelectorAll(arg.field_errors || ':not(*)')) {
      if (!visible(el)) continue;
      seen.add(el);
      const t = (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (t) site_errors.push({ for: el.getAttribute('data-for'), text: t });
    }
    for (const m of arg.errors || []) {
      if (m.kind !== 'selector') continue;
      for (const el of document.querySelectorAll(m.value)) {
        if (!visible(el) || seen.has(el) || Array.from(seen).some((s) => el.contains(s) || s.contains(el))) continue;
        seen.add(el);
        const t = (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (t) site_errors.push({ for: null, text: t });
      }
    }
  }
  // apply-agent A6: on a multi-step form, a Next button with no final submit means "more pages".
  let next = false;
  let final_submit = false;
  // Two boxes and no file or long answer: more likely a newsletter or search form than an application.
  let weak = false;
  // apply-agent-context B: the buttons that may move to the next page (never a final submit or a
  // back/cancel/save-for-later one), for the agent to pick from; "Step 2 of 3" when the page says so.
  let buttons = [];
  const stepOf = /\b(?:step|page) (\d+) (?:of|\/) (\d+)\b/i.exec((document.body && document.body.innerText) || '');
  const steps_total = stepOf ? Number(stepOf[2]) : null;
  if (arg.step && page) {
    const count = (r) => r.querySelectorAll('input:not([type=hidden]), select, textarea').length;
    const roots = Array.from(document.querySelectorAll(arg.form_selector || 'form')).filter(visible).sort((a, b) => count(b) - count(a));
    const root = roots[0] || document.body;
    weak = Array.from(root.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, [role=radiogroup], button[aria-haspopup=listbox]')).filter(visible).length <= 2
      && !root.querySelector('input[type=file], textarea, [contenteditable="true"]');
    const nx = new RegExp(arg.step.next, 'i');
    const fin = new RegExp(arg.step.final, 'i');
    const label = (b) => ((b.innerText || b.value || b.getAttribute('aria-label') || '') + '').replace(/\s+/g, ' ').trim();
    // A safe Next (review round 1): never a button that could send the form, unless the page says it
    // has steps ("Step 1 of 3", aria-current="step", a progress bar).
    const steps = /\bstep \d+ (of|\/) \d+\b|\bpage \d+ of \d+\b/i.test((document.body && document.body.innerText) || '')
      || !!document.querySelector('[aria-current="step"], [role="progressbar"], progress');
    const submits = (b) => (b.tagName === 'BUTTON' && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit' && !!b.form) || (b.tagName === 'INPUT' && b.type === 'submit');
    const safeNext = (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && (!submits(b) || steps);
    const all = Array.from(root.querySelectorAll('button, input[type=submit], input[type=button], [role=button]')).filter(visible);
    final_submit = all.some((b) => !b.disabled && fin.test(label(b)));
    next = !final_submit && all.some((b) => nx.test(label(b)) && safeNext(b));
    const avoid = new RegExp(arg.step.avoid || '^$', 'i');
    const forward = new RegExp(arg.step.pick || '^$', 'i');
    buttons = final_submit ? [] : all.filter((b) => safeNext(b) && !submits(b) && forward.test(label(b)) && !fin.test(label(b)) && !avoid.test(label(b))).map((b) => label(b).slice(0, 80)).slice(0, 12);
  }
  // A9: a sign-up or sign-in page without the application form is a login wall.
  const signUp = !page && /\b(create (an )?account|sign up|register|sign in|log in)\b/i.test(Array.from(document.querySelectorAll('h1, h2, legend')).map((h) => h.innerText || '').join(' '));
  return {
    url: location.href, host: location.host, title: document.title.slice(0, 200), next, final_submit, buttons, steps_total, weak,
    ready: document.readyState === 'complete',
    page,
    // A text marker ("thank you for applying") may also be in the job description: it confirms
    // only once the form is gone. URL and selector markers count either way.
    confirmation: (arg.confirmation || []).some((m) => !(m.kind === 'text' && page) && matches(m)),
    captcha,
    // Only a box on the application form: everything else can be filled in first.
    captcha_box: captcha && page && !weak && !challenge && !login && !mfa && !bot_check,
    login: login || (signUp && !!arg.step), mfa, bot_check, site_errors: site_errors.slice(0, 20),
  };
}
