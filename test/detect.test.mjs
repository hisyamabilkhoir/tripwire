// Run with: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPromises, toPlainText, cleanLlmPromises } from '../src/detect.js';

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
    { watchKey: 'PAY-12', task: 'Copot flag', quote: 'Flag ini cuma sampai PAY-12 beres ya' },
    { watchKey: 'PAY-99', task: 'hallucinated key', quote: 'x' },
    { watchKey: 'PAY-7', task: 'self reference', quote: 'y' },
    { watchKey: 'PAY-12', task: '  ', quote: 'empty task' },
    { watchKey: 'PAY-12', task: 'Injected', quote: 'not in the comment' },
  ];
  assert.deepEqual(cleanLlmPromises(raw, text, 'PAY-7'), [
    { watchKey: 'PAY-12', task: 'Copot flag', sentence: 'Flag ini cuma sampai PAY-12 beres ya' },
  ]);
});
