// Rovo MCP tools (see "action" + "rovo:mcp" in manifest.yml).
// Each handler gets (payload, context). Inputs come from an LLM, so every
// issue key is checked against the calling user's own Jira permissions.
import { isDone, userCanSee, addComment } from './jira';
import { listTripwires, saveTripwire, getTripwire } from './store';
import { fire } from './triggers';

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const accountIdOf = (context) => context?.principal?.accountId ?? context?.accountId;

/** Returns an error string when a key is malformed or hidden from the user. */
async function checkKey(name, key) {
  if (!KEY.test(key ?? '')) return `${name} must be a Jira issue key like PAY-12, got "${key}".`;
  if (!(await userCanSee(key))) return `Issue ${key} does not exist or you cannot view it.`;
  return null;
}

/** Compact view of a tripwire for agents. */
const brief = (tw) => ({
  id: tw.id, state: tw.state, writtenOn: tw.sourceKey, firesWhenDone: tw.watchKey,
  promise: tw.quote, followUp: tw.firedIssueKey ?? null,
});

/** tripwire-arm: an agent records a temporary hack and the issue that ends it. */
export async function mcpArm(payload, context) {
  const { issueKey, watchKey, task } = payload;
  const err = (await checkKey('issueKey', issueKey)) ?? (await checkKey('watchKey', watchKey));
  if (err) return { ok: false, error: err };
  if (issueKey === watchKey) return { ok: false, error: 'issueKey and watchKey must differ.' };
  if (!task?.trim()) return { ok: false, error: 'task must describe what to do when watchKey is done.' };

  const id = `${issueKey}-mcp-${Date.now()}`;
  const tw = {
    id, state: 'ARMED', sourceKey: issueKey, commentId: null,
    quote: `${task.trim()} (once ${watchKey} is done)`, watchKey,
    ownerAccountId: accountIdOf(context), createdAt: Date.now(),
    armedAt: Date.now(), armedBy: accountIdOf(context), via: 'mcp',
  };
  await saveTripwire(tw);
  // Leave a trace in Jira so the hack is visible to humans, not just the agent.
  await addComment(issueKey, `Tripwire armed by an AI agent: "${tw.quote}"`);
  if (await isDone(watchKey)) {
    await fire(tw);
    return { ok: true, firedImmediately: true, tripwire: brief(await getTripwire(id)) };
  }
  return { ok: true, tripwire: brief(tw) };
}

/** tripwire-list: tripwires on or watching an issue, or all visible ones. */
export async function mcpList(payload) {
  const { issueKey, state } = payload;
  if (issueKey && !KEY.test(issueKey)) return { ok: false, error: `Bad issue key "${issueKey}".` };
  let list = (await listTripwires()).filter((tw) => tw.state !== 'DISMISSED');
  if (issueKey) list = list.filter((tw) => tw.sourceKey === issueKey || tw.watchKey === issueKey);
  if (state) list = list.filter((tw) => tw.state === state.toUpperCase());
  const keys = [...new Set(list.map((tw) => tw.sourceKey))];
  const visible = new Set();
  await Promise.all(keys.map(async (k) => { if (await userCanSee(k)) visible.add(k); }));
  return { ok: true, tripwires: list.filter((tw) => visible.has(tw.sourceKey)).slice(0, 50).map(brief) };
}

/** tripwire-check: what fires if this issue is closed? Run before finishing work. */
export async function mcpCheck(payload) {
  const err = await checkKey('issueKey', payload.issueKey);
  if (err) return { ok: false, error: err };
  const watching = (await mcpList({ issueKey: payload.issueKey, state: 'ARMED' })).tripwires
    .filter((tw) => tw.firesWhenDone === payload.issueKey);
  return {
    ok: true, issueKey: payload.issueKey, isDone: await isDone(payload.issueKey),
    armedTripwiresWatchingIt: watching,
    note: watching.length ? 'Closing this issue will create follow-up tickets for these promises.' : 'No promises depend on this issue.',
  };
}
