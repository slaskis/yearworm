// Everything the game can say out loud. Each line is recorded once, by
// tools/voice.py, and the game plays them back to back. Both use this file.
import { TEAMS } from './teams.js';

const COUNT = ['No cards', 'One card', 'Two cards', 'Three cards', 'Four cards', 'Five cards', 'Six cards', 'Seven cards', 'Eight cards', 'Nine cards', 'Ten cards'];

export const say = {
  up: (team) => `${team}, you're up!`,
  win: (team) => `${team} win!`,
  tie: "It's a tie!",
  have: 'You have',
  year: (y) => `${y},`,
  and: (y) => `and ${y}.`,
  before: (y) => `Before ${y}?`,
  after: (y) => `After ${y}?`,
  between: (y) => `Between ${y}`,
  next: 'Next song.',
  right: 'Right!',
  no: 'No.',
  song: (c) => `${c.title}, by ${c.artist}. ${c.year}.`,
  risk: (n) => `${COUNT[n]} at risk.`,
  lose: (n) => `You lose ${COUNT[n].toLowerCase()}.`,
  choose: 'Another song, or lock in?',
  lockToWin: 'Lock in to win!',
  howTo: 'When the music stops, say a year. Or say more, to keep listening.',
  whereTo: 'Say a year, or before or after a year.',
  yesNo: 'Yes or no?',
  whereThen: 'Okay, where then?',
  lockedFor: "I'll lock those in.",
  playAgain: 'Play again?',
  where: (team) => `${team}, where does it go?`,
  check: 'Got it. Say yes to check.',
  stole: (team) => `${team} steal the card!`,
  named: 'And you named the song, so you get a token.',
  noTokens: 'You have no tokens left.',
  tapWhenReady: "Tap the screen when you're ready.",
};

// "You have 1973, 1980, and 1997."
export function timeline(years) {
  const ys = [...new Set(years)];
  if (ys.length === 1) return [say.have, say.year(ys[0])];
  return [say.have, ...ys.slice(0, -1).map(say.year), say.and(ys.at(-1))];
}

// Where slot i is on a timeline with these years.
export function place(years, i) {
  if (i === 0) return [say.before(years[0])];
  if (i === years.length) return [say.after(years[i - 1])];
  return [say.between(years[i - 1]), say.and(years[i])];
}

export function allLines(cards) {
  const years = [...new Set(cards.map((c) => c.year))].sort();
  const counts = COUNT.map((_, n) => n).slice(1);
  return [...new Set([
    ...Object.values(say).filter((v) => typeof v === 'string'),
    ...TEAMS.flatMap((t) => [say.up(t.name), say.win(t.name), say.where(t.name), say.stole(t.name)]),
    ...counts.flatMap((n) => [say.risk(n), say.lose(n)]),
    ...years.flatMap((y) => [say.year(y), say.and(y), say.before(y), say.after(y), say.between(y)]),
    ...cards.map(say.song),
  ])];
}
