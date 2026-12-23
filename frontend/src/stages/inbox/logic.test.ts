import { describe, expect, it } from 'vitest';
import type { PipelineSentiment } from '../../lib/outreach-api';
import { checkMessage, labelText, netPercent, sentimentKpis } from './logic';

const summary = (extra: Partial<PipelineSentiment> = {}): PipelineSentiment => ({
  contacted: 1,
  replied: 1,
  response_rate: 1,
  median_hours_to_reply: null,
  by_label: { interview: 1 },
  net_sentiment: 0.8,
  ...extra,
});

describe('inbox logic', () => {
  it('labels read as words', () => {
    expect(labelText('auto_reply')).toBe('auto reply');
    expect(labelText('interview')).toBe('interview');
    expect(labelText(null)).toBe('neutral');
  });

  it('the KPIs: replies of contacted, rate, median reply time, net sentiment with its sign', () => {
    expect(sentimentKpis(summary())).toEqual([
      { k: 'Response', v: '1 of 1 replied' },
      { k: 'Rate', v: '100%' },
      { k: 'Median reply', v: '—' },
      { k: 'Net sentiment', v: '+0.80' },
    ]);
    expect(sentimentKpis(summary({ replied: 1, contacted: 4, response_rate: 0.25, median_hours_to_reply: 26.4, net_sentiment: -1.7 }))).toEqual([
      { k: 'Response', v: '1 of 4 replied' },
      { k: 'Rate', v: '25%' },
      { k: 'Median reply', v: '26h' },
      { k: 'Net sentiment', v: '-1.00' },
    ]);
  });

  it('netPercent places -1..+1 on 0..100, clamped', () => {
    expect(netPercent(-1)).toBe(0);
    expect(netPercent(0)).toBe(50);
    expect(netPercent(1)).toBe(100);
    expect(netPercent(5)).toBe(100);
  });

  it('the check result says how many replies are new', () => {
    expect(checkMessage({ new: 0, checked: 3 })).toBe('No new replies');
    expect(checkMessage({ new: 1, checked: 3 })).toBe('1 new reply');
    expect(checkMessage({ new: 2, checked: 3 })).toBe('2 new replies');
  });
});
