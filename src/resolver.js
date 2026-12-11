// Backend for both UI modules (issue panel + global page).
import Resolver from '@forge/resolver';
import { getTripwire, saveTripwire, listTripwires, listWatching, listWrittenOn } from './store';
import { isMet, userCanSee, userHas, filterVisible } from './jira';
import { ARM_PERMISSIONS } from './mcp';
import { fire } from './triggers';

const resolver = new Resolver();

/** Issue panel: tripwires written on this issue or watching it. */
resolver.define('listForIssue', async ({ context }) => {
  const key = context.extension.issue.key;
  const [written, watching] = await Promise.all([listWrittenOn(key), listWatching(key)]);
  const mine = [...new Map([...written, ...watching].map((tw) => [tw.id, tw])).values()];
  return filterVisible(mine, [key]);
});

/** Global page: every tripwire whose source issue the user can see. */
resolver.define('listAll', async () => {
  const all = (await listTripwires()).filter((tw) => tw.state !== 'DISMISSED');
  return filterVisible(all);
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
  if (tw.watchKey && !(await userCanSee(tw.watchKey))) throw new Error(`You cannot view ${tw.watchKey}`);
  if (!(await userHas(tw.sourceKey, ARM_PERMISSIONS))) throw new Error('You need permission to comment and create issues here');
  const armed = { ...tw, state: 'ARMED', armedAt: Date.now(), armedBy: context.accountId };
  await saveTripwire(armed);
  if (await isMet(armed)) await fire(armed);
  return getTripwire(tw.id);
});

resolver.define('dismiss', async ({ payload, context }) => {
  const tw = await loadForPanel(payload.id, context);
  if (!['DETECTED', 'ARMED'].includes(tw.state)) return tw;
  // Dismissing or disarming discards someone's promise, so it needs the same rights as arming.
  if (!(await userHas(tw.sourceKey, ARM_PERMISSIONS))) throw new Error('You need permission to comment and create issues here');
  const dismissed = { ...tw, state: 'DISMISSED' };
  await saveTripwire(dismissed);
  return dismissed;
});

export const handler = resolver.getDefinitions();
