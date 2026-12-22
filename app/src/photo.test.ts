import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitWithin, hasTwoSizes, LARGE_TARGET, largePhoto, photoFiles, photoNames, SMALL_TARGET } from './photo.ts';

test('photos fit their box, keep their shape and are never made larger', () => {
  assert.deepEqual(fitWithin({ width: 3024, height: 4032 }, SMALL_TARGET.box), { width: 400, height: 533 });
  assert.deepEqual(fitWithin({ width: 3024, height: 4032 }, LARGE_TARGET.box), { width: 900, height: 1200 });
  assert.deepEqual(fitWithin({ width: 200, height: 300 }, SMALL_TARGET.box), { width: 200, height: 300 });
});

test('the larger copy is found from the small one', () => {
  const { small, large } = photoNames('u1/copy-5-123', 'webp');
  assert.equal(small, 'u1/copy-5-123-400.webp');
  assert.equal(largePhoto(small), large);
  assert.deepEqual(photoFiles('u1/copy-5-123-400.jpg'), ['u1/copy-5-123-400.jpg', 'u1/copy-5-123-1200.jpg']);
});

test('photos from before have one file', () => {
  assert.equal(hasTwoSizes('u1/copy-5-123.jpg'), false);
  assert.equal(largePhoto('u1/copy-400-1700000000000.jpg'), null);
  assert.deepEqual(photoFiles('u1/copy-5-123.jpg'), ['u1/copy-5-123.jpg']);
});
