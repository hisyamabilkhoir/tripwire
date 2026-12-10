// Product event handlers (see "trigger" in manifest.yml).
import { toPlainText } from './detect';
import { extractPromises } from './extract';
import { getComment, isDone, fireTripwire } from './jira';
import { getTripwire, saveTripwire, listTripwires } from './store';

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
      sourceKey: issueKey, commentId, quote: p.sentence, task: p.task, watchKey: p.watchKey,
      ownerAccountId: comment.author.accountId, createdAt: Date.now(),
    });
  }
}

/** Fires one ARMED tripwire and stores the outcome. */
export async function fire(tw) {
  // shortcut: re-read + FIRING marker narrows (not closes) the double-fire race;
  // move to a kvs transaction if duplicates show up.
  const current = await getTripwire(tw.id);
  if (current?.state !== 'ARMED') return;
  await saveTripwire({ ...current, state: 'FIRING' });
  let firedIssueKey;
  try {
    firedIssueKey = await fireTripwire(tw);
  } catch (err) {
    await saveTripwire(current); // back to ARMED so a later event can retry
    throw err;
  }
  await saveTripwire({ ...tw, state: 'FIRED', firedAt: Date.now(), firedIssueKey });
}

/** avi:jira:updated:issue — when an issue reaches Done, fire armed tripwires watching it. */
export async function onIssueUpdated(event) {
  const statusChanged = (event.changelog?.items ?? []).some((it) => it.field === 'status');
  if (!statusChanged) return;
  const key = event.issue.key;
  const armed = (await listTripwires()).filter((tw) => tw.state === 'ARMED' && tw.watchKey === key);
  if (!armed.length || !(await isDone(key))) return;
  for (const tw of armed) await fire(tw);
}
