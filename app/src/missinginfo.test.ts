import assert from 'node:assert/strict';
import test from 'node:test';
import type { Candidate } from './lookup.ts';
import { creatorLines, sameRun } from './missinginfo.ts';

const choice = (id: number, startYear: number | null, volume: number | null = null): Candidate => ({
  source: 'metron',
  id,
  series: 'Batman',
  startYear,
  volume,
  publisher: 'DC',
  number: '4',
  coverDate: null,
  image: null,
});

test('sameRun picks the one choice from the same run', () => {
  const list = [choice(1, 1940), choice(2, 1987), choice(3, 2011)];
  assert.equal(sameRun(list, '1987')?.id, 2);
  assert.equal(sameRun(list, '1999'), null);
  assert.equal(sameRun(list, ''), null);
});

test('sameRun reads volumes and refuses a tie', () => {
  assert.equal(sameRun([choice(1, null, 1), choice(2, null, 2)], 'Vol. 2')?.id, 2);
  assert.equal(sameRun([choice(1, 1987), choice(2, 1987)], '1987'), null);
});

test('creatorLines groups names by their first role', () => {
  assert.deepEqual(
    creatorLines([
      { name: 'Chris Claremont', roles: ['Writer'] },
      { name: 'John Byrne', roles: ['Penciller', 'Cover'] },
      { name: 'Terry Austin', roles: ['Inker'] },
      { name: 'Ann Nocenti', roles: ['Writer'] },
      { name: 'Somebody', roles: [] },
    ]),
    [
      ['Writer', 'Chris Claremont, Ann Nocenti'],
      ['Penciller', 'John Byrne'],
      ['Inker', 'Terry Austin'],
      ['Creator', 'Somebody'],
    ],
  );
  assert.deepEqual(creatorLines([]), []);
});
