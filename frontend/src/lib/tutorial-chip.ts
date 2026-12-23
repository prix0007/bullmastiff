import { html, nothing, type TemplateResult } from 'lit';
import '@shoelace-style/shoelace/dist/components/tag/tag.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { styleProps } from './style-props';

/**
 * The "Tutorial" chip on a demo item (add-feature-tutorials D27, T2c): every demo contact, reply,
 * recommender, letter, saved search and audit row shown during a tutorial carries it, so demo data
 * never reads as the user's own. Polish G9 (p8-16): ONE demo chip everywhere, a small neutral
 * sl-tag with the tutorials' mortarboard, no min-height of its own.
 */
export function tutorialChip(item: { tutorial?: boolean } | null | undefined, what = 'item'): TemplateResult | typeof nothing {
  return item?.tutorial ? demoChip(`Demo ${what} from the tutorial: not your data`) : nothing;
}

/** The demo chip itself, for a spot that builds its own hint (jobs, pipeline, bell, toasts). */
export function demoChip(hint: string, testid = 'tutorial-chip'): TemplateResult {
  return html`<sl-tag size="small" variant="neutral" class="tut-chip" data-testid=${testid} title=${hint}
    ><sl-icon name="mortarboard" aria-hidden="true" style=${styleProps({ 'margin-inline-end': 'var(--sp-1)' })}></sl-icon>Tutorial</sl-tag
  >`;
}
