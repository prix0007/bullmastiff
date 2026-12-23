import { noChange } from 'lit';
import { Directive, directive, PartType, type AttributePart, type PartInfo } from 'lit/directive.js';
import { ref } from 'lit/directives/ref.js';

/**
 * Inline style values that respect the strict CSP (style-src 'self', no 'unsafe-inline'): every
 * value is set through the CSSOM (`style.setProperty`), never as a `style="…"` attribute. Lit's
 * own `styleMap` writes the attribute on its first render, which the CSP blocks (p4 T2a review).
 * Use it only on a `style` attribute: `style=${styleProps({ left: '4px' })}`.
 */
class StyleProps extends Directive {
  private keys = new Set<string>();

  constructor(info: PartInfo) {
    super(info);
    if (info.type !== PartType.ATTRIBUTE || info.name !== 'style') throw new Error('styleProps belongs on a style attribute');
  }

  render(_props: Readonly<Record<string, string>>): typeof noChange {
    return noChange;
  }

  override update(part: AttributePart, [props]: [Readonly<Record<string, string>>]): typeof noChange {
    const style = part.element.style;
    for (const k of this.keys) if (!(k in props)) style.removeProperty(k);
    for (const [k, v] of Object.entries(props)) style.setProperty(k, v);
    this.keys = new Set(Object.keys(props));
    return noChange;
  }
}

export const styleProps = directive(StyleProps);

/** A width from data (bars, meters) as a percentage, set through the CSSOM: `<i ${widthPct(40)}></i>`. */
export const widthPct = (pct: number) =>
  ref((el) => {
    if (el instanceof HTMLElement) el.style.setProperty('width', `${Math.max(0, Math.min(100, pct))}%`);
  });
