// Arm / fire / disarm flow against in-memory Forge fakes.
// Run with: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { handler } = await import('../src/resolver.js');
const { onIssueUpdated, onIssueDeleted, onCommentDeleted, onVersionReleased, onSchedule } = await import('../src/triggers.js');
const { mcpArm, mcpCheck, mcpDisarm } = await import('../src/mcp.js');
const { getTripwire, saveTripwire, listWatching } = await import('../src/store.js');
const { HIDDEN } = await import('../src/jira.js');
const { extractPromises, LLM_CALLS_PER_DAY } = await import('../src/extract.js');

// ---- fake Jira site -------------------------------------------------------
let jira;

function resetJira() {
  jira = {
    done: new Set(),                 // issue keys in the Done status category
    hidden: new Set(),               // issue keys the current user cannot see
    security: {},                    // issue key -> security level id
    canSetSecurity: true,            // app may set issue security on new issues
    noTaskType: false,               // project has no "Task" issue type
    canArm: true,                    // user holds ADD_COMMENTS + CREATE_ISSUES
    failCreate: false,               // POST /issue always fails
    comment: {},                     // comment id -> 'restricted' | 'deleted' (default public)
    versions: { PLAT: [] },          // project key -> [{ name, released }]
    movedTo: {},                     // old issue key -> issue id it now resolves to
    created: [],                     // follow-up tickets
    comments: [],                    // comments posted by the app
    assigned: {},                    // issue key -> assignee account id
    links: [],                       // issue links created by the app
    labels: {},                      // issue key -> labels added after creation
    failAssign: false,               // owner cannot be assigned (no permission, deactivated)
  };
  globalThis.__jira = async (as, method, path, body) => {
    const url = new URL(path, 'https://site.test');
    const p = url.pathname;
    let m;
    if (p === '/rest/api/3/mypermissions') {
      const perms = Object.fromEntries(url.searchParams.get('permissions').split(',').map((k) => [k, { havePermission: jira.canArm }]));
      return { body: { permissions: perms } };
    }
    if (method === 'POST' && p === '/rest/api/3/issue') {
      const f = body.fields;
      if (jira.failCreate) return { status: 500, body: 'boom' };
      if (f.security && !jira.canSetSecurity) return { status: 400, body: { errors: { security: 'not allowed' } } };
      if (jira.noTaskType && f.issuetype.name === 'Task') return { status: 400, body: { errors: { issuetype: 'invalid' } } };
      const key = `PLAT-${900 + jira.created.length}`;
      jira.created.push({ key, fields: f });
      return { status: 201, body: { key } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment\/(\w+)$/))) {
      const state = jira.comment[m[2]];
      if (state === 'deleted' || (state === 'restricted' && as === 'user')) return { status: 404 };
      return { body: { id: m[2], visibility: state === 'restricted' ? { type: 'role', value: 'Developers' } : undefined } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/)) && method === 'POST') {
      jira.comments.push({ issueKey: m[1], body: body.body });
      return { status: 201, body: {} };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/)) && method === 'GET') {
      if (as === 'user' && jira.hidden.has(m[1])) return { status: 404 };
      const security = jira.security[m[1]] ? { id: jira.security[m[1]] } : null;
      return { body: { id: jira.movedTo[m[1]] ?? `id-${m[1]}`, fields: { issuetype: { id: '10001' }, security, status: { statusCategory: { key: jira.done.has(m[1]) ? 'done' : 'new' } } } } };
    }
    if (p === '/rest/api/3/issue/createmeta/PLAT/issuetypes') {
      return { body: { issueTypes: [{ id: '10003', subtask: true }, { id: '10004', subtask: false }] } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([A-Z]+)\/versions$/))) return { body: jira.versions[m[1]] ?? [] };
    if ((m = p.match(/^\/rest\/api\/3\/project\/(\d+)$/))) return { body: { key: 'PLAT' } };
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/assignee$/)) && method === 'PUT') {
      if (jira.failAssign) return { status: 400, body: { errorMessages: ['cannot be assigned'] } };
      jira.assigned[m[1]] = body.accountId;
      return { status: 204 };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/)) && method === 'PUT') {
      jira.labels[m[1]] = [...(jira.labels[m[1]] ?? []), ...body.update.labels.map((l) => l.add)];
      return { status: 204 };
    }
    if (p === '/rest/api/3/issueLink' && method === 'POST') {
      jira.links.push(body);
      return { status: 201 }; // Jira answers with an empty body
    }
    if (p === '/rest/api/3/serverInfo') return { body: { baseUrl: 'https://site.test' } };
    throw new Error(`Unexpected Jira call: ${as} ${method} ${path}`);
  };
}

