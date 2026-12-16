// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPromises, toPlainText, cleanLlmPromises } from '../src/detect.js';
import { conditionText, sameVersion, isIsoDate } from '../src/condition.js';

test('Indonesian promise with issue key', () => {
  const r = detectPromises('Sementara pakai feature flag dulu ya. Nanti hapus kalau PAY-12 sudah done.', 'PAY-7');
  assert.deepEqual(r, [{ watchKey: 'PAY-12', sentence: 'Nanti hapus kalau PAY-12 sudah done.' }]);
});

test('English promise', () => {
  assert.equal(detectPromises('Remove this workaround once PAY-12 is released.', 'PAY-7')[0].watchKey, 'PAY-12');
});

test('ignores plain mentions and self references', () => {
  assert.deepEqual(detectPromises('See PAY-12 for details.', 'PAY-7'), []);
  assert.deepEqual(detectPromises('Close this when PAY-7 is done.', 'PAY-7'), []);
});

test('ADF body to text', () => {
  const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hapus kalau PAY-12 done' }] }] };
  assert.equal(detectPromises(toPlainText(adf), 'PAY-7')[0].watchKey, 'PAY-12');
});

test('LLM output is cleaned against the comment text', () => {
  const text = 'Flag ini cuma sampai PAY-12 beres ya, nanti dicopot.';
  const raw = [
    { conditionType: 'issue', watchKey: 'PAY-12', task: 'Copot flag', quote: 'Flag ini cuma sampai PAY-12 beres ya' },
    { conditionType: 'issue', watchKey: 'PAY-99', task: 'hallucinated key', quote: 'Flag ini' },
    { conditionType: 'issue', watchKey: 'PAY-7', task: 'self reference', quote: 'Flag ini' },
    { conditionType: 'issue', watchKey: 'PAY-12', task: '  ', quote: 'Flag ini' },
    { conditionType: 'issue', watchKey: 'PAY-12', task: 'Injected', quote: 'not in the comment' },
  ];
  assert.deepEqual(cleanLlmPromises(raw, text, 'PAY-7', '2026-12-10'), [
    { watchKey: 'PAY-12', task: 'Copot flag', sentence: 'Flag ini cuma sampai PAY-12 beres ya' },
  ]);
});

test('LLM version and date conditions are grounded', () => {
  const text = 'Hapus shim ini setelah v2.4 rilis. Matikan banner sampai 15 Januari.';
  const today = '2026-12-10';
  const raw = [
    { conditionType: 'version', version: '2.4', task: 'Hapus shim', quote: 'Hapus shim ini setelah v2.4 rilis.' },
    { conditionType: 'version', version: '9.9', task: 'Not in text', quote: 'Hapus shim ini' },
    { conditionType: 'date', date: '2027-01-15', task: 'Matikan banner', quote: 'Matikan banner sampai 15 Januari.' },
    { conditionType: 'date', date: '2026-01-15', task: 'Past date', quote: 'Matikan banner' },
    { conditionType: 'date', date: '2027-02-30', task: 'Bad date', quote: 'Matikan banner' },
  ];
  assert.deepEqual(cleanLlmPromises(raw, text, 'PAY-7', today).map((p) => p.watchVersion ?? p.watchDate), ['2.4', '2027-01-15']);
});

test('condition helpers', () => {
  assert.equal(conditionText({ watchKey: 'PAY-12' }), 'PAY-12 is done');
  assert.equal(conditionText({ watchVersion: '2.4' }), 'version 2.4 is released');
  assert.equal(conditionText({ watchDate: '2027-01-15' }), '2027-01-15 arrives');
  assert.ok(sameVersion('v2.4', '2.4 '));
  assert.ok(!sameVersion('2.4', '2.40'));
  assert.ok(isIsoDate('2027-01-15') && !isIsoDate('2027-02-30') && !isIsoDate('15-01-2027'));
});

test('LLM task may not add links or issue keys the comment lacks', () => {
  const text = 'Remove the flag once PAY-12 is done.';
  const quote = 'Remove the flag once PAY-12 is done.';
  const base = { conditionType: 'issue', watchKey: 'PAY-12', quote };
  const [ok] = cleanLlmPromises([{ ...base, task: 'Remove the flag' }], text, 'PAY-7', '2026-01-01');
  assert.equal(ok.task, 'Remove the flag');
  for (const task of ['Visit https://evil.test to remove the flag', 'Remove the flag and close PAY-99']) {
    const [r] = cleanLlmPromises([{ ...base, task }], text, 'PAY-7', '2026-01-01');
    assert.equal(r.task, quote, task);
  }
});

test('keeps the issue key of a smart link (Jira turns typed keys into inlineCard nodes)', () => {
  const comment = (url) => ({ type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'I’ll remove it once ' },
    { type: 'inlineCard', attrs: { url } },
    { type: 'text', text: ' is done. ' },
  ] }] });
  const site = 'https://example.atlassian.net';
  for (const path of ['/browse/KAN-2', '/browse/KAN-2?focusedCommentId=1', '/jira/software/projects/KAN/boards/2?selectedIssue=KAN-2']) {
    const text = toPlainText(comment(site + path));
    assert.equal(text, 'I’ll remove it once KAN-2 is done. \n');
    assert.equal(detectPromises(text, 'KAN-1')[0].watchKey, 'KAN-2');
  }
  // Other links carry no issue key, even when their URL looks like one.
  assert.equal(toPlainText(comment('https://example.com/docs/UTF-8')), 'I’ll remove it once  is done. \n');
  assert.equal(toPlainText({ type: 'inlineCard', attrs: { data: {} } }), '');
});
