/**
 * "Why this ranks": a disclosure button (aria-expanded / aria-controls) and the region it opens.
 * Only facts from the server's explanation: fixed feature labels, values as text, profile skills,
 * listing skills the profile lacks (gaps, never added to the resume) and fixed penalty phrases.
 */
import { html, nothing, type TemplateResult } from 'lit';
import { widthPct } from '../../lib/style-props';
import { featurePoints, unitPct, whySummary, type JobListing } from './jobs-model';

export interface WhyParts {
  toggle: TemplateResult;
  panel: TemplateResult;
}

const tags = (items: readonly string[], tone: string) => items.map((m) => html`<hud-chip tone=${tone}>${m}</hud-chip>`);

export function renderWhy(l: JobListing, open: boolean, id: string, onToggle: () => void): WhyParts | null {
  const e = l.explanation;
  if (!e || !Array.isArray(e.features)) return null;
  const learned = e.ranking === 'learned';
  const rr = l.rerank;
  const gaps = e.gaps ?? [];
  const also = e.missing ?? [];
  const toggle = html`<button type="button" class="btn sm ghost info" data-testid="job-why-toggle" data-tutorial="job-why-toggle" aria-expanded=${open ? 'true' : 'false'} aria-controls=${id} @click=${onToggle}>
    Why this ranks<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
  </button>`;
  const panel = html`<div class="why" id=${id} role="region" aria-label="Why ${l.title} ranks here" data-testid="job-why" data-tutorial-result ?hidden=${!open}>
    <p class="why-sum">${whySummary(e)}</p>
    ${learned
      ? html`<div class="why-group" data-testid="why-learned">
          <span class="why-h">Learned from your feedback</span>
          <span>Each number is the learned weight × the value; a minus pulls the listing down. Only these 8 signals are used.</span>
        </div>`
      : nothing}
    ${rr
      ? html`<div class="why-group" data-testid="why-rerank">
          <span class="why-h">Reranked by Claude</span>
          <span>${rr.reason} (${rr.from === rr.to ? `kept at #${rr.to}` : `was #${rr.from}, now #${rr.to}`}; checked for invented facts, score unchanged)</span>
        </div>`
      : nothing}
    <ul class="why-features" data-testid="why-features" aria-label=${learned ? 'Ranking features, largest learned weight × value first' : 'Ranking features, largest share first'}>
      ${e.features.map(
        (f) => html`<li>
          <span class="why-label">${f.label}</span>
          <span class="why-bar" aria-hidden="true"><span ${widthPct(Math.round((Number(f.value) || 0) * 100))}></span></span>
          <span class="why-val">${unitPct(f.value)}</span>
          <span class="why-pts">${featurePoints(f, learned)}</span>
        </li>`,
      )}
    </ul>
    <div class="why-group" data-testid="why-matched">
      <span class="why-h">You match</span>
      ${(e.matched ?? []).length ? tags(e.matched ?? [], 'ok') : html`<span class="why-none">None of your profile skills are named</span>`}
    </div>
    <div class="why-group" data-testid="why-gaps">
      <span class="why-h">Gaps (not added to your resume)</span>
      ${gaps.length ? html`<span class="sr">Required: </span>${tags(gaps, 'bad')}` : html`<span class="why-none">No required skill missing</span>`}
      ${also.length
        ? html`<div class="why-also" data-testid="why-also"><span class="why-also-h">Also named (not required)</span>${tags(also, 'neutral')}</div>`
        : nothing}
    </div>
    ${(e.penalties ?? []).length
      ? html`<div class="why-group" data-testid="why-penalties"><span class="why-h">Pulled down by</span>${tags(e.penalties ?? [], 'warn')}</div>`
      : nothing}
  </div>`;
  return { toggle, panel };
}