// ---- helpers ----------------------------------------------------------------
const panel = (issueKey) => ({ extension: { issue: { key: issueKey } }, accountId: 'user-1' });

async function seed(fields) {
  const tw = {
    id: 'PLAT-7-100-0', state: 'DETECTED', sourceKey: 'PLAT-7', commentId: '100',
    quote: 'Remove the flag once PLAT-12 is done.', task: 'Remove the flag',
    watchKey: 'PLAT-12', ownerAccountId: 'owner-1', createdAt: 1,
    ...fields,
  };
  await saveTripwire(tw);
  return tw;
}

const statusChanged = (key) => ({ issue: { key }, changelog: { items: [{ field: 'status' }] } });
const textOf = (doc) => JSON.stringify(doc);

beforeEach(() => {
  globalThis.__kvs.clear();
  resetJira();
});

// ---- arm ----------------------------------------------------------------------
test('arm: DETECTED becomes ARMED and nothing fires while the watched issue is open', async () => {
  const tw = await seed();
  const result = await handler.arm({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'ARMED');
  assert.equal(result.armedBy, 'user-1');
  assert.equal(jira.created.length, 0);
});

test('arm: fires at once when the watched issue is already done', async () => {
  const tw = await seed();
  jira.done.add('PLAT-12');
  const result = await handler.arm({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'FIRED');
  assert.equal(result.firedIssueKey, 'PLAT-900');
  assert.equal(result.fireStartedAt, undefined);
  assert.equal(jira.created[0].fields.summary, '[Tripwire] Remove the flag');
  assert.equal(jira.created[0].fields.project.key, 'PLAT');
  assert.match(textOf(jira.created[0].fields.description), /Remove the flag once PLAT-12 is done/);
});

test('arm: refused without permission to comment and create issues', async () => {
  const tw = await seed();
  jira.canArm = false;
  await assert.rejects(handler.arm({ payload: { id: tw.id }, context: panel('PLAT-7') }), /permission/);
  assert.equal((await getTripwire(tw.id)).state, 'DETECTED');
});

test('arm: refused when the user cannot see the watched issue', async () => {
  const tw = await seed();
  jira.hidden.add('PLAT-12');
  await assert.rejects(handler.arm({ payload: { id: tw.id }, context: panel('PLAT-7') }), /cannot view PLAT-12/);
});

test('arm: a panel on another issue cannot arm it', async () => {
  const tw = await seed();
  await assert.rejects(handler.arm({ payload: { id: tw.id }, context: panel('PLAT-8') }), /not found/);
  assert.equal((await getTripwire(tw.id)).state, 'DETECTED');
});

// ---- fire -----------------------------------------------------------------------
test('fire: watched issue reaching Done creates one ticket and pings the owner', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  const fired = await getTripwire(tw.id);
  assert.equal(fired.state, 'FIRED');
  assert.equal(fired.firedIssueKey, 'PLAT-900');
  const ping = jira.comments.find((c) => c.issueKey === 'PLAT-7');
  assert.equal(ping.body.content[0].content[0].attrs.id, 'owner-1');

  // A repeated event must not create a second ticket.
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal(jira.created.length, 1);
});

test('fire: the ticket is assigned to the owner, linked to the source issue and labelled', async () => {
  await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal(jira.assigned['PLAT-900'], 'owner-1');
  assert.deepEqual(jira.links, [{ type: { name: 'Relates' }, inwardIssue: { key: 'PLAT-900' }, outwardIssue: { key: 'PLAT-7' } }]);
  assert.deepEqual(jira.labels['PLAT-900'], ['tripwire']);
});

test('fire: an owner who cannot be assigned still gets the ticket and the ping', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.failAssign = true;
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal((await getTripwire(tw.id)).state, 'FIRED');
  assert.equal(jira.links.length, 1);
  assert.ok(jira.comments.some((c) => c.issueKey === 'PLAT-7'));
});

