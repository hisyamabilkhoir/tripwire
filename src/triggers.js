// Product event handlers (see "trigger" in manifest.yml).
import { toPlainText } from './detect';
import { extractPromises } from './extract';
import { getComment, isDone, isMet, issueIdOf, createFollowUp, connectFollowUp, pingOwner, projectKeyById, projectOf, HIDDEN } from './jira';
import { sameVersion, todayUtc } from './condition';
import {
  getTripwire, saveTripwire, deleteTripwire, listTripwires, listWatching, listWrittenOn,
  ensureIndex, acquireLock, releaseLock,
} from './store';

// A fire attempt that has not finished after this long crashed or timed out.
const STUCK_MS = 15 * 60 * 1000;

// Reminders for promises that hang around: a detection nobody armed, or an armed
// promise whose condition has not happened for a long time. Each gets one ping.
const DAY_MS = 24 * 60 * 60 * 1000;
export const REMIND_AFTER = { DETECTED: 7 * DAY_MS, ARMED: 30 * DAY_MS };
// The ping never repeats the promise or its condition: everyone who can see the
// source issue reads it, and an edited condition may name an issue they cannot see.
const REMIND_TEXT = {
  DETECTED: 'Tripwire found a promise in your comment here a week ago and nobody has armed it yet. Open the Tripwire panel on this issue to arm it, or dismiss it if it no longer applies.',
  ARMED: 'your promise here has been armed for 30 days and its condition has not happened yet. If it no longer applies, open the Tripwire panel on this issue and disarm it.',
};

/** avi:jira:commented:issue — record conditional promises as DETECTED. */
export async function onComment(event) {
  const issueKey = event.issue.key;
  const commentId = event.comment.id;
  // The event payload may not carry the full body, so read the comment itself.
  const comment = await getComment(issueKey, commentId);
  // Restricted comments (role/group visibility) would leak through the panel: skip them.
  if (comment.visibility) return;
  const text = toPlainText(comment.body);
  if (text.includes('Tripwire fired')) return; // our own ping, never a promise
  const promises = await extractPromises(text, issueKey);
  for (const [i, p] of promises.entries()) {
    // Deterministic id: a retried event overwrites instead of duplicating.
    const id = `${issueKey}-${commentId}-${i}`;
    if (await getTripwire(id)) continue;
    await saveTripwire({
      id, state: 'DETECTED',
      sourceKey: issueKey, commentId, quote: p.sentence, task: p.task,
      watchKey: p.watchKey, watchVersion: p.watchVersion, watchDate: p.watchDate,
      ownerAccountId: comment.author.accountId, createdAt: Date.now(),
    });
  }
}

/**
 * Fires one ARMED tripwire: creates the follow-up ticket, assigns and links it, pings the owner, stores FIRED.
 * A lock makes concurrent events fire it once. The ticket key is saved as soon as the
 * ticket exists, so a retry after a crash never creates a second ticket.
 */
export async function fire(tw) {
  if (!(await acquireLock(`fire:${tw.id}`, STUCK_MS))) return;
  try {
    // Re-read under the lock: another event may have fired it meanwhile.
    let current = await getTripwire(tw.id);
    if (current?.state !== 'ARMED') return;
    // Callers decided on a record they read before the lock; confirm the condition still holds.
    if (!(await isMet(current))) return;
    // Marks the attempt; the hourly run retries attempts that never finished.
    current = { ...current, fireStartedAt: Date.now() };
    await saveTripwire(current);
    if (!current.firedIssueKey) {
      current = { ...current, firedIssueKey: await createFollowUp(current) };
      await saveTripwire(current);
    }
    await connectFollowUp(current, current.firedIssueKey);
    await pingOwner(current, current.firedIssueKey);
    const { fireStartedAt, ...done } = current;
    await saveTripwire({ ...done, state: 'FIRED', firedAt: Date.now() });
  } finally {
    await releaseLock(`fire:${tw.id}`);
  }
}

/**
 * Points tripwires at an issue's new key after it moved to another project.
 * Changelog text can be spoofed (a custom field may be named "Key"), so the move is
 * only trusted when Jira resolves the old key to this very issue.
 */
async function followKeyChange(oldKey, newKey, issueId) {
  if (!issueId || String(await issueIdOf(oldKey)) !== String(issueId)) return;
  for (const tw of await listWatching(oldKey)) await saveTripwire({ ...tw, watchKey: newKey });
  for (const tw of await listWrittenOn(oldKey)) await saveTripwire({ ...tw, sourceKey: newKey });
}

/**
 * avi:jira:updated:issue — when an issue reaches Done, fire armed tripwires watching it.
 * A moved issue gets a new key; tripwires follow it.
 */
