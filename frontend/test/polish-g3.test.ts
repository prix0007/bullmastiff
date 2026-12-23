// polish-ui-components G3 (Resumes): every control in the Resumes stage follows the standard
// (docs/design/ui-components.md, decisions D1-D15). Source checks for the markup, plus the status
// labels shared with Pipeline and a render of the generator's form fields.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { COLUMN_LABEL } from '../src/stages/pipeline/pipeline-model';
import { STATUS_LABEL, atsTone, launchPlan, statusLabel } from '../src/stages/resumes/resumes-model';
import type { Application } from '../src/api';
import '../src/stages/resumes/hud-generator';
import { deep, fakeFetch, until } from './fake-fetch';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const stage = read('src/stages/resumes/hud-stage-resumes.ts');
// The Resumes chat is the global assistant now (add-assistant 7.1).
const chat = read('src/components/hud-assistant.ts');
const gen = read('src/stages/resumes/hud-generator.ts');
const steps = read('src/tutorials/catalogue/resumes/steps.ts');
const all = [stage, chat, gen];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('polish G3: mission status', () => {
  it('labels are capitalised and shared with Pipeline (plus Archived)', () => {
    for (const [k, v] of Object.entries(COLUMN_LABEL)) expect(STATUS_LABEL[k as keyof typeof STATUS_LABEL]).toBe(v);
    expect(statusLabel('archived')).toBe('Archived');
    expect(statusLabel('interview')).toBe('Interview');
  });

  it('is a small sl-select (no native select left in the stage)', () => {
    expect(stage).not.toMatch(/<select\b/);
    expect(stage).toMatch(/<sl-select[^>]*size="small"[^>]*data-testid="status-select"|<sl-select[^>]*data-testid="status-select"[^>]*size="small"/s);
    expect(stage).toContain('${statusLabel(st)}');
  });
});

describe('polish G3: segmented choices', () => {
  it('Pages is an sl-radio-group of sl-radio-buttons', () => {
    expect(stage).toMatch(/<sl-radio-group[^>]*data-testid="pages-select"/s);
    expect(stage).toMatch(/<sl-radio-button value="auto"/);
  });

  it('PDF / Edit text is an sl-radio-group; the tutorial reads `checked`, not aria-pressed', () => {
    expect(stage).toMatch(/<sl-radio-group[^>]*data-testid="doc-tabs"/s);
    expect(stage).toMatch(/<sl-radio-button[^>]*data-testid="doc-tab-pdf"/s);
    expect(stage).toMatch(/<sl-radio-button[^>]*data-testid="doc-tab-edit"/s);
    expect(steps).not.toContain("'aria-pressed'");
    expect(steps).toContain("hasAttribute('checked')");
  });
});

describe('polish G3: batch file, mission list, chat picker', () => {
  it('the file input is hidden and chosen from a paperclip .btn; the file name is a chip', () => {
    expect(stage).toMatch(/<input[^>]*type="file"[^>]*hidden|<input[^>]*hidden[^>]*type="file"/s);
    expect(stage).toMatch(/data-testid="batch-choose"/);
    expect(stage).toMatch(/data-testid="batch-file-name"/);
    expect(stage).not.toMatch(/<label class="check" for="batch-file">/);
  });

  it('batch rows use input.check in label.check-row', () => {
    expect(stage).toMatch(/class="batch-item check-row"/);
    expect(stage).toMatch(/type="checkbox"\s+class="check"/);
  });

  it('the open mission is aria-current, not aria-pressed; its title has an sl-tooltip', () => {
    expect(stage).toMatch(/aria-current=\$\{this\.active === a\.id \? 'true' : nothing\}/);
    expect(stage).not.toMatch(/data-testid="open-btn"[\s\S]{0,200}aria-pressed/);
    expect(stage).toMatch(/<sl-tooltip[^>]*data-testid="mission-title-tip"/);
  });

  it('the open resume is the assistant context (remove-ask-claude-entry-points); its thread picker is a small sl-select', () => {
    expect(stage).toMatch(/setAssistantItem\(a \? \{ kind: 'application', id: a\.id, label: a\.job \} : null\)/);
    expect(chat).not.toMatch(/<select\b/);
    expect(chat).toMatch(/<sl-select[\s\S]{0,80}size="small"[\s\S]{0,80}data-testid="assistant-thread"/);
  });
});

