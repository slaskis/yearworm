import test from 'node:test';
import assert from 'node:assert/strict';
import { initial, reduce, fits } from '../site/js/game.js';
import { matches, norm } from '../site/js/deezer.js';

const years = [1960, 1980, 1970, 1980, 1990, 2000, 2010];
const start = ({ target = 3, targets = [target, target], ...o } = {}) => reduce(initial, {
  type: 'start', players: targets.map((target, team) => ({ team, target })), years, order: [0, 1, 2, 3, 4, 5, 6], ...o,
});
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

const act = (s, ...actions) => actions.reduce(reduce, s);
const steal = (by) => ({ type: 'steal', by });
const select = (slot) => ({ type: 'select', slot });
const guess = { type: 'guess' };

test('a steal wins the card when the team is wrong and the thief is right', () => {
  const s = act(start(), select(0), steal(1), select(1), guess); // 1970 is after 1960
  assert.deepEqual([s.correct, s.stolenBy, s.players[1].tokens], [false, 1, 1]);
  assert.deepEqual(s.players[1].timeline, [2, 1]); // sorted into their own timeline
  const t = next(s);
  assert.deepEqual([t.turn, t.players[0].timeline, t.steals], [1, [0], []]);
});

test('a steal costs a token when the team was right', () => {
  const s = act(start(), select(1), steal(1), select(0), guess);
  assert.deepEqual([s.correct, s.stolenBy, s.players[1].tokens, s.players[1].timeline], [true, null, 1, [1]]);
});

test('stealing needs another spot, a token and a guess to bet against', () => {
  assert.equal(act(start(), steal(1)).stealing, null); // nothing to steal yet
  const s = act(start(), select(0));
  assert.equal(act(s, steal(0)).stealing, null); // not from yourself
  assert.equal(act(s, steal(1), select(0)).stealing, 1); // that spot is taken
  assert.deepEqual(act(s, steal(1), select(1), steal(1)).steals, []); // changed their mind
  assert.deepEqual(act(s, steal(1), select(1), select(1)).steals, []); // the team moved: bets are off
  const broke = { ...s, players: s.players.map((p) => ({ ...p, tokens: 0 })) };
  assert.equal(act(broke, steal(1)).stealing, null);
  assert.equal(act(broke, { type: 'skip' }), broke);
});

test('a steal can win the game', () => {
  const s = next(act(start({ targets: [5, 2] }), select(0), steal(1), select(1), guess));
  assert.deepEqual([s.phase, s.winners], ['over', [1]]);
});

test('each team has its own target', () => {
  assert.equal(next(play(start({ targets: [2, 9] }), 1)).phase, 'over');
  assert.equal(next(play(start({ targets: [9, 2] }), 1)).phase, 'place');
});

test('naming a song earns a token, a skip costs one', () => {
  const tokens = (s) => s.players[0].tokens;
  const named = act(start({ target: 5 }), { type: 'name' }, select(1), guess);
  assert.equal(tokens(named), 2);
  assert.equal(tokens(next(named)), 3);
  assert.equal(tokens(act(named, { type: 'name' }, { type: 'again' })), 2); // taken back
  const s = act(start(), { type: 'skip' });
  assert.deepEqual([tokens(s), s.card, s.turn], [1, 3, 0]);
});
