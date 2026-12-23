import { beforeEach, describe, expect, it } from 'vitest';
import { stageBadges } from './badges';
import { outreachStore } from './outreach-store';
import { fakeFetch } from '../../test/fake-fetch';

const overview = { contacts: [], emails: [], replies: [], due_follow_ups: ['e1'], sent_today: 0, unseen_replies: 2, settings: { configured: false } };

beforeEach(() => outreachStore.reset());

describe('outreach store (shared by Outreach, Inbox and the Gmail settings)', () => {
  it('one refresh at a time: concurrent callers share the same requests', async () => {
    const f = fakeFetch({ 'GET /api/outreach': () => overview, 'GET /api/applications': () => [] });
    await Promise.all([outreachStore.refresh(), outreachStore.refresh()]);
    expect(f.calls.filter((c) => c.path === '/api/outreach')).toHaveLength(1);
    expect(outreachStore.state.get().data?.unseen_replies).toBe(2);
  });

  it('publishes the sidebar badges: follow-ups due (Outreach) and unseen replies (Inbox)', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview, 'GET /api/applications': () => [] });
    await outreachStore.refresh();
    expect(stageBadges.get()).toMatchObject({ outreach: 1, inbox: 2 });
  });

  it('a failed load keeps the last data and records the error; a later success clears it', async () => {
    let fail = false;
    fakeFetch({ 'GET /api/outreach': () => (fail ? { status: 500, body: { error: 'boom' } } : overview), 'GET /api/applications': () => [] });
    await outreachStore.refresh();
    fail = true;
    await outreachStore.refresh();
    expect(outreachStore.state.get().error?.message).toContain('boom');
    expect(outreachStore.state.get().data).not.toBeNull();
    fail = false;
    await outreachStore.refresh();
    expect(outreachStore.state.get().error).toBeNull();
  });

  it('tells other stages when applications may have changed (a send moves a mission to applied)', async () => {
    let heard = 0;
    window.addEventListener('hud-applications-changed', () => heard++);
    outreachStore.applicationsChanged();
    expect(heard).toBe(1);
  });
});