test('fire: two events at the same moment create one ticket', async () => {
  await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  await Promise.all([onIssueUpdated(statusChanged('PLAT-12')), onIssueUpdated(statusChanged('PLAT-12'))]);
  assert.equal(jira.created.length, 1);
});

test('fire: status change to a non-done status does nothing', async () => {
  const tw = await seed({ state: 'ARMED' });
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal((await getTripwire(tw.id)).state, 'ARMED');
  assert.equal(jira.created.length, 0);
});

test('fire: DETECTED (not armed) tripwires never fire', async () => {
  const tw = await seed();
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal((await getTripwire(tw.id)).state, 'DETECTED');
});

test('fire: a failed ticket creation stays ARMED and the hourly run retries it', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  jira.failCreate = true;
  await assert.rejects(onIssueUpdated(statusChanged('PLAT-12')), /Jira POST failed/);
  const failed = await getTripwire(tw.id);
  assert.equal(failed.state, 'ARMED');

  // Pretend the attempt was 20 minutes ago, then let the hourly run pick it up.
  await saveTripwire({ ...failed, fireStartedAt: Date.now() - 20 * 60 * 1000 });
  jira.failCreate = false;
  await onSchedule();
  assert.equal((await getTripwire(tw.id)).state, 'FIRED');
  assert.equal(jira.created.length, 1);
});

test('fire: a crash after the ticket exists is retried without a second ticket', async () => {
  const tw = await seed({ state: 'ARMED', firedIssueKey: 'PLAT-50', fireStartedAt: Date.now() - 20 * 60 * 1000 });
  jira.done.add('PLAT-12');
  await onSchedule();
  const fired = await getTripwire(tw.id);
  assert.equal(fired.state, 'FIRED');
  assert.equal(fired.firedIssueKey, 'PLAT-50');
  assert.equal(jira.created.length, 0);
});

test('fire: a record left in FIRING by the old code is retried', async () => {
  const tw = await seed({ state: 'FIRING' });
  jira.done.add('PLAT-12');
  await onSchedule();
  assert.equal((await getTripwire(tw.id)).state, 'FIRED');
  assert.equal(jira.created.length, 1);
});

// ---- reminders for promises that hang around ---------------------------------------
const DAY = 24 * 60 * 60 * 1000;
const pingsOn = (key) => jira.comments.filter((c) => c.issueKey === key);
const pingText = (c) => c.body.content[0].content.map((n) => n.text ?? '').join('');

test('reminder: a detection left unarmed for a week pings its author once', async () => {
  const fresh = await seed({ id: 'PLAT-7-100-1', createdAt: Date.now() - 2 * DAY });
  const old = await seed({ createdAt: Date.now() - 8 * DAY });
  await onSchedule();
  await onSchedule(); // the next hourly run must not ping again
  const pings = pingsOn('PLAT-7');
  assert.equal(pings.length, 1);
  assert.equal(pings[0].body.content[0].content[0].attrs.id, 'owner-1');
  assert.match(pingText(pings[0]), /nobody has armed it/);
  // The ping must not repeat the promise text or its condition.
  assert.doesNotMatch(pingText(pings[0]), /Remove the flag|PLAT-12/);
  assert.equal((await getTripwire(old.id)).remindedFor, 'DETECTED');
  assert.equal((await getTripwire(fresh.id)).remindedFor, undefined);
});

