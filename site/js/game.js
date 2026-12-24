// The rules, as a pure (state, action) -> state function. No DOM, audio or
// randomness in here, so the same code can later run for phones or on a server.
//
// Cards are indexes into the deck. `years` (index -> year) is part of the state
// so that the rules never need the deck itself.

//
// `fresh` holds the cards won during this turn. They sit in the timeline, but a
// wrong guess loses them until the player locks them in.

export const initial = { phase: 'setup' };

// A slot is a gap in a timeline: 0 is before the first card, n after the last.
export function fits(timeline, years, slot, card) {
  const y = years[card];
  return (slot === 0 || years[timeline[slot - 1]] <= y) &&
    (slot === timeline.length || years[timeline[slot]] >= y);
}

export function reduce(s, a) {
  switch (a.type) {
    case 'start': {
      const pile = [...a.order];
      const players = a.players.map((team) => ({ team, timeline: [pile.shift()] }));
      return { phase: 'place', target: a.target, years: a.years, players, turn: 0, card: pile.shift(), pile, slot: null, fresh: [] };
    }
    case 'select':
      if (s.phase !== 'place' || a.slot < 0 || a.slot > s.players[s.turn].timeline.length) return s;
      return { ...s, slot: a.slot };
    case 'guess': {
      if (s.phase !== 'place' || s.slot === null) return s;
      const correct = fits(s.players[s.turn].timeline, s.years, s.slot, s.card);
      if (!correct) return { ...s, phase: 'reveal', correct };
      return { ...s, phase: 'reveal', correct, fresh: [...s.fresh, s.card], players: withTimeline(s, (t) => t.toSpliced(s.slot, 0, s.card)) };
    }
    case 'again': // push your luck: another song, with this turn's cards still at risk
      return s.phase === 'reveal' && s.correct && !reached(s) ? draw(s) : s;
    case 'next': { // after a right guess this locks the cards in, after a wrong one it drops them
      if (s.phase !== 'reveal') return s;
      if (s.correct && reached(s)) return { ...s, phase: 'over', winners: [s.turn], fresh: [] };
      const players = s.correct ? s.players : withTimeline(s, (t) => t.filter((c) => !s.fresh.includes(c)));
      return draw({ ...s, players, fresh: [], turn: (s.turn + 1) % s.players.length });
    }
    case 'swap': // the song can't be played: same player, new card
      return s.phase === 'place' ? draw(s) : s;
    case 'reset':
      return initial;
    default:
      return s;
  }
}

// Enough cards to win, counting the ones not locked in yet.
export const reached = (s) => s.players[s.turn].timeline.length >= s.target;

const withTimeline = (s, change) => s.players.map((p, i) => i === s.turn ? { ...p, timeline: change(p.timeline) } : p);

function draw(s) {
  if (s.pile.length === 0) {
    const most = Math.max(...s.players.map((p) => p.timeline.length));
    return { ...s, phase: 'over', winners: s.players.flatMap((p, i) => p.timeline.length === most ? [i] : []) };
  }
  const [card, ...pile] = s.pile;
  return { ...s, phase: 'place', card, pile, slot: null };
}
