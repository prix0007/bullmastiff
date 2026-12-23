// add-onboarding-sources, task 2.2: the link fields (D6, D16, profile-sources spec).
import { beforeEach, describe, expect, it } from 'vitest';
import '../src/sources/hud-link-fields';
import type { HudLinkFields } from '../src/sources/hud-link-fields';
import { emptyDraft } from '../src/sources/links-model';

async function mountFields(extra: Partial<HudLinkFields> = {}): Promise<HudLinkFields> {
  const el = document.createElement('hud-link-fields');
  Object.assign(el, extra);
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const q = <T extends HTMLElement = HTMLInputElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`)!;

async function type(el: HudLinkFields, id: string, value: string, blur = false): Promise<void> {
  const input = q(el, id);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (blur) input.dispatchEvent(new Event('blur'));
  await el.updateComplete;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('hud-link-fields', () => {
  it('four known links with labels, as url inputs; no anchor or image for a link anywhere', async () => {
    const el = await mountFields({ value: { ...emptyDraft(), github: 'https://github.com/demo-jordan-sample' } });
    for (const k of ['linkedin', 'github', 'x', 'portfolio']) {
      const input = q(el, `src-${k}`);
      expect(input.type, k).toBe('url');
      expect(el.querySelector(`label[for="${input.id}"]`), k).toBeTruthy();
    }
    expect(q(el, 'src-github').value).toBe('https://github.com/demo-jordan-sample');
    expect(el.querySelector('a, img, iframe, link')).toBeNull();
  });

  it('a missing scheme is completed on blur, with no error', async () => {
    const el = await mountFields();
    await type(el, 'src-github', 'github.com/demo-jordan-sample', true);
    expect(q(el, 'src-github').value).toBe('https://github.com/demo-jordan-sample');
    expect(q(el, 'src-github').getAttribute('aria-invalid')).toBe('false');
    expect(el.value.github).toBe('https://github.com/demo-jordan-sample');
  });

  it('http:// is refused on blur and kept as typed, with aria-invalid and aria-describedby', async () => {
    const el = await mountFields();
    await type(el, 'src-linkedin', 'http://www.linkedin.com/in/demo-jordan-sample', true);
    const input = q(el, 'src-linkedin');
    expect(input.value).toBe('http://www.linkedin.com/in/demo-jordan-sample');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toContain('Use a secure link that starts with https://.');
  });

  it('errors clear as the user types', async () => {
    const el = await mountFields();
    await type(el, 'src-x', 'https://example.com/demo_jsample', true);
    expect(q(el, 'src-x').getAttribute('aria-invalid')).toBe('true');
    await type(el, 'src-x', 'https://x.com/demo_jsample');
    expect(q(el, 'src-x').getAttribute('aria-invalid')).toBe('false');
  });

  it('validate() shows every error and focusFirstError() focuses the first one', async () => {
    const el = await mountFields({ value: { ...emptyDraft(), linkedin: 'https://www.linkedin.com/company/example', other: [{ label: 'Blog', url: '' }, { label: '', url: 'https://b.example.com' }] } });
    const errs = el.validate();
    expect(Object.keys(errs).sort()).toEqual(['links.linkedin', 'links.other.0.url', 'links.other.1.label']);
    await el.updateComplete;
    expect(el.textContent).toContain('Add the link, or remove this row.');
    expect(el.textContent).toContain('Give this link a label, like Blog.');
    el.focusFirstError();
    expect(document.activeElement).toBe(q(el, 'src-linkedin'));
  });

  it('other rows: add (up to 10) and remove, with labelled controls', async () => {
    const el = await mountFields();
    q<HTMLButtonElement>(el, 'src-other-add').click();
    await el.updateComplete;
    expect(document.activeElement).toBe(q(el, 'src-other-label-0'));
    await type(el, 'src-other-label-0', 'Blog');
    await type(el, 'src-other-url-0', 'https://blog.example.com');
    expect(el.value.other).toEqual([{ label: 'Blog', url: 'https://blog.example.com' }]);
    q<HTMLButtonElement>(el, 'src-other-remove-0').click();
    await el.updateComplete;
    expect(el.value.other).toEqual([]);
    el.value = { ...emptyDraft(), other: Array.from({ length: 10 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.com` })) };
    await el.updateComplete;
    expect(q<HTMLButtonElement>(el, 'src-other-add').disabled).toBe(true);
  });

  it('a stored link that is not valid is marked "Needs https" until it is changed', async () => {
    const el = await mountFields({ value: { ...emptyDraft(), other: [{ label: 'blog.example.com', url: 'http://blog.example.com' }] }, needsHttps: new Set(['http://blog.example.com']) });
    expect(el.textContent).toContain('Needs https');
    await type(el, 'src-other-url-0', 'https://blog.example.com');
    expect(el.textContent).not.toContain('Needs https');
  });

  it('server errors map onto their fields', async () => {
    const el = await mountFields();
    el.setErrors([{ field: 'links.linkedin', code: 'wrong_path', message: 'Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.' }]);
    await el.updateComplete;
    expect(q(el, 'src-linkedin').getAttribute('aria-invalid')).toBe('true');
  });

  it('the server\'s too_many_links on links.other is shown on the Other links group and focused', async () => {
    const other = Array.from({ length: 10 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.com` }));
    const el = await mountFields({ value: { ...emptyDraft(), other } });
    el.setErrors([{ field: 'links.other', code: 'too_many_links', message: 'Add up to 10 other links.' }]);
    await el.updateComplete;
    const msg = q<HTMLElement>(el, 'src-other-error');
    expect(msg.textContent).toContain('Add up to 10 other links.');
    expect(msg.getAttribute('role')).toBe('alert');
    const group = el.querySelector('fieldset.src-other')!;
    expect(group.hasAttribute('aria-invalid')).toBe(false); // not a supported attribute on a group
    expect(group.getAttribute('aria-describedby')).toContain(msg.id);
    // One message at a time: the "you can add up to 10" hint gives way to the error.
    expect(el.textContent).not.toContain('You can add up to 10 other links.');
    expect(el.focusFirstError()).toBe(true);
    expect(group.contains(document.activeElement)).toBe(true);
    // Removing a row clears it.
    q<HTMLButtonElement>(el, 'src-other-remove-9').click();
    await el.updateComplete;
    expect(el.querySelector('[data-testid="src-other-error"]')).toBeNull();
  });

  it('the group error follows the count: emptying a row below the limit clears it, and a remove that leaves 11 keeps it', async () => {
    const other = Array.from({ length: 12 }, (_, i) => ({ label: `L${i}`, url: `https://l${i}.example.com` }));
    const el = await mountFields({ value: { ...emptyDraft(), other } });
    el.validate();
    await el.updateComplete;
    expect(el.querySelector('[data-testid="src-other-error"]')).not.toBeNull();
    q<HTMLButtonElement>(el, 'src-other-remove-11').click();
    await el.updateComplete;
    expect(el.querySelector('[data-testid="src-other-error"]')).not.toBeNull();
    await type(el, 'src-other-label-10', '');
    await type(el, 'src-other-url-10', '');
    expect(el.querySelector('[data-testid="src-other-error"]')).toBeNull();
  });

  it('server row numbers count only the rows sent (empty rows are not sent)', async () => {
    const el = await mountFields({ value: { ...emptyDraft(), other: [{ label: '', url: '' }, { label: 'My [blog]', url: 'https://blog.example.com' }] } });
    el.setErrors([{ field: 'links.other.0.label', code: 'bad_label', message: 'Use a label without brackets, like Blog.' }]);
    await el.updateComplete;
    expect(q(el, 'src-other-label-1').getAttribute('aria-invalid')).toBe('true');
    expect(q(el, 'src-other-label-0').getAttribute('aria-invalid')).toBe('false');
  });

  it('the portfolio field carries the tutorial anchor when asked', async () => {
    const el = await mountFields({ anchors: true });
    expect(q(el, 'src-portfolio').dataset.tutorial).toBe('sources-portfolio');
  });
});