test('reminder: an armed promise waiting 30 days pings once, even after a detection reminder', async () => {
  const tw = await seed({ state: 'ARMED', createdAt: Date.now() - 40 * DAY, armedAt: Date.now() - 31 * DAY, remindedFor: 'DETECTED' });
  await onSchedule();
  await onSchedule();
  const pings = pingsOn('PLAT-7');
  assert.equal(pings.length, 1);
  assert.match(pingText(pings[0]), /armed for 30 days/);
  assert.equal((await getTripwire(tw.id)).remindedFor, 'ARMED');
});

test('reminder: armed for less than 30 days, fired or dismissed promises are left alone', async () => {
  await seed({ id: 'PLAT-7-100-1', state: 'ARMED', armedAt: Date.now() - 5 * DAY });
  await seed({ id: 'PLAT-7-100-2', state: 'FIRED', armedAt: Date.now() - 60 * DAY });
  await seed({ id: 'PLAT-7-100-3', state: 'DISMISSED', createdAt: Date.now() - 60 * DAY });
  await onSchedule();
  assert.equal(jira.comments.length, 0);
});

test('fire: version release matches v-prefixed names in the same project only', async () => {
  const same = await seed({ state: 'ARMED', watchKey: undefined, watchVersion: 'v3.0' });
  const other = await seed({ id: 'OPS-1-5-0', sourceKey: 'OPS-1', state: 'ARMED', watchKey: undefined, watchVersion: '3.0' });
  jira.versions.PLAT = [{ name: '3.0', released: true }];
  jira.versions.OPS = [{ name: '3.0', released: false }];
  await onVersionReleased({ version: { name: '3.0', projectId: '10000' } });
  assert.equal((await getTripwire(same.id)).state, 'FIRED');
  assert.equal((await getTripwire(other.id)).state, 'ARMED');
});

test('fire: date tripwires fire on the scheduled run once the day has come', async () => {
  const due = await seed({ state: 'ARMED', watchKey: undefined, watchDate: '2020-01-01' });
  const later = await seed({ id: 'PLAT-7-100-1', state: 'ARMED', watchKey: undefined, watchDate: '2999-01-01' });
  await onSchedule();
  assert.equal((await getTripwire(due.id)).state, 'FIRED');
  assert.equal((await getTripwire(later.id)).state, 'ARMED');
});

test('fire: projects without a Task type get the first non-sub-task type', async () => {
  await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  jira.noTaskType = true;
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.deepEqual(jira.created[0].fields.issuetype, { id: '10004' });
});

// ---- leaks through the follow-up ticket ---------------------------------------------
test('fire: a secured source issue passes its security level to the ticket', async () => {
  await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  jira.security['PLAT-7'] = '10100';
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.deepEqual(jira.created[0].fields.security, { id: '10100' });
  assert.match(textOf(jira.created[0].fields.description), /Remove the flag once/);
});

test('fire: when the security level cannot be set, the ticket leaves out the promise', async () => {
  await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  jira.security['PLAT-7'] = '10100';
  jira.canSetSecurity = false;
  await onIssueUpdated(statusChanged('PLAT-12'));
  const t = jira.created[0].fields;
  assert.equal(t.summary, '[Tripwire] Follow-up for PLAT-7');
  assert.doesNotMatch(textOf(t), /Remove the flag/);
});

test('fire: a comment restricted or deleted since detection is not quoted', async () => {
  for (const state of ['restricted', 'deleted']) {
    globalThis.__kvs.clear();
    resetJira();
    await seed({ state: 'ARMED' });
    jira.done.add('PLAT-12');
    jira.comment['100'] = state;
    await onIssueUpdated(statusChanged('PLAT-12'));
    assert.doesNotMatch(textOf(jira.created[0].fields), /Remove the flag/, state);
  }
});

// ---- leaks through the UI ---------------------------------------------------------------
test('panel: a comment the viewer cannot read shows no text', async () => {
  await seed();
  jira.comment['100'] = 'restricted';
  const [tw] = await handler.listForIssue({ context: panel('PLAT-7') });
  assert.equal(tw.quote, HIDDEN);
  assert.equal(tw.task, HIDDEN);
});

