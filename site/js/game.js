// The rules, as a pure (state, action) -> state function. No DOM, audio or
// randomness in here, so the same code can later run for phones or on a server.
//
// Cards are indexes into the deck. `years` (index -> year) is part of the state
// so that the rules never need the deck itself.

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
      const players = a.players.map((name) => ({ name, timeline: [pile.shift()] }));
      return { phase: 'place', target: a.target, years: a.years, players, turn: 0, card: pile.shift(), pile, slot: null };
    }
    case 'select':
      if (s.phase !== 'place' || a.slot < 0 || a.slot > s.players[s.turn].timeline.length) return s;
      return { ...s, slot: a.slot };
    case 'lock': {
      if (s.phase !== 'place' || s.slot === null) return s;
      const me = s.players[s.turn];
      const correct = fits(me.timeline, s.years, s.slot, s.card);
      const players = correct
        ? s.players.map((p, i) => i === s.turn ? { ...p, timeline: p.timeline.toSpliced(s.slot, 0, s.card) } : p)
        : s.players;
      return { ...s, phase: 'reveal', correct, players };
    }
    case 'next': {
      if (s.phase !== 'reveal') return s;
      if (s.players[s.turn].timeline.length >= s.target) return { ...s, phase: 'over', winners: [s.turn] };
      return draw({ ...s, turn: (s.turn + 1) % s.players.length });
    }
    case 'swap': // the song can't be played: same player, new card
      return s.phase === 'place' ? draw(s) : s;
    case 'reset':
      return initial;
    default:
      return s;
  }
}

function draw(s) {
  if (s.pile.length === 0) {
    const most = Math.max(...s.players.map((p) => p.timeline.length));
    return { ...s, phase: 'over', winners: s.players.flatMap((p, i) => p.timeline.length === most ? [i] : []) };
  }
  const [card, ...pile] = s.pile;
  return { ...s, phase: 'place', card, pile, slot: null };
}
