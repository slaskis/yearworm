// The rules, as a pure (state, action) -> state function. No DOM, audio or
// randomness in here, so the same code can later run for phones or on a server.
//
// Cards are indexes into the deck. `years` (index -> year) is part of the state
// so that the rules never need the deck itself. Teams are referred to by their
// place in `players`.
//
// `fresh` holds the cards won during this turn. They sit in the timeline, but a
// wrong guess loses them until the player locks them in.
//
// Tokens pay for skipping a song or for a steal: a bet, on another team's turn,
// that they are wrong and that you know the right spot. Naming a song earns one.

export const START_TOKENS = 2;
export const MAX_TOKENS = 5;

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
      const players = a.players.map((p) => ({ ...p, tokens: START_TOKENS, timeline: [pile.shift()] }));
      return draw({ years: a.years, players, turn: 0, pile, fresh: [] });
    }
    case 'select': {
      if (s.phase !== 'place' || a.slot < 0 || a.slot > s.players[s.turn].timeline.length) return s;
      if (s.stealing === null) return a.slot === s.slot ? s : { ...s, slot: a.slot, steals: [] };
      if (a.slot === s.slot || s.steals.some((t) => t.slot === a.slot)) return s; // taken
      return { ...s, stealing: null, steals: [...s.steals, { by: s.stealing, slot: a.slot }] };
    }
    case 'steal': // starts a steal, or takes it back
      if (s.phase !== 'place' || s.slot === null) return s;
      if (s.stealing === a.by) return { ...s, stealing: null };
      if (s.steals.some((t) => t.by === a.by)) return { ...s, stealing: null, steals: s.steals.filter((t) => t.by !== a.by) };
      return canSteal(s, a.by) ? { ...s, stealing: a.by } : s;
    case 'guess': {
      if (s.phase !== 'place' || s.slot === null) return s;
      const correct = fits(s.players[s.turn].timeline, s.years, s.slot, s.card);
      const thief = correct ? undefined : s.steals.find((t) => fits(s.players[s.turn].timeline, s.years, t.slot, s.card));
      const players = s.players.map((p, i) => {
        if (i === s.turn) return correct ? { ...p, timeline: p.timeline.toSpliced(s.slot, 0, s.card) } : p;
        const paid = s.steals.some((t) => t.by === i) ? { ...p, tokens: p.tokens - 1 } : p;
        return i === thief?.by ? { ...paid, timeline: insert(paid.timeline, s.years, s.card) } : paid;
      });
      return { ...s, phase: 'reveal', correct, players, stealing: null, stolenBy: thief?.by ?? null, fresh: correct ? [...s.fresh, s.card] : s.fresh };
    }
    case 'name': // the team knew the artist and the title; the token is paid when they move on
      return s.phase === 'place' || s.phase === 'reveal' ? { ...s, named: a.named ?? !s.named } : s;
    case 'again': // push your luck: another song, with this turn's cards still at risk
      return s.phase === 'reveal' && s.correct && !reached(s) ? draw(settle(s)) : s;
    case 'next': { // after a right guess this locks the cards in, after a wrong one it drops them
      if (s.phase !== 'reveal') return s;
      const t = settle(s);
      if (t.correct && reached(t)) return { ...t, phase: 'over', winners: [t.turn], fresh: [] };
      const players = t.correct ? t.players : t.players.map((p, i) => i === t.turn ? { ...p, timeline: p.timeline.filter((c) => !t.fresh.includes(c)) } : p);
      const after = { ...t, players, fresh: [] };
      if (t.stolenBy !== null && reached(after, t.stolenBy)) return { ...after, phase: 'over', winners: [t.stolenBy] };
      return draw({ ...after, turn: (t.turn + 1) % t.players.length });
    }
    case 'skip': // costs a token, even with cards at risk
      if (s.phase !== 'place' || s.players[s.turn].tokens < 1) return s;
      return draw({ ...s, players: s.players.map((p, i) => i === s.turn ? { ...p, tokens: p.tokens - 1 } : p) });
    case 'swap': // the song can't be played: same player, new card, no charge
      return s.phase === 'place' ? draw(s) : s;
    case 'reset':
      return initial;
    default:
      return s;
  }
}

// Enough cards to win, counting the ones not locked in yet.
export const reached = (s, i = s.turn) => s.players[i].timeline.length >= s.players[i].target;

// A steal needs a token and a spot that nobody has picked yet.
export const canSteal = (s, i) => s.phase === 'place' && s.slot !== null && i !== s.turn && s.players[i].tokens > 0 &&
  !s.steals.some((t) => t.by === i) && s.steals.length < s.players[s.turn].timeline.length;

const insert = (timeline, years, card) => timeline.toSpliced(timeline.filter((c) => years[c] <= years[card]).length, 0, card);

const settle = (s) => !s.named ? s
  : { ...s, players: s.players.map((p, i) => i === s.turn ? { ...p, tokens: Math.min(MAX_TOKENS, p.tokens + 1) } : p) };

function draw(s) {
  const clean = { ...s, slot: null, stealing: null, steals: [], stolenBy: null, named: false };
  if (s.pile.length === 0) {
    const left = (p) => p.target - p.timeline.length;
    const least = Math.min(...s.players.map(left));
    return { ...clean, phase: 'over', winners: s.players.flatMap((p, i) => left(p) === least ? [i] : []) };
  }
  const [card, ...pile] = s.pile;
  return { ...clean, phase: 'place', card, pile };
}