test('panel actions: a guessed id never returns or rewrites a restricted comment', async () => {
  const tw = await seed();
  jira.comment['100'] = 'restricted';
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-12', task: 'x' }, context: panel('PLAT-7') }), /not found/);
  assert.equal((await getTripwire(tw.id)).task, tw.task);
  const armed = await handler.arm({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(armed.quote, HIDDEN);
  const dismissed = await handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(dismissed.quote, HIDDEN);
  assert.equal(dismissed.state, 'DISMISSED');
});

test('panel: lists tripwires written on and watching the issue', async () => {
  await seed();
  await seed({ id: 'PLAT-3-1-0', sourceKey: 'PLAT-3', commentId: '1', watchKey: 'PLAT-7' });
  await seed({ id: 'PLAT-4-1-0', sourceKey: 'PLAT-4', commentId: '2', watchKey: 'PLAT-5' });
  const list = await handler.listForIssue({ context: panel('PLAT-7') });
  assert.deepEqual(list.map((t) => t.id).sort(), ['PLAT-3-1-0', 'PLAT-7-100-0']);
});

test('comment deleted: unarmed promises go, armed ones lose their text', async () => {
  const detected = await seed();
  const armed = await seed({ id: 'PLAT-7-100-1', state: 'ARMED' });
  await onCommentDeleted({ issue: { key: 'PLAT-7' }, comment: { id: 100 } });
  assert.equal(await getTripwire(detected.id), undefined);
  assert.equal((await getTripwire(armed.id)).quote, HIDDEN);
  assert.equal((await getTripwire(armed.id)).state, 'ARMED');
});

// ---- issues moved or deleted ----------------------------------------------------------------
test('moved issue: tripwires follow the new key and still fire', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.movedTo['PLAT-12'] = 'id-OPS-3';
  await onIssueUpdated({ issue: { key: 'OPS-3', id: 'id-OPS-3' }, changelog: { items: [{ field: 'Key', fieldtype: 'jira', fieldId: 'issuekey', fromString: 'PLAT-12', toString: 'OPS-3' }] } });
  assert.equal((await getTripwire(tw.id)).watchKey, 'OPS-3');
  assert.deepEqual(await listWatching('PLAT-12'), []);
  jira.done.add('OPS-3');
  await onIssueUpdated(statusChanged('OPS-3'));
  assert.equal((await getTripwire(tw.id)).state, 'FIRED');
});

test('moved issue: a spoofed "Key" change cannot redirect someone else\'s tripwire', async () => {
  const tw = await seed({ state: 'ARMED' });
  // A custom field named "Key", and a forged system-looking item on an unrelated issue.
  for (const item of [
    { field: 'Key', fieldtype: 'custom', fieldId: 'customfield_10050', fromString: 'PLAT-12', toString: 'EVIL-1' },
    { field: 'Key', fieldtype: 'jira', fieldId: 'issuekey', fromString: 'PLAT-12', toString: 'EVIL-1' },
  ]) {
    await onIssueUpdated({ issue: { key: 'EVIL-1', id: 'id-EVIL-1' }, changelog: { items: [item] } });
    assert.equal((await getTripwire(tw.id)).watchKey, 'PLAT-12', item.fieldtype);
  }
});

test('index: a stale index key is ignored and removed', async () => {
  const tw = await seed({ state: 'ARMED' });
  globalThis.__kvs.set('meta:index-v1', true);
  // Simulate a missed index update: the record now watches PLAT-99, the old key stayed.
  globalThis.__kvs.set(`tw:${tw.id}`, { ...tw, watchKey: 'PLAT-99' });
  assert.deepEqual(await listWatching('PLAT-12'), []);
  assert.equal(globalThis.__kvs.has(`ix:w:PLAT-12:${tw.id}`), false);
});

test('fire: a record whose condition no longer holds is not fired', async () => {
  const tw = await seed({ state: 'ARMED', fireStartedAt: Date.now() - 20 * 60 * 1000 });
  // The hourly retry sees a stuck attempt, but PLAT-12 was reopened meanwhile.
  await onSchedule();
  assert.equal((await getTripwire(tw.id)).state, 'ARMED');
  assert.equal(jira.created.length, 0);
});

test('deleted watched issue: armed tripwire is dismissed and the owner told', async () => {
  const tw = await seed({ state: 'ARMED' });
  await onIssueDeleted({ issue: { key: 'PLAT-12' } });
  const after = await getTripwire(tw.id);
  assert.equal(after.state, 'DISMISSED');
  assert.equal(after.dismissReason, 'PLAT-12 was deleted');
  assert.match(textOf(jira.comments[0].body), /PLAT-12 was deleted/);
});

test('deleted source issue: its tripwires are removed', async () => {
  const tw = await seed({ state: 'ARMED' });
  await onIssueDeleted({ issue: { key: 'PLAT-7' } });
  assert.equal(await getTripwire(tw.id), undefined);
});

// ---- storage index ---------------------------------------------------------------------------
test('index: records saved before indexing are backfilled and found', async () => {
  // Write a record the old way, with no index keys.
  globalThis.__kvs.set('tw:OLD-1-1-0', { id: 'OLD-1-1-0', state: 'ARMED', sourceKey: 'OLD-1', commentId: '9', watchKey: 'OLD-2', quote: 'q', task: 't', createdAt: 1 });
  assert.equal((await listWatching('OLD-2')).length, 1); // full-scan fallback before the backfill
  await onSchedule();
  assert.equal(globalThis.__kvs.get('ix:w:OLD-2:OLD-1-1-0'), 'OLD-1-1-0');
  assert.equal((await listWatching('OLD-2')).length, 1); // now through the index
});

// ---- disarm / dismiss ---------------------------------------------------------------
test('disarm: ARMED becomes DISMISSED and no longer fires', async () => {
  const tw = await seed({ state: 'ARMED' });
  const result = await handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'DISMISSED');
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal(jira.created.length, 0);
});

