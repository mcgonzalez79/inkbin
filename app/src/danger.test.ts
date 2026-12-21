import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteConfirmed, deleteSummary, resetProgress } from './danger.ts';

test('delete summary lists only what there is', () => {
  assert.deepEqual(deleteSummary({ comics: 43, boxes: 3, series: 6, wants: 1, photos: 0 }), [
    '43 comics',
    '3 boxes (your inbox bin stays, empty)',
    'Collecting goals and home-screen picks for 6 series',
    '1 comic on your wanted list',
  ]);
  assert.deepEqual(deleteSummary({ comics: 1, boxes: 1, series: 0, wants: 0, photos: 2 }), [
    '1 comic',
    '1 box (your inbox bin stays, empty)',
    '2 cover photos you took',
  ]);
  assert.deepEqual(deleteSummary({ comics: 0, boxes: 0, series: 0, wants: 0, photos: 0 }), []);
});

test('only DELETE in capitals confirms', () => {
  assert.equal(deleteConfirmed('DELETE'), true);
  assert.equal(deleteConfirmed('  DELETE '), true);
  assert.equal(deleteConfirmed('delete'), false);
  assert.equal(deleteConfirmed('DELET'), false);
});

test('reset progress lines', () => {
  assert.equal(resetProgress({ ok: true, next: 12, total: 42 }), 'Loading the sample comics: 12 of 42\u2026');
  assert.match(resetProgress({ ok: true, next: 12, total: 42, waitSeconds: 40 }, 31), /carrying on in 31 s/);
  assert.equal(resetProgress({ ok: true, done: true, next: 42, total: 42, skipped: [] }), 'Sample comics loaded.');
  assert.equal(resetProgress({ ok: true, done: true, skipped: [] }, 0, true), 'Demo reset: the sample collection is back.');
  assert.match(resetProgress({ ok: true, done: true, skipped: ['Saga (2012) #8'] }), /left out: Saga \(2012\) #8\./);
  assert.equal(resetProgress({ ok: false, message: 'Only the owner can reset the demo account.' }), 'Only the owner can reset the demo account.');
});
