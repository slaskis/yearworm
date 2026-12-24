// Prints every line the game can say, as JSON, for tools/voice.py.
import { readFileSync } from 'node:fs';
import { allLines } from '../site/js/lines.js';

const decks = JSON.parse(readFileSync(new URL('../site/decks.json', import.meta.url)));
console.log(JSON.stringify(allLines(decks.flatMap((d) => d.cards))));
