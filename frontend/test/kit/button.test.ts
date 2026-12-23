import { afterEach, describe, expect, it } from 'vitest';
import '../../src/components/hud-button';
import { assertButtonProps, type HudButton } from '../../src/components/hud-button';
import { $, mount } from '../helpers';

afterEach(() => { document.body.innerHTML = ''; });

describe('hud-button', () => {
  it('icon-only without a label throws', () => {
    expect(() => assertButtonProps({ iconOnly: true, label: '' })).toThrow(/icon-only hud-button needs a label/);
    expect(() => assertButtonProps({ iconOnly: true, label: 'Close' })).not.toThrow();
    expect(() => assertButtonProps({ iconOnly: false, label: '' })).not.toThrow();
  });

  it('icon-only buttons are named by their label', async () => {
    const el = await mount<HudButton>('<hud-button icon-only icon="x-lg" label="Close"></hud-button>');
    expect($(el, 'button').getAttribute('aria-label')).toBe('Close');
  });

  it('renders the variant as a class and a native button (type=button)', async () => {
    const el = await mount<HudButton>('<hud-button variant="primary">Launch</hud-button>');
    const b = $(el, 'button');
    expect(b.classList.contains('primary')).toBe(true);
    expect(b.getAttribute('type')).toBe('button');
  });

  it('disabled reaches the native button', async () => {
    const el = await mount<HudButton>('<hud-button disabled>Go</hud-button>');
    expect(($(el, 'button') as HTMLButtonElement).disabled).toBe(true);
  });
});