test('disarm and dismiss: refused without permission to comment and create issues', async () => {
  for (const state of ['ARMED', 'DETECTED']) {
    const tw = await seed({ state });
    jira.canArm = false;
    await assert.rejects(handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') }), /permission/, state);
    assert.equal((await getTripwire(tw.id)).state, state);
  }
});

test('dismiss: a FIRED tripwire stays FIRED', async () => {
  const tw = await seed({ state: 'FIRED', firedIssueKey: 'PLAT-50' });
  const result = await handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'FIRED');
});

// ---- MCP ---------------------------------------------------------------------------
test('mcp arm: records an ARMED tripwire and leaves a comment on the issue', async () => {
  const res = await mcpArm({ issueKey: 'PLAT-7', watchKey: 'PLAT-12', task: 'Remove the cache' }, { principal: { accountId: 'agent-user' } });
  assert.equal(res.ok, true);
  assert.equal(res.tripwire.state, 'ARMED');
  assert.equal(res.tripwire.firesWhen, 'PLAT-12 is done');
  assert.match(jira.comments[0].body.content[0].content[0].text, /armed by an AI agent/);
  const check = await mcpCheck({ issueKey: 'PLAT-12' });
  assert.equal(check.armedTripwiresWatchingIt.length, 1);
});

test('mcp arm: rejects more than one condition', async () => {
  const res = await mcpArm({ issueKey: 'PLAT-7', watchKey: 'PLAT-12', date: '2999-01-01', task: 'x' }, {});
  assert.deepEqual(res, { ok: false, error: 'Give exactly one of watchKey, version or date.' });
});

// ---- edit before arm ----------------------------------------------------------------
test('edit: changes the condition and task of a detected promise, quote stays verbatim', async () => {
  const tw = await seed();
  const result = await handler.update({ payload: { id: tw.id, version: ' v2.4 ', task: '  Remove   the flag ' }, context: panel('PLAT-7') });
  assert.equal(result.watchKey, undefined);
  assert.equal(result.watchVersion, 'v2.4');
  assert.equal(result.task, 'Remove the flag');
  assert.equal(result.quote, tw.quote);
  assert.equal(result.state, 'DETECTED');
  assert.deepEqual(await listWatching('PLAT-12'), []); // old index key removed
});

