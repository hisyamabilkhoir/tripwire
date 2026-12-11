// Rovo MCP tools (see "action" + "rovo:mcp" in manifest.yml).
// Each handler gets (payload, context). Inputs come from an LLM, so every
// issue key is checked against the calling user's own Jira permissions.
import { isDone, isMet, userCanSee, userHas, addComment, filterVisible } from './jira';
import { conditionText, isIsoDate, todayUtc } from './condition';
import { listTripwires, listWatching, saveTripwire, getTripwire } from './store';
import { fire } from './triggers';

// Arming leads to an app-made comment and follow-up issue in the source project.
export const ARM_PERMISSIONS = ['ADD_COMMENTS', 'CREATE_ISSUES'];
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
  id: tw.id, state: tw.state, writtenOn: tw.sourceKey, firesWhen: conditionText(tw),
  promise: tw.quote, followUp: tw.firedIssueKey ?? null,
});

/** Turns the arm inputs into exactly one condition, or an error string. */
export async function parseCondition({ issueKey, watchKey, version, date }) {
  const given = [watchKey, version, date].filter((v) => v?.trim?.());
  if (given.length !== 1) return { error: 'Give exactly one of watchKey, version or date.' };
  if (watchKey) {
    const err = await checkKey('watchKey', watchKey);
    if (err) return { error: err };
    if (watchKey === issueKey) return { error: 'A promise cannot wait on its own issue: issueKey and watchKey must differ.' };
    return { cond: { watchKey } };
  }
  if (version) return { cond: { watchVersion: version.trim().slice(0, 50) } };
  if (!isIsoDate(date)) return { error: `date must be YYYY-MM-DD, got "${date}".` };
  if (date < todayUtc()) return { error: 'date is in the past.' };
  return { cond: { watchDate: date } };
}

/** tripwire-arm: an agent records a temporary hack and the issue that ends it. */
export async function mcpArm(payload, context) {
  const { issueKey, task } = payload;
  const err = await checkKey('issueKey', issueKey);
  if (err) return { ok: false, error: err };
  const { cond, error } = await parseCondition(payload);
  if (error) return { ok: false, error };
  if (!(await userHas(issueKey, ARM_PERMISSIONS))) {
    return { ok: false, error: `You need permission to comment and create issues in ${issueKey}'s project.` };
  }
  if (!task?.trim()) return { ok: false, error: 'task must describe what to do once the condition is met.' };

  const id = `${issueKey}-mcp-${Date.now()}`;
  const tw = {
    id, state: 'ARMED', sourceKey: issueKey, commentId: null,
    task: task.trim().slice(0, 200), ...cond,
    ownerAccountId: accountIdOf(context), createdAt: Date.now(),
    armedAt: Date.now(), armedBy: accountIdOf(context), via: 'mcp',
  };
  tw.quote = `${tw.task} (once ${conditionText(tw)})`;
  await saveTripwire(tw);
  // Leave a trace in Jira so the hack is visible to humans, not just the agent.
  await addComment(issueKey, `Tripwire armed by an AI agent: "${tw.quote}"`);
  if (await isMet(tw)) {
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
  return { ok: true, tripwires: (await filterVisible(list)).slice(0, 50).map(brief) };
}

/** tripwire-check: what fires if this issue is closed? Run before finishing work. */
export async function mcpCheck(payload) {
  const err = await checkKey('issueKey', payload.issueKey);
  if (err) return { ok: false, error: err };
  const armed = (await listWatching(payload.issueKey)).filter((tw) => tw.state === 'ARMED');
  const watching = (await filterVisible(armed, [payload.issueKey])).map(brief);
  return {
    ok: true, issueKey: payload.issueKey, isDone: await isDone(payload.issueKey),
    armedTripwiresWatchingIt: watching,
    note: watching.length ? 'Closing this issue will create follow-up tickets for these promises.' : 'No promises depend on this issue.',
  };
}

/** tripwire-disarm: cancel a tripwire that is no longer needed, e.g. the hack is already gone. */
export async function mcpDisarm(payload, context) {
  const { id, reason } = payload;
  const found = typeof id === 'string' ? await getTripwire(id) : null;
  // Same answer for "missing" and "hidden", so ids cannot be probed.
  const [tw] = found ? await filterVisible([found]) : [];
  if (!tw) return { ok: false, error: `No tripwire with id "${id}". Use tripwire-list to find ids.` };
  if (!['DETECTED', 'ARMED'].includes(tw.state)) return { ok: false, error: `This tripwire is ${tw.state} and cannot be disarmed.` };
  if (!(await userHas(tw.sourceKey, ARM_PERMISSIONS))) {
    return { ok: false, error: `You need permission to comment and create issues in ${tw.sourceKey}'s project.` };
  }
  const why = reason?.replace(/\s+/g, ' ').trim().slice(0, 200);
  const dismissed = { ...found, state: 'DISMISSED', dismissedBy: accountIdOf(context), dismissReason: why || 'Disarmed by an AI agent' };
  await saveTripwire(dismissed);
  // Leave a trace for humans. Only the condition is repeated, not the promise text.
  await addComment(tw.sourceKey, `Tripwire disarmed by an AI agent: it will no longer fire when ${conditionText(tw)}.${why ? ` Reason: ${why}` : ''}`);
  return { ok: true, tripwire: brief({ ...tw, state: 'DISMISSED' }) };
}