describe('polish G3: one spinner, one focus, shared form styles', () => {
  it('no local spinner, keyframes or legacy focus ring in the Resumes files', () => {
    for (const src of all) {
      expect(src).not.toContain('class="spinner"');
      expect(src).not.toContain('var(--focus-ring)');
    }
    expect(gen).not.toMatch(/@keyframes/);
    expect(gen).not.toMatch(/\n\s*\.spin \{/);
  });

  it('icon-only buttons carry an sl-tooltip, not a title', () => {
    for (const id of ['fullscreen-btn', 'open-new-tab', 'source-link']) {
      const at = stage.indexOf(`data-testid="${id}"`);
      expect(at, id).toBeGreaterThan(0);
      const before = stage.slice(Math.max(0, at - 400), at);
      expect(before, id).toContain('<sl-tooltip');
    }
  });

  it('the generator and the command bar use formStyles', () => {
    expect(gen).toContain('formStyles');
    expect(stage).toContain('formStyles');
  });
});

describe('polish G3: generator form (rendered)', () => {
  const app = { id: 'a', job: 'Job a', slug: 'a', status: 'generated', notes: '', created_ms: 0 } as unknown as Application;

  it('Polish is a switch with linked help; questions have a label, linked help and error', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [] }) });
    const el = document.createElement('hud-generator') as HTMLElement & { show: (a: Application, k: string) => void; updateComplete: Promise<boolean> };
    document.body.append(el);
    await el.updateComplete;
    el.show(app, 'answers');
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-polish"]')).not.toBeNull());
    const box = deep<HTMLInputElement>(el.shadowRoot!, '[data-testid="gen-polish"]')!;
    expect(box.localName).toBe('sl-switch');
    // Shoelace links help-text to the switch (aria-describedby inside its shadow root).
    // ui-concise-instructions: a short help-text slot; the full text (fact-checked) is its info tip.
    const polishHelp = box.querySelector('[slot="help-text"]')!;
    expect(polishHelp.textContent).toMatch(/never your contact details/);
    expect(polishHelp.querySelector('hud-info-tip')!.getAttribute('text')).toMatch(/fact-checked/);
    const q = deep<HTMLTextAreaElement>(el.shadowRoot!, '[data-testid="gen-questions"]')!;
    expect(q.classList.contains('field-input')).toBe(true);
    expect(q.closest('.field')).not.toBeNull();
    const help = q.getAttribute('aria-describedby') ?? '';
    expect(help).toContain('gen-questions-help');
    expect(deep(el.shadowRoot!, '#gen-questions-help')?.classList.contains('field-help')).toBe(true);
    expect(deep(el.shadowRoot!, 'label[for="gen-questions"]')?.classList.contains('field-label')).toBe(true);
  });
});

// ---------------------------------------------------------------- p2 audit (round 16) findings

