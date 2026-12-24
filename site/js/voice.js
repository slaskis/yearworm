// Turns what someone said into a game command. Pure, so it can be tested
// without a microphone.

// The gap where a year fits. Equal years count as fitting before the card.
export const slotForYear = (ys, y) => ys.filter((v) => v < y).length;

function findYears(text) {
  const out = [];
  for (const m of text.matchAll(/\b(\d{4}|\d{2})(s?)\b/g)) {
    let y = Number(m[1]);
    if (y < 100) y += y < 30 ? 2000 : 1900;
    if (y >= 1900 && y < 2100) out.push(m[2] ? y + 5 : y); // "the 80s" means 1985
  }
  return out;
}

// `ys` are the years on the timeline, in order. Returns one of
// {slot}, 'yes', 'no', 'replay', 'again', 'bank' or null.
export function parse(text, { phase, ys, slot }) {
  const t = text.toLowerCase().replace(/[’']/g, '');
  const has = (re) => re.test(t);

  if (phase === 'over') {
    if (has(/\b(yes|yeah|yep|sure|okay|ok|again|play)\b/)) return 'restart';
    return has(/\b(no|nope|stop|done)\b/) ? 'done' : null;
  }
  if (phase === 'reveal') {
    if (has(/\b(lock|log|bank|stop|save|done)/)) return 'bank';
    if (has(/\b(another|again|more|next|continue|keep going|go on|yes|yeah)\b/)) return 'again';
    return null;
  }

  const said = findYears(t);
  if (said.length >= 2 && has(/\b(between|and|to)\b/)) {
    const [a, b] = said.slice(0, 2).sort((x, y) => x - y);
    const from = ys.filter((v) => v <= a).length;
    const to = ys.filter((v) => v < b).length;
    return from === to ? { slot: from } : null; // cards in between: too vague
  }
  if (said.length === 1) {
    const [y] = said;
    if (has(/\b(before|earlier|older)\b/)) return { slot: slotForYear(ys, y) };
    if (has(/\b(after|later|newer|since)\b/)) return { slot: ys.filter((v) => v <= y).length };
    return { slot: slotForYear(ys, y) };
  }
  if (said.length) return null;
  if (has(/\b(first|oldest|before (them )?all|before everything)\b/)) return { slot: 0 };
  if (has(/\b(last|newest|after (them )?all|after everything)\b/)) return { slot: ys.length };
  if (ys.length === 1 && has(/\b(before|earlier|older)\b/)) return { slot: 0 };
  if (ys.length === 1 && has(/\b(after|later|newer)\b/)) return { slot: 1 };
  if (has(/\b(replay|repeat|again|play|more|continue|keep)\b/)) return 'replay';
  if (slot !== null && has(/\b(no|nope|wrong|change|cancel)\b/)) return 'no';
  if (slot !== null && has(/\b(yes|yeah|yep|yup|sure|correct|right|check|okay|ok)\b/)) return 'yes';
  return null;
}
