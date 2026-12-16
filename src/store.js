// Tripwire records live in Forge key-value storage under keys "tw:<id>".
//
// Record shape:
// {
//   id, state: 'DETECTED' | 'ARMED' | 'FIRED' | 'DISMISSED',
//   sourceKey,        // issue where the promise was written (e.g. PAY-7)
//   commentId,        // the comment that contains the promise (null when armed via MCP)
//   quote,            // the promise sentence, shown verbatim when it fires
//   task,             // what to do once the condition is met
//   watchKey | watchVersion | watchDate,   // the one condition (see condition.js)
//   ownerAccountId,   // comment author, mentioned when it fires
//   createdAt, armedAt, armedBy, firedAt, firedIssueKey,
//   fireStartedAt,    // set while a fire attempt runs, so a stuck attempt can be retried
//   remindedFor, remindedAt, // state a "still hanging" reminder was sent for (once per state)
//   dismissReason     // why the app (not a person) dismissed it, if it did
// }
//
// Index keys let the hot paths (an issue update, an issue panel) read only the
// records they need instead of scanning everything:
//   ix:w:<watchKey>:<id>   and   ix:s:<sourceKey>:<id>   (value: the record id)
import { kvs, WhereConditions } from '@forge/kvs';

const PREFIX = 'tw:';
const WATCH = 'ix:w:';
const SOURCE = 'ix:s:';
// Set once every pre-index record has been indexed (see ensureIndex).
const INDEXED = 'meta:index-v1';

export const getTripwire = (id) => kvs.get(PREFIX + id);

/** Saves a record and keeps its index keys in step with watchKey / sourceKey. */
export async function saveTripwire(tw) {
  const prev = await kvs.get(PREFIX + tw.id);
  await kvs.set(PREFIX + tw.id, tw);
  if (prev?.watchKey && prev.watchKey !== tw.watchKey) await kvs.delete(`${WATCH}${prev.watchKey}:${tw.id}`);
  if (prev?.sourceKey && prev.sourceKey !== tw.sourceKey) await kvs.delete(`${SOURCE}${prev.sourceKey}:${tw.id}`);
  if (tw.watchKey) await kvs.set(`${WATCH}${tw.watchKey}:${tw.id}`, tw.id);
  await kvs.set(`${SOURCE}${tw.sourceKey}:${tw.id}`, tw.id);
}

/** Removes a record and its index keys. */
export async function deleteTripwire(tw) {
  await kvs.delete(PREFIX + tw.id);
  if (tw.watchKey) await kvs.delete(`${WATCH}${tw.watchKey}:${tw.id}`);
  await kvs.delete(`${SOURCE}${tw.sourceKey}:${tw.id}`);
}

/** All values under a key prefix, following pagination cursors. */
async function scan(prefix) {
  const all = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    all.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor);
  return all;
}

const newestFirst = (list) => list.sort((a, b) => b.createdAt - a.createdAt);

/** Reads every tripwire. Used by the global page, MCP list and the hourly run. */
// shortcut: full scan, fine for thousands of records; page the global page if it grows past that.
export const listTripwires = async () => newestFirst(await scan(PREFIX));

/**
 * Records reached through one index. An index key can outlive a change it missed
 * (a crash between writes), so each record is checked against the indexed field
 * and stale keys are removed.
 */
async function viaIndex(prefix, field, value) {
  const ids = await scan(prefix);
  const records = await Promise.all(ids.map(async (id) => {
    const tw = await getTripwire(id);
    if (tw?.[field] === value) return tw;
    await kvs.delete(prefix + id);
    return null;
  }));
  return records.filter(Boolean);
}

/** Tripwires waiting for this issue. */
export async function listWatching(issueKey) {
  if (!(await kvs.get(INDEXED))) return (await listTripwires()).filter((tw) => tw.watchKey === issueKey);
  return newestFirst(await viaIndex(`${WATCH}${issueKey}:`, 'watchKey', issueKey));
}

/** Tripwires written on this issue. */
export async function listWrittenOn(issueKey) {
  if (!(await kvs.get(INDEXED))) return (await listTripwires()).filter((tw) => tw.sourceKey === issueKey);
  return newestFirst(await viaIndex(`${SOURCE}${issueKey}:`, 'sourceKey', issueKey));
}

/** One-time backfill of index keys for records saved before indexing existed. */
export async function ensureIndex() {
  if (await kvs.get(INDEXED)) return;
  for (const tw of await listTripwires()) await saveTripwire(tw);
  await kvs.set(INDEXED, true);
}

/**
 * Takes a short exclusive lock, so two events cannot fire the same tripwire twice.
 * Returns false when someone else holds it. A lock older than `staleMs` belongs to
 * a crashed attempt and is taken over.
 */
export async function acquireLock(name, staleMs = 10 * 60 * 1000) {
  const key = `lock:${name}`;
  try {
    await kvs.set(key, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (err) {
    const since = await kvs.get(key);
    // No lock there, so the write failed for another reason: fail open rather than never fire.
    if (since === undefined) {
      console.warn('Lock write failed, continuing without lock', name, err.code ?? err.message);
      return true;
    }
    if (Date.now() - since < staleMs) return false;
    // shortcut: two takeovers of the same stale lock can still race; acceptable for a crashed attempt.
    await kvs.set(key, Date.now());
    return true;
  }
}

export const releaseLock = (name) => kvs.delete(`lock:${name}`);

/** Counts one LLM call for this site and day. Returns false once the day's limit is used up. */
// shortcut: simultaneous comments can be counted as one; move to a transaction if the limit must be exact.
export async function takeLlmCall(day, limit) {
  const usage = await kvs.get('llm:usage');
  const count = usage?.day === day ? usage.count : 0;
  if (count >= limit) return false;
  await kvs.set('llm:usage', { day, count: count + 1 });
  return true;
}
