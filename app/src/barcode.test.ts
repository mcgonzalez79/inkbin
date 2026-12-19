// Run with: npm test (Node's built-in test runner; Node 22.18+ runs TypeScript directly).
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDigitOk, DuplicateGuard, describeBarcode, parseComicBarcode } from './barcode.ts';

test('check digits', () => {
  assert.ok(checkDigitOk('759606089543'));
  assert.ok(checkDigitOk('0759606089543'));
  assert.ok(!checkDigitOk('759606089544'));
  assert.ok(!checkDigitOk('123'));
});

test('a UPC-A with its add-on', () => {
  const b = parseComicBarcode('075960608954300111');
  assert.deepEqual(b, {
    upc: '759606089543',
    addOn: '00111',
    digits: '75960608954300111',
    issue: 1,
    cover: 1,
    printing: 1,
  });
  assert.equal(parseComicBarcode('759606089543 18123')?.digits, '75960608954318123');
  assert.equal(parseComicBarcode('0759606089543', '00111')?.addOn, '00111');
});

test('a UPC without its add-on', () => {
  const b = parseComicBarcode('0759606089543');
  assert.equal(b?.addOn, null);
  assert.equal(b?.digits, '759606089543');
  assert.equal(b?.issue, null);
});

test('not comic barcodes', () => {
  assert.equal(parseComicBarcode('9781302945893'), null, 'an ISBN');
  assert.equal(parseComicBarcode('0759606089544'), null, 'a bad check digit');
  assert.equal(parseComicBarcode('hello'), null);
});

test('what the add-on says', () => {
  assert.equal(describeBarcode(parseComicBarcode('075960608954318123')!), 'Issue 181, cover B, 3rd printing');
  assert.equal(describeBarcode(parseComicBarcode('075960608954300111')!), 'Issue 1');
  assert.equal(describeBarcode(parseComicBarcode('0759606089543')!), 'Barcode 759606089543');
});

test('the duplicate guard ignores a barcode while it stays in view', () => {
  const g = new DuplicateGuard(4000);
  assert.ok(g.accept('a', 0));
  assert.ok(!g.accept('a', 1000));
  assert.ok(!g.accept('a', 4500), 'still in view: each read restarts the quiet time');
  assert.ok(g.accept('a', 9000), 'gone for more than 4 seconds: another copy');
  assert.ok(g.accept('b', 9001));
  g.forget('b');
  assert.ok(g.accept('b', 9002));
});

test('a comic held in view stays counted once while only its UPC is read', () => {
  const g = new DuplicateGuard(4000);
  assert.ok(g.accept('75960608954300111', 0));
  assert.ok(g.touchUpc('759606089543', 3000));
  assert.ok(g.touchUpc('759606089543', 6000));
  assert.ok(!g.touchUpc('761941341828', 6000), 'a different series was never counted');
  assert.ok(!g.accept('75960608954300111', 9000), 'the add-on came back while the UPC was still in view');
  assert.ok(g.accept('75960608954300211', 9100), 'the next issue of the same series still counts');
});
