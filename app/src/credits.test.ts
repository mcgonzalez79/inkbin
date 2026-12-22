import assert from 'node:assert/strict';
import test from 'node:test';
import { credits, seriesFact } from './credits.ts';

test('credits: the creative team in reading order, everyone else apart', () => {
  const { team, others } = credits([
    { name: 'Alan Fine', roles: ['Executive Producer'] },
    { name: 'Alanna Smith', roles: ['Associate Editor'] },
    { name: 'Al Ewing', roles: ['Writer'] },
    { name: 'Alex Ross', roles: ['Cover'] },
    { name: 'C. B. Cebulski', roles: ['Editor In Chief'] },
    { name: 'Cory Petit', roles: ['Letterer'] },
    { name: 'Dan Buckley', roles: ['President'] },
    { name: 'Joe Bennett', roles: ['Penciller', 'Cover'] },
    { name: 'Joe Quesada', roles: ['Chief Creative Officer'] },
    { name: 'Paul Mounts', roles: ['Colorist'] },
    { name: 'Ruy José', roles: ['Inker'] },
    { name: 'Tom Brevoort', roles: ['Editor'] },
  ]);
  assert.deepEqual(team, [
    ['Writer', 'Al Ewing'],
    ['Penciller', 'Joe Bennett'],
    ['Cover', 'Alex Ross, Joe Bennett'],
    ['Inker', 'Ruy José'],
    ['Colorist', 'Paul Mounts'],
    ['Letterer', 'Cory Petit'],
  ]);
  assert.deepEqual(others.map(([r]) => r), ['Executive Producer', 'Associate Editor', 'Editor In Chief', 'President', 'Chief Creative Officer', 'Editor']);
});

test('credits: Comic Vine words, other creative roles, and nobody named twice', () => {
  const { team, others } = credits([
    { name: 'A', roles: ['penciler', 'cover', 'artist'] },
    { name: 'B', roles: ['colorist'] },
    { name: 'C', roles: ['Story', 'Story'] },
    { name: 'D', roles: [] },
    { name: 'E', roles: ['production'] },
  ]);
  assert.deepEqual(team, [['Penciller', 'A'], ['Cover', 'A'], ['Colorist', 'B'], ['Artist', 'A'], ['Story', 'C'], ['Creator', 'D']]);
  assert.deepEqual(others, [['Production', 'E']]);
  assert.deepEqual(credits([]), { team: [], others: [] });
});

test('seriesFact says as much as is known', () => {
  assert.equal(seriesFact({ start_year: 2018, end_year: 2021, total_issues: 51 }), '2018\u20132021, 51 issues');
  assert.equal(seriesFact({ start_year: 2012, end_year: null, total_issues: null }), '2012\u2013');
  assert.equal(seriesFact({ start_year: 1986, end_year: 1986, total_issues: 1 }), '1986, 1 issue');
  assert.equal(seriesFact({ start_year: null, end_year: null, total_issues: 3 }), '3 issues');
  assert.equal(seriesFact(null), '');
});
