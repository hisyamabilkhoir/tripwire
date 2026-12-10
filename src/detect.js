// Finds "conditional promises" in comment text, e.g.
//   "Pakai feature flag dulu, nanti hapus kalau PAY-12 sudah done."
//   "Remove this workaround once PAY-12 is released."
// A promise = a sentence that names another Jira issue AND a condition word
// AND a "finished" word. The watched issue becomes the tripwire's condition.
//
// Used as the fallback when Forge LLM extraction (extract.js) fails.

export const ISSUE_KEY = /\b([A-Z][A-Z0-9]+-\d+)\b/g;
const CONDITION = /\b(kalau|kalo|jika|bila|setelah|sesudah|begitu|sampai|nunggu|menunggu|once|when|after|if|until)\b/i;
const FINISHED = /\b(done|selesai|beres|kelar|rampung|resolved|closed|merged|released|shipped|rilis|live|lands?)\b/i;

/** Turns a Jira comment body (plain string or ADF document) into plain text. */
export function toPlainText(body) {
  if (!body) return '';
  if (typeof body === 'string') return body;
  // ADF: walk the tree and join text nodes; block nodes end a line.
  const parts = [];
  const walk = (node) => {
    if (node.type === 'text') parts.push(node.text);
    if (node.type === 'mention') parts.push(node.attrs?.text ?? '');
    (node.content ?? []).forEach(walk);
    if (['paragraph', 'listItem', 'heading'].includes(node.type)) parts.push('\n');
  };
  walk(body);
  return parts.join('');
}

/**
 * Returns one candidate per promise sentence:
 * { watchKey, sentence } — watchKey is the issue whose completion fires it.
 * `selfKey` (the issue the comment lives on) is never a watch target.
 */
export function detectPromises(text, selfKey) {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const found = [];
  for (const sentence of sentences) {
    if (!CONDITION.test(sentence) || !FINISHED.test(sentence)) continue;
    const keys = [...sentence.matchAll(ISSUE_KEY)].map((m) => m[1]).filter((k) => k !== selfKey);
    // One tripwire per sentence: the first other issue mentioned is the condition.
    if (keys.length) found.push({ watchKey: keys[0], sentence });
  }
  return found;
}

/**
 * Keeps only well-formed LLM results whose watchKey and quote really occur in the
 * comment, so injected or hallucinated text cannot become the stored promise.
 */
export function cleanLlmPromises(raw, text, selfKey) {
  const keysInText = new Set([...text.matchAll(ISSUE_KEY)].map((m) => m[1]));
  return (raw ?? [])
    .filter((p) => p && keysInText.has(p.watchKey) && p.watchKey !== selfKey && p.task?.trim()
      && p.quote?.trim() && text.includes(p.quote.trim()))
    // The task becomes a ticket summary: plain single-line text only.
    .map((p) => ({ watchKey: p.watchKey, task: p.task.replace(/\s+/g, ' ').trim().slice(0, 200), sentence: p.quote.trim().slice(0, 500) }));
}