test('edit: watched issue key is normalised and must be visible', async () => {
  const tw = await seed();
  const ok = await handler.update({ payload: { id: tw.id, watchKey: ' plat-20 ', task: 'x' }, context: panel('PLAT-7') });
  assert.equal(ok.watchKey, 'PLAT-20');
  jira.hidden.add('PLAT-21');
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-21', task: 'x' }, context: panel('PLAT-7') }), /cannot view/);
});

test('edit: rejects bad input, other states and missing permission', async () => {
  const tw = await seed();
  const ctx = panel('PLAT-7');
  await assert.rejects(handler.update({ payload: { id: tw.id, date: '2020-01-01', task: 'x' }, context: ctx }), /past/);
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-12', version: '2', task: 'x' }, context: ctx }), /exactly one/);
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-7', task: 'x' }, context: ctx }), /differ/);
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-12', task: '   ' }, context: ctx }), /follow-up/);
  jira.canArm = false;
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-12', task: 'x' }, context: ctx }), /permission/);
  jira.canArm = true;
  await saveTripwire({ ...tw, state: 'ARMED' });
  await assert.rejects(handler.update({ payload: { id: tw.id, watchKey: 'PLAT-12', task: 'x' }, context: ctx }), /Only a detected/);
});

// ---- MCP disarm ------------------------------------------------------------------------
test('mcp disarm: cancels an armed tripwire and leaves a comment without the promise text', async () => {
  const tw = await seed({ state: 'ARMED' });
  const res = await mcpDisarm({ id: tw.id, reason: 'cache removed in PR 42' }, { principal: { accountId: 'agent-user' } });
  assert.equal(res.ok, true);
  const after = await getTripwire(tw.id);
  assert.equal(after.state, 'DISMISSED');
  assert.equal(after.dismissedBy, 'agent-user');
  assert.equal(after.dismissReason, 'cache removed in PR 42');
  const text = textOf(jira.comments[0].body);
  assert.match(text, /will no longer fire when PLAT-12 is done/);
  assert.doesNotMatch(text, /Remove the flag/);
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal(jira.created.length, 0);
});

test('mcp disarm: hidden or unknown ids look the same, fired ones are refused', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.hidden.add('PLAT-7');
  const hidden = await mcpDisarm({ id: tw.id }, {});
  const unknown = await mcpDisarm({ id: 'nope' }, {});
  assert.equal(hidden.ok, false);
  assert.equal(hidden.error, `No tripwire with id "${tw.id}". Use tripwire-list to find ids.`);
  assert.match(unknown.error, /No tripwire with id "nope"/);
  jira.hidden.clear();
  await saveTripwire({ ...tw, state: 'FIRED' });
  assert.match((await mcpDisarm({ id: tw.id }, {})).error, /FIRED/);
  jira.canArm = false;
  await saveTripwire({ ...tw, state: 'ARMED' });
  assert.match((await mcpDisarm({ id: tw.id }, {})).error, /permission/);
  assert.equal((await getTripwire(tw.id)).state, 'ARMED');
});

test('llm limit: after the daily limit the keyword parser takes over, and the next day starts fresh', async (t) => {
  let calls = 0;
  globalThis.__llm = async () => { calls += 1; return { choices: [] }; };
  t.after(() => { delete globalThis.__llm; });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-10T12:00:00Z') });
  const text = 'Remove the flag once PLAT-2 is done.';

  await extractPromises('Looks good to me.', 'PLAT-1'); // never reaches the LLM, so it is not counted
  for (let i = 0; i < LLM_CALLS_PER_DAY; i += 1) await extractPromises(text, 'PLAT-1');
  assert.equal(calls, LLM_CALLS_PER_DAY);

  const overLimit = await extractPromises(text, 'PLAT-1');
  assert.equal(calls, LLM_CALLS_PER_DAY);
  assert.deepEqual(overLimit, [{ watchKey: 'PLAT-2', sentence: text }]);

  t.mock.timers.setTime(new Date('2027-01-11T00:00:00Z').getTime());
  await extractPromises(text, 'PLAT-1');
  assert.equal(calls, LLM_CALLS_PER_DAY + 1);
});
