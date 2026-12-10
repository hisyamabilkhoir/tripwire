// Tripwire records live in Forge key-value storage under keys "tw:<id>".
//
// Record shape:
// {
//   id, state: 'DETECTED' | 'ARMED' | 'FIRED' | 'DISMISSED',
//   sourceKey,        // issue where the promise was written (e.g. PAY-7)
//   commentId,        // the comment that contains the promise
//   quote,            // the promise sentence, shown verbatim when it fires
//   watchKey,         // issue whose completion fires the tripwire (e.g. PAY-12)
//   ownerAccountId,   // comment author, mentioned when it fires
//   createdAt, armedAt, armedBy, firedAt, firedIssueKey
// }
import { kvs, WhereConditions } from '@forge/kvs';

const PREFIX = 'tw:';

export const getTripwire = (id) => kvs.get(PREFIX + id);
export const saveTripwire = (tw) => kvs.set(PREFIX + tw.id, tw);

/** Reads every tripwire, following pagination cursors. */
// shortcut: full scan + filter in memory, fine for hundreds of records;
// upgrade to custom entities with indexes on watchKey/sourceKey if it grows.
export async function listTripwires() {
  const all = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(PREFIX)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    all.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}
