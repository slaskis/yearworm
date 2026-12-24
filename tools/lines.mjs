// Prints every line the game can say, as JSON, for tools/voice.py.
import { readFileSync } from 'node:fs';
import { allLines, say } from '../site/js/lines.js';

const decks = JSON.parse(readFileSync(new URL('../site/decks.json', import.meta.url)));
const cards = decks.flatMap((d) => d.cards);
const swedish = new Set(cards.filter((c) => c.lang === 'sv').map(say.song));
console.log(JSON.stringify(allLines(cards).map((text) => [text, swedish.has(text) ? 'sv' : 'en'])));
