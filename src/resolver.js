// Backend for both UI modules (issue panel + global page).
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { getTripwire, saveTripwire, listTripwires } from './store';
import { isDone } from './jira';
import { fire } from './triggers';

const resolver = new Resolver();

/** Can the current user see this issue? asUser applies Jira's own permissions. */
async function userCanSee(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
  return res.ok;
}

/** Issue panel: tripwires written on this issue or watching it. */
resolver.define('listForIssue', async ({ context }) => {
  const key = context.extension.issue.key;
  const mine = (await listTripwires()).filter((tw) => tw.sourceKey === key || tw.watchKey === key);
  // Tripwires watching this issue may come from issues the user cannot open: hide those.
  const checks = await Promise.all(mine.map((tw) => tw.sourceKey === key || userCanSee(tw.sourceKey)));
  return mine.filter((_, i) => checks[i]);
});

/** Global page: every tripwire whose source issue the user can see. */
resolver.define('listAll', async () => {
  const all = (await listTripwires()).filter((tw) => tw.state !== 'DISMISSED');
  const keys = [...new Set(all.map((tw) => tw.sourceKey))];
  const visible = new Set();
  // shortcut: one permission check per source issue; batch via JQL search if lists grow large.
  await Promise.all(keys.map(async (k) => { if (await userCanSee(k)) visible.add(k); }));
  return all.filter((tw) => visible.has(tw.sourceKey));
});

/** Loads a tripwire only if it belongs to the issue the panel is open on. */
async function loadForPanel(id, context) {
  const tw = await getTripwire(id);
  if (!tw || tw.sourceKey !== context.extension.issue.key) throw new Error('Tripwire not found on this issue');
  return tw;
}

/** Human confirms the detection. Fires at once if the condition is already met. */
resolver.define('arm', async ({ payload, context }) => {
  const tw = await loadForPanel(payload.id, context);
  if (tw.state !== 'DETECTED') return tw;
  // Arming reveals when the watched issue completes, so the user must be able to see it.
  if (!(await userCanSee(tw.watchKey))) throw new Error(`You cannot view ${tw.watchKey}`);
  const armed = { ...tw, state: 'ARMED', armedAt: Date.now(), armedBy: context.accountId };
  await saveTripwire(armed);
  if (await isDone(armed.watchKey)) await fire(armed);
  return getTripwire(tw.id);
});

resolver.define('dismiss', async ({ payload, context }) => {
  const tw = await loadForPanel(payload.id, context);
  const dismissed = { ...tw, state: 'DISMISSED' };
  await saveTripwire(dismissed);
  return dismissed;
});

export const handler = resolver.getDefinitions();
