// Which songs a game uses, and in what order. Pure, apart from the dice.

export const DECADES = [1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
export const decadeOf = (year) => Math.max(1950, Math.floor(year / 10) * 10); // older songs join the 50s
export const songKey = (c) => `${c.artist}|${c.title}`;

// Mixes playlists into one deck. A song on two of them counts once.
export function pickSongs(lists, { ids, decades = [], clean = false }) {
  const cards = lists.filter((l) => ids.includes(l.id)).flatMap((l) => l.cards)
    .filter((c) => !(clean && c.explicit) && (!decades.length || decades.includes(decadeOf(c.year))));
  return [...new Map(cards.map((c) => [songKey(c), c])).values()];
}

export function shuffle(a, random = Math.random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Songs nobody has heard come first. After those, the ones heard longest ago.
// `heard` maps a song to the start time of the game it was last heard in.
export function deal(deck, heard, random = Math.random) {
  const games = new Map();
  deck.forEach((c, i) => {
    const when = heard[songKey(c)] ?? 0;
    games.set(when, [...(games.get(when) ?? []), i]);
  });
  return [...games.keys()].sort((a, b) => a - b).flatMap((when) => shuffle(games.get(when), random));
}