export async function onIssueUpdated(event) {
  const items = event.changelog?.items ?? [];
  const key = event.issue.key;
  // The system key field only; fieldId is absent on older payloads, so fieldtype is checked too.
  const keyChange = items.find((it) => (it.fieldId === 'issuekey' || (it.fieldtype === 'jira' && it.field === 'Key'))
    && it.fromString && it.fromString !== key);
  if (keyChange) await followKeyChange(keyChange.fromString, key, event.issue.id);

  if (!items.some((it) => it.field === 'status')) return;
  const armed = (await listWatching(key)).filter((tw) => tw.state === 'ARMED');
  if (!armed.length || !(await isDone(key))) return;
  for (const tw of armed) await fire(tw);
}

/**
 * avi:jira:deleted:issue — a deleted source issue takes its promises with it;
 * promises waiting for a deleted issue can never fire, so their owners are told.
 */
export async function onIssueDeleted(event) {
  const key = event.issue.key;
  for (const tw of await listWrittenOn(key)) await deleteTripwire(tw);
  for (const tw of await listWatching(key)) {
    if (!['DETECTED', 'ARMED'].includes(tw.state)) continue;
    await saveTripwire({ ...tw, state: 'DISMISSED', dismissReason: `${key} was deleted` });
    if (tw.state === 'ARMED') {
      await pingOwner(tw, null, `Tripwire disarmed: ${key} was deleted, so this promise can no longer fire. Re-arm it on another issue if it still applies.`);
    }
  }
}

/**
 * avi:jira:deleted:comment — drop promises nobody armed yet, and remove the deleted
 * text from armed or fired ones (they still matter, but the words are gone).
 */
export async function onCommentDeleted(event) {
  const commentId = String(event.comment.id);
  const issueKey = event.issue?.key;
  const candidates = issueKey ? await listWrittenOn(issueKey) : await listTripwires();
  for (const tw of candidates.filter((t) => String(t.commentId) === commentId)) {
    if (tw.state === 'DETECTED') await deleteTripwire(tw);
    else await saveTripwire({ ...tw, quote: HIDDEN });
  }
}

/** avi:jira:released:version — fire armed tripwires waiting for this version in its project. */
export async function onVersionReleased(event) {
  const { name, projectId } = event.version;
  const projectKey = await projectKeyById(projectId);
  const armed = (await listTripwires()).filter((tw) => tw.state === 'ARMED' && tw.watchVersion
    && sameVersion(tw.watchVersion, name) && projectOf(tw.sourceKey) === projectKey);
  for (const tw of armed) await fire(tw);
}

/**
 * Hourly scheduled trigger:
 * - fires armed tripwires whose date has arrived;
 * - retries fire attempts that crashed or timed out (their condition was already met);
 * - backfills the storage index once.
 */
export async function onSchedule() {
  await ensureIndex();
  const today = todayUtc();
  const now = Date.now();
  const all = await listTripwires();
  // Records from before the lock existed may still say FIRING: treat them as stuck attempts.
  for (const tw of all.filter((t) => t.state === 'FIRING')) {
    Object.assign(tw, { state: 'ARMED', fireStartedAt: tw.fireStartedAt ?? 0 });
    await saveTripwire(tw);
  }
  const retry = all.filter((tw) => tw.state === 'ARMED' && (
    (tw.watchDate && tw.watchDate <= today) || (tw.fireStartedAt !== undefined && now - tw.fireStartedAt > STUCK_MS)
  ));
  // One failure must not block the rest; the next run retries it.
  for (const tw of retry) {
    try {
      if (await isMet(tw)) await fire(tw);
    } catch (err) {
      console.warn('Scheduled fire failed', tw.id, err.message);
    }
  }
  await remindStale(all, now);
}

/**
 * Pings the owner once per state for promises that hang around (see REMIND_AFTER).
 * `remindedFor` records the state that was reminded, so arming a reminded detection
 * makes it eligible again for the 30-day armed reminder.
 */
async function remindStale(all, now) {
  const stale = all.filter((tw) => {
    const since = tw.state === 'DETECTED' ? tw.createdAt : tw.state === 'ARMED' ? tw.armedAt : undefined;
    return since && tw.remindedFor !== tw.state && tw.fireStartedAt === undefined
      && now - since > REMIND_AFTER[tw.state];
  });
  for (const tw of stale) {
    try {
      // Re-read: a person may have armed, dismissed or fired it since the scan.
      const current = await getTripwire(tw.id);
      if (current?.state !== tw.state || current.remindedFor === tw.state) continue;
      // Mark first: a missed ping is better than a ping repeated every hour.
      await saveTripwire({ ...current, remindedFor: current.state, remindedAt: now });
      await pingOwner(current, null, REMIND_TEXT[current.state]);
    } catch (err) {
      console.warn('Reminder failed', tw.id, err.message);
    }
  }
}