describe('polish G3 p2: model', () => {
  it('p2-7: one ATS tone for the gauge and the card, on the 95% target', () => {
    expect(atsTone(97)).toBe('ok');
    expect(atsTone(95)).toBe('ok');
    expect(atsTone(85)).toBe('mid');
    expect(atsTone(60)).toBe('low');
    expect(stage.match(/atsTone\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(stage).not.toMatch(/m >= 85 \? '' : m >= 65/);
  });

  it('p2-2: a link that is not http(s) is refused at the link field (no native validation)', () => {
    const r = launchPlan({ url: 'acme.com/jobs/1', text: '', job: '', mode: 'jd', panelOpen: false, headline: '', pages: '' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.field).toBe('url');
    expect(launchPlan({ url: 'https://acme.com/jobs/1', text: '', job: '', mode: 'jd', panelOpen: false, headline: '', pages: '' }).ok).toBe(true);
    expect(stage).toMatch(/<form[^>]*novalidate/);
  });
});

describe('polish G3 p2: stage markup', () => {
  it('p2-1: the JD grid is one column in a narrow container', () => {
    expect(stage).toMatch(/@container \(max-width: 700px\) \{[^}]*\.jd-grid \{\s*grid-template-columns: minmax\(0, 1fr\)/);
  });
  it('p2-5: the empty preview is centred and offers Paste a job link', () => {
    expect(stage).toMatch(/data-testid="preview-empty-cta"/);
    expect(stage).toMatch(/\.preview-empty \{[^}]*place-content: center/);
  });
  it('p2-6: no "Source: pasted JD" without an open mission', () => {
    expect(stage).toMatch(/r\?\.source[\s\S]{0,400}: a\s*\?\s*'Source: pasted JD'/);
  });
  it('p2-9: Full screen and new tab fold into a More menu when the stage is narrow', () => {
    expect(stage).toMatch(/data-testid="preview-more"/);
    expect(stage).toMatch(/<sl-menu-item[^>]*data-testid="fullscreen-btn"/);
    expect(stage).toMatch(/<sl-menu-item[^>]*data-testid="open-new-tab"/);
  });
  it('p2-11/p2-18: card meta at fs-sm with a hover state; the preview panel padding is --sp-4', () => {
    expect(stage).toMatch(/\.mcard \.meta \{[^}]*font-size: var\(--fs-sm\)/);
    expect(stage).toMatch(/\.mcard:hover \{/);
    expect(stage).toMatch(/\.preview-panel \{[^}]*padding: var\(--sp-4\)/);
  });
  it('p2-12: Save for this resume is the primary of the line editor', () => {
    expect(stage).toMatch(/class="btn sm primary" data-testid="line-save-resume"/);
  });
  it('p2-16: the shortcut hints are hidden on touch', () => {
    expect(stage).toMatch(/@media \(hover: none\)[^{]*\{\s*\.cmd-tools \.keys \{\s*display: none/);
  });
  it('p2-17: Process all is primary; select-all is an indeterminate sl-checkbox', () => {
    expect(stage).toMatch(/class="btn sm primary" data-testid="batch-process-all"/);
    expect(stage).toMatch(/<sl-checkbox[\s\S]{0,120}data-testid="batch-select-all"[\s\S]{0,200}\?indeterminate/);
    expect(stage).not.toContain('>Toggle all<');
  });
  it('controls: Paste JD / Describe / Attach are one segmented group', () => {
    expect(stage).toMatch(/class="seg" role="group" aria-label="Start from"/);
  });
});

describe('polish G3 p2: chat and generator', () => {
  it('p2-13: quick prompts are sentence-case pill suggestions', () => {
    expect(chat).toMatch(/class="suggest"/);
    expect(chat).toMatch(/\.suggest \{[^}]*border-radius: var\(--radius-pill\)[^}]*text-transform: none/s);
  });
  it('p2-10: the generator actions sit in the drawer footer (primary last); confirms put the action last', () => {
    expect(gen).toMatch(/<div slot="footer" class="gen-foot" data-testid="gen-foot">/);
    const foot = gen.slice(gen.indexOf('renderDocFoot(d: GeneratedDoc) {'), gen.indexOf('renderApproveConfirm() {'));
    expect(foot.indexOf('gen-new')).toBeLessThan(foot.indexOf('data-testid="gen-approve"'));
    expect(foot.indexOf('gen-edit')).toBeLessThan(foot.indexOf('data-testid="gen-approve"'));
    const row = gen.slice(gen.indexOf('renderApproveConfirm() {'));
    expect(row.indexOf('gen-approve-cancel')).toBeLessThan(row.indexOf('gen-approve-confirm'));
    const rep = gen.slice(gen.indexOf('gen-replace-confirm'));
    expect(rep.indexOf('gen-replace-no')).toBeLessThan(rep.indexOf('gen-replace-yes'));
  });
  it('p2-14/p2-15: answers as a 2-column grid with the shared section label; one spinner in progress', () => {
    expect(gen).toMatch(/ul\.items li \{[^}]*grid-template-columns/);
    expect(gen).toMatch(/<h3 class="panel-title"/);
    const prog = gen.slice(gen.indexOf('renderProgress() {'), gen.indexOf('renderDoc('));
    expect(prog.match(/class="spin"/g)?.length).toBe(1);
    expect(gen).toMatch(/ol\.steps li \.ico \{[^}]*width: 1em/);
  });
  it('controls: Polish is an sl-switch with help text', () => {
    expect(gen).toMatch(/<sl-switch[^>]*data-testid="gen-polish"/s);
    expect(gen).toMatch(/<div slot="help-text">/);
  });
});
