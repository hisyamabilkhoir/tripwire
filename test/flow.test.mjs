// Arm / fire / disarm flow against in-memory Forge fakes.
// Run with: node --import ./test/setup.mjs --test test/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { handler } = await import('../src/resolver.js');
const { onIssueUpdated, onVersionReleased, onSchedule } = await import('../src/triggers.js');
const { mcpArm } = await import('../src/mcp.js');
const { getTripwire, saveTripwire } = await import('../src/store.js');

// ---- fake Jira site -------------------------------------------------------
let jira;

function resetJira() {
  jira = {
    done: new Set(),                 // issue keys in the Done status category
    hidden: new Set(),               // issue keys the current user cannot see
    canArm: true,                    // user holds ADD_COMMENTS + CREATE_ISSUES
    failCreate: false,               // POST /issue fails
    versions: { PLAT: [] },          // project key -> [{ name, released }]
    created: [],                     // follow-up tickets
    comments: [],                    // comments posted by the app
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
      if (jira.failCreate) return { status: 500, body: 'boom' };
      const key = `PLAT-${900 + jira.created.length}`;
      jira.created.push({ key, fields: body.fields });
      return { status: 201, body: { key } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/)) && method === 'POST') {
      jira.comments.push({ issueKey: m[1], body: body.body });
      return { status: 201, body: {} };
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([A-Z]+-\d+)$/))) {
      if (as === 'user' && jira.hidden.has(m[1])) return { status: 404 };
      return { body: { fields: { issuetype: { id: '10001' }, status: { statusCategory: { key: jira.done.has(m[1]) ? 'done' : 'new' } } } } };
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([A-Z]+)\/versions$/))) return { body: jira.versions[m[1]] ?? [] };
    if ((m = p.match(/^\/rest\/api\/3\/project\/(\d+)$/))) return { body: { key: 'PLAT' } };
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
  assert.equal(jira.created[0].fields.summary, '[Tripwire] Remove the flag');
  assert.equal(jira.created[0].fields.project.key, 'PLAT');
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

test('fire: a failed ticket creation goes back to ARMED for a retry', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.done.add('PLAT-12');
  jira.failCreate = true;
  await assert.rejects(onIssueUpdated(statusChanged('PLAT-12')), /Jira POST failed/);
  assert.equal((await getTripwire(tw.id)).state, 'ARMED');
});

test('fire: version release matches v-prefixed names in the same project only', async () => {
  const same = await seed({ state: 'ARMED', watchKey: undefined, watchVersion: 'v3.0' });
  const other = await seed({ id: 'OPS-1-5-0', sourceKey: 'OPS-1', state: 'ARMED', watchKey: undefined, watchVersion: '3.0' });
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

// ---- disarm / dismiss ---------------------------------------------------------------
test('disarm: ARMED becomes DISMISSED and no longer fires', async () => {
  const tw = await seed({ state: 'ARMED' });
  const result = await handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'DISMISSED');
  jira.done.add('PLAT-12');
  await onIssueUpdated(statusChanged('PLAT-12'));
  assert.equal(jira.created.length, 0);
});

test('disarm: refused without permission to comment and create issues', async () => {
  const tw = await seed({ state: 'ARMED' });
  jira.canArm = false;
  await assert.rejects(handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') }), /permission/);
  assert.equal((await getTripwire(tw.id)).state, 'ARMED');
});

test('dismiss: a FIRED tripwire stays FIRED', async () => {
  const tw = await seed({ state: 'FIRED', firedIssueKey: 'PLAT-50' });
  const result = await handler.dismiss({ payload: { id: tw.id }, context: panel('PLAT-7') });
  assert.equal(result.state, 'FIRED');
});

// ---- MCP arm ---------------------------------------------------------------------------
test('mcp arm: records an ARMED tripwire and leaves a comment on the issue', async () => {
  const res = await mcpArm({ issueKey: 'PLAT-7', watchKey: 'PLAT-12', task: 'Remove the cache' }, { principal: { accountId: 'agent-user' } });
  assert.equal(res.ok, true);
  assert.equal(res.tripwire.state, 'ARMED');
  assert.equal(res.tripwire.firesWhen, 'PLAT-12 is done');
  assert.match(jira.comments[0].body.content[0].content[0].text, /armed by an AI agent/);
});

test('mcp arm: rejects more than one condition', async () => {
  const res = await mcpArm({ issueKey: 'PLAT-7', watchKey: 'PLAT-12', date: '2999-01-01', task: 'x' }, {});
  assert.deepEqual(res, { ok: false, error: 'Give exactly one of watchKey, version or date.' });
});
