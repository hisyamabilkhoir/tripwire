// Product event handlers (see "trigger" in manifest.yml).
import { detectPromises, toPlainText } from './detect';
import { getComment, isDone, fireTripwire } from './jira';
import { getTripwire, saveTripwire, listTripwires } from './store';

/** avi:jira:commented:issue — record conditional promises as DETECTED. */
export async function onComment(event) {
  const issueKey = event.issue.key;
  const commentId = event.comment.id;
  // The event payload may not carry the full body, so read the comment itself.
  const comment = await getComment(issueKey, commentId);
  const text = toPlainText(comment.body);
  if (text.includes('Tripwire fired')) return; // our own ping, never a promise

  const promises = detectPromises(text, issueKey);
  for (const [i, p] of promises.entries()) {
    // Deterministic id: a retried event overwrites instead of duplicating.
    const id = `${issueKey}-${commentId}-${i}`;
    if (await getTripwire(id)) continue;
    await saveTripwire({
      id, state: 'DETECTED',
      sourceKey: issueKey, commentId, quote: p.sentence, watchKey: p.watchKey,
      ownerAccountId: comment.author.accountId, createdAt: Date.now(),
    });
  }
}

/** Fires one ARMED tripwire and stores the outcome. */
export async function fire(tw) {
  const firedIssueKey = await fireTripwire(tw);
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
