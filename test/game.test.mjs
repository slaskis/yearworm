import test from 'node:test';
import assert from 'node:assert/strict';
import { initial, reduce, fits } from '../site/js/game.js';
import { matches, norm } from '../site/js/deezer.js';

const years = [1960, 1980, 1970, 1980, 1990, 2000, 2010];
const start = (o = {}) => reduce(initial, { type: 'start', players: ['A', 'B'], target: 3, years, order: [0, 1, 2, 3, 4, 5, 6], ...o });
const play = (s, slot) => reduce(reduce(s, { type: 'select', slot }), { type: 'guess' });
const next = (s) => reduce(s, { type: 'next' });

test('deals one card each and draws one', () => {
  const s = start();
  assert.deepEqual(s.players.map((p) => p.timeline), [[0], [1]]);
  assert.equal(s.card, 2);
});

test('equal years fit on either side', () => {
  assert.ok(fits([1], years, 0, 3) && fits([1], years, 1, 3));
  assert.ok(!fits([1], years, 1, 2));
});

test('right keeps the card, wrong drops it', () => {
  let s = play(start(), 1);
  assert.ok(s.correct);
  assert.deepEqual(s.players[0].timeline, [0, 2]);
  s = next(s);
  assert.equal(s.turn, 1);
  s = play(s, 0); // 1980 before 1980 is fine
  assert.ok(s.correct);
  s = play(next(s), 0); // 1990 before 1960 is not
  assert.ok(!s.correct);
  assert.deepEqual(s.players[0].timeline, [0, 2]);
});

test('reaching the target wins', () => {
  const s = next(play(start({ target: 2 }), 1));
  assert.equal(s.phase, 'over');
  assert.deepEqual(s.winners, [0]);
});

test('an empty pile ends the game on card count', () => {
  const s = next(play(start({ order: [0, 1, 2] }), 0));
  assert.equal(s.phase, 'over');
  assert.deepEqual(s.winners, [0, 1]);
});

test('swap keeps the turn, and out-of-phase actions do nothing', () => {
  const s = start();
  const t = reduce(s, { type: 'swap' });
  assert.deepEqual([t.turn, t.card, t.slot], [0, 3, null]);
  for (const a of [{ type: 'guess' }, { type: 'again' }, { type: 'next' }, { type: 'select', slot: 9 }]) assert.equal(reduce(s, a), s);
});

test('song matching', () => {
  const t = (artist, title, title_version = '', album = '') => ({ title, title_version, artist: { name: artist }, album: { title: album } });
  assert.equal(norm('Beyoncé'), 'beyonce');
  assert.ok(matches({ artist: 'Dan + Shay', title: 'Tequila' }, t('Dan + Shay', 'Tequila')));
  assert.ok(matches({ artist: 'Kenny Rogers', title: 'Islands in the Stream' }, t('Kenny Rogers', 'Islands In the Stream (Duet with Dolly Parton)')));
  assert.ok(!matches({ artist: 'Taylor Swift', title: 'Love Story' }, t('Taylor Swift', 'Love Story (Taylor’s Version)', '(Taylor’s Version)')));
  assert.ok(!matches({ artist: 'Johnny Cash', title: 'Folsom Prison Blues' }, t('Johnny Cash', 'Folsom Prison Blues (Live at Folsom State Prison)')));
});

test('guessing again puts this turn at risk until it is locked in', () => {
  const again = (s) => reduce(s, { type: 'again' });
  const risky = again(play(start({ target: 5 }), 1)); // 1960, 1970*
  assert.deepEqual([risky.turn, risky.card, risky.fresh], [0, 3, [2]]);

  const lost = next(play(risky, 0)); // 1980 before 1960: wrong
  assert.deepEqual([lost.players[0].timeline, lost.turn, lost.fresh], [[0], 1, []]);

  const kept = next(play(risky, 2));
  assert.deepEqual([kept.players[0].timeline, kept.turn, kept.fresh], [[0, 2, 3], 1, []]);

  const wrong = play(start(), 0);
  assert.equal(again(wrong), wrong); // a wrong guess ends the turn
  const enough = play(start({ target: 2 }), 1);
  assert.equal(again(enough), enough);
});
