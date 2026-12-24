import test from 'node:test';
import assert from 'node:assert/strict';
import { deal, pickSongs } from '../site/js/songs.js';

const card = (title, year, explicit) => ({ artist: 'A', title, year, explicit });
const lists = [
  { id: 'x', cards: [card('old', 1949), card('eighties', 1985), card('rude', 1986, true)] },
  { id: 'y', cards: [card('eighties', 1985), card('new', 2024)] },
];
const titles = (o) => pickSongs(lists, o).map((c) => c.title);

test('filters', () => {
  assert.deepEqual(titles({ ids: ['x', 'y'] }), ['old', 'eighties', 'rude', 'new']);
  assert.deepEqual(titles({ ids: ['x'], clean: true }), ['old', 'eighties']);
  assert.deepEqual(titles({ ids: ['x', 'y'], decades: [1950, 2020] }), ['old', 'new']);
});

test('unheard songs first, then the ones heard longest ago', () => {
  const deck = pickSongs(lists, { ids: ['x', 'y'] });
  const order = deal(deck, { 'A|old': 200, 'A|eighties': 100 }).map((i) => deck[i].title);
  assert.deepEqual([order.slice(0, 2).sort(), order.slice(2)], [['new', 'rude'], ['eighties', 'old']]);
});
