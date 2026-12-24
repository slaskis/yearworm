import test from 'node:test';
import assert from 'node:assert/strict';
import { namesSong, parse } from '../site/js/voice.js';

const ys = [1960, 1975, 1990];
const place = (text, slot = null, years = ys) => parse(text, { phase: 'place', ys: years, slot });
const reveal = (text) => parse(text, { phase: 'reveal', ys, slot: 0 });

test('saying where the song goes', () => {
  for (const [text, slot] of [
    ['1980', 2], ['I think 1955', 0], ['maybe 2004?', 3], ['the 80s', 2], ['the 1960s', 1], ["'85", 2],
    ['before 1960', 0], ['before 1975', 1], ['after 1975', 2], ['after 1990', 3],
    ['between 1960 and 1975', 1], ['between 1990 and 1975', 2], ['first', 0], ['after everything', 3],
  ]) assert.deepEqual(place(text), { slot }, text);
  assert.deepEqual(place('before', null, [1980]), { slot: 0 });
  assert.deepEqual(place('later', null, [1980]), { slot: 1 });
});

test('vague or unrelated speech is ignored', () => {
  for (const text of ['between 1960 and 1990', 'before', 'are we there yet', 'take exit 7', 'yes', '']) assert.equal(place(text), null, text);
});

test('confirming, replaying and pushing on', () => {
  assert.equal(place('yes', 1), 'yes');
  assert.equal(place('no', 1), 'no');
  assert.deepEqual(place('no 1980', 1), { slot: 2 });
  for (const t of ['play it again', 'more', 'keep playing']) assert.equal(place(t), 'replay', t);
  assert.equal(parse('yes please', { phase: 'over', ys: [], slot: null }), 'restart');
  for (const t of ['another song', 'keep going', 'one more']) assert.equal(reveal(t), 'again', t);
  for (const t of ['lock in', 'login', 'lock them in', 'stop']) assert.equal(reveal(t), 'bank', t);
});

test('stealing and skipping', () => {
  const say = (text, o = {}) => parse(text, { phase: 'place', ys, slot: 1, rivals: [1, 4], ...o });
  assert.deepEqual(say('roosters steal'), { steal: 1 });
  assert.deepEqual(say('fox'), { steal: 4 });
  assert.equal(say('steal'), null); // who?
  assert.deepEqual(say('steel', { rivals: [4] }), { steal: 4 });
  assert.deepEqual(say('1980', { stealing: true }), { slot: 2 });
  assert.equal(say('skip this one'), 'skip');
  assert.equal(say('roosters', { slot: null }), null);
});

test('naming the song', () => {
  const card = { artist: 'Prince', title: '1999' };
  assert.ok(namesSong('1999 by Prince', card));
  assert.ok(!namesSong('1999', card));
  assert.ok(namesSong('it’s Jolene by Dolly Parton, 1973', { artist: 'Dolly Parton', title: 'Jolene' }));
  assert.equal(parse('1999 by Prince', { phase: 'place', ys, slot: null, card }), null);
  assert.deepEqual(parse('1999 by Prince from 1982', { phase: 'place', ys, slot: null, card }), { slot: 2 });
});
