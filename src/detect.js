// Finds "conditional promises" in comment text, e.g.
//   "Pakai feature flag dulu, nanti hapus kalau PAY-12 sudah done."
//   "Remove this workaround once PAY-12 is released."
// A promise = a sentence that names another Jira issue AND a condition word
// AND a "finished" word. The watched issue becomes the tripwire's condition.
// Used as the fallback when Forge LLM extraction (extract.js) fails.
import { normVersion, isIsoDate } from './condition.js';

export const ISSUE_KEY = /\b([A-Z][A-Z0-9]+-\d+)\b/g;
const LINKED_KEY = /(?:\/browse\/|[?&]selectedIssue=)([A-Z][A-Z0-9]+-\d+)/;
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
    // Jira's editor turns a typed issue key into a smart link that only holds the URL.
    if (node.type === 'inlineCard') parts.push(node.attrs?.url?.match(LINKED_KEY)?.[1] ?? '');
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
 * Keeps only well-formed LLM results that are grounded in the comment: the quote is
 * verbatim, an issue key or version name really occurs in it, and a date is a real
 * date from today up to 5 years ahead. Injected or hallucinated values are dropped.
 */
export function cleanLlmPromises(raw, text, selfKey, today) {
  const keysInText = new Set([...text.matchAll(ISSUE_KEY)].map((m) => m[1]));
  const lower = text.toLowerCase();
  const maxDate = `${Number(today.slice(0, 4)) + 5}${today.slice(4)}`;
  const out = [];
  for (const p of raw ?? []) {
    if (!p?.task?.trim() || !p.quote?.trim() || !text.includes(p.quote.trim())) continue;
    let cond;
    if (p.conditionType === 'version') {
      if (p.version?.trim() && lower.includes(normVersion(p.version))) cond = { watchVersion: p.version.trim().slice(0, 50) };
    } else if (p.conditionType === 'date') {
      if (isIsoDate(p.date) && p.date >= today && p.date <= maxDate) cond = { watchDate: p.date };
    } else if (keysInText.has(p.watchKey) && p.watchKey !== selfKey) {
      cond = { watchKey: p.watchKey };
    }
    if (!cond) continue;
    // The task becomes a ticket summary: plain single-line text only. It is the model's
    // paraphrase, so it may not add links or issue keys the comment does not contain;
    // if it does, the verbatim quote is used instead.
    let task = p.task.replace(/\s+/g, ' ').trim();
    const foreignKey = [...task.matchAll(ISSUE_KEY)].some((m) => !keysInText.has(m[1]));
    if (/https?:\/\/|www\./i.test(task) || foreignKey) task = p.quote.replace(/\s+/g, ' ').trim();
    out.push({ ...cond, task: task.slice(0, 200), sentence: p.quote.trim().slice(0, 500) });
  }
  return out;
}
