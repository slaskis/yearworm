import { canSteal, initial, MAX_TOKENS, reached, reduce } from './game.js';
import { findPreview, FRESH_MS } from './deezer.js';
import { deal, DECADES, pickSongs, songKey } from './songs.js';
import { namesSong, parse } from './voice.js';
import { TEAMS } from './teams.js';
import { place, say as line, timeline } from './lines.js';
import { beep, isApple, loadVoice, prepare, silence, speak, unlock as unlockVoice, wakeMic } from './speech.js';

const SAVE = 'yearworm-v4';          // the game in progress
const PREFS = 'yearworm-setup';      // the choices on the start screen
const HEARD = 'yearworm-heard';      // song -> start of the game it was last heard in
const REPO = 'https://github.com/slaskis/yearworm';
const TARGETS = [3, 4, 5, 6, 7, 8, 9, 10];
const app = document.getElementById('app');
// Two players: while one plays, the other loads the next song.
const tapes = [document.getElementById('audio'), document.getElementById('audio2')];
let audio = tapes[0];

let lists = [];               // every playlist: {id, name, cards}
let deck = [];                // the cards of the chosen playlists
let state = initial;
let clip = { status: 'idle' }; // idle | loading | ready | offline
let misses = 0;                // songs in a row that Deezer couldn't play
let request = 0;
let setup = { teams: [0, 1], target: 10, targets: {}, lists: [], decades: [], clean: true, car: false, voice: false };
let heard = {};
let gameStart = 0;

// ---- state ----

function dispatch(action) {
  const before = state;
  state = reduce(state, action);
  if (state === before) return;
  remember(before);
  hush();
  save();
  if (state.phase === 'place' && (state.card !== before.card || before.phase !== 'place')) cue();
  if (state.phase === 'setup' || state.phase === 'over') { stop(); ahead.clear(); }
  if (state.phase !== before.phase) { announce(); converse(); }
  keepAwake();
  render();
}

// A song counts as heard once its answer is shown, or once it is skipped.
function remember(before) {
  const seen = state.phase === 'reveal' ? [state.card]
    : before.phase === 'setup' ? state.players.flatMap((p) => p.timeline)
      : before.phase === 'place' && state.card !== before.card ? [before.card] : [];
  if (!seen.length) return;
  for (const c of seen) heard[songKey(deck[c])] = gameStart;
  store(HEARD, heard);
}

function store(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode: nothing survives a reload */ }
}

function stored(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function save() {
  store(PREFS, setup);
  store(SAVE, state.phase === 'setup' ? null : { state, deck, gameStart });
}

function restore() {
  heard = stored(HEARD) ?? {};
  const prefs = stored(PREFS);
  if (prefs) {
    setup = { ...setup, ...prefs, voice: !!prefs.voice && canListen };
    setup.lists = setup.lists.filter((id) => lists.some((l) => l.id === id));
  }
  // The deck is saved along with the game, so an update to the playlists can't upset it.
  const game = stored(SAVE);
  if (game) ({ state, deck, gameStart } = game);
}

// ---- audio ----
// The clip is looked up as soon as a card is drawn, so that play() can run
// directly inside the tap. iOS refuses audio that starts after a network wait.

const ahead = new Map(); // card -> {found, tape}, looked up before its turn

function stop() {
  request++;
  audio.pause();
  audio.removeAttribute('src');
  clip = { status: 'idle' };
}

const isFresh = (found) => !found || Date.now() - found.at < FRESH_MS;

async function cue() {
  stop();
  const mine = request;
  clip = { status: 'loading' };
  const ready = ahead.get(state.card);
  ahead.delete(state.card);
  let found;
  if (ready && isFresh(ready.found)) {
    found = ready.found;
  } else {
    try {
      found = await findPreview(deck[state.card], setup.clean);
    } catch {
      if (mine !== request) return;
      clip = { status: 'offline' };
      return render();
    }
    if (mine !== request) return;
  }
  await null; // a song found ahead of time must still wait for the turn to be announced
  if (mine !== request) return;
  if (!found) return skipSong();
  misses = 0;
  clip = { status: 'ready', ...found };
  if (ready?.tape && found === ready.found) audio = ready.tape;
  else audio.src = found.url;
  render();
  lookAhead();
  if (!setup.car) return;
  await said; // let the turn be read out before the song starts
  setSession('playback');
  // If the browser refuses (after a reload, say), the Play button still works.
  if (mine === request && state.phase === 'place' && audio.paused) audio.play().catch(() => {});
}

// Finds the next few songs early and loads the very next one, so that a short
// dead zone doesn't stop the game.
async function lookAhead() {
  const mine = request;
  const next = state.pile.slice(0, 3);
  for (const [i, card] of next.entries()) {
    if (!ahead.has(card) || !isFresh(ahead.get(card).found)) {
      let found;
      try { found = await findPreview(deck[card], setup.clean); } catch { return; }
      if (mine !== request) return;
      ahead.set(card, { found });
    }
    const it = ahead.get(card);
    if (i === 0 && it.found && !it.tape) {
      it.tape = tapes.find((t) => t !== audio);
      it.tape.src = it.found.url;
      it.tape.load();
    }
  }
}

function skipSong() {
  if (++misses < 6) return dispatch({ type: 'swap' });
  misses = 0;
  clip = { status: 'offline' };
  render();
}

function togglePlay() {
  if (clip.status === 'offline') { cue(); return render(); }
  if (clip.status !== 'ready') return;
  if (!audio.paused) return audio.pause();
  if (!isFresh(clip) && !audio.currentTime) { cue(); return render(); } // link expired
  setSession('playback');
  audio.play().catch((e) => {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') return;
    clip = { status: 'offline' };
    render();
  });
}

// With voice answers the music stops by itself now and then, to listen.
const LISTEN_AFTER = 10;
let startedAt = 0;
for (const tape of tapes) {
  const on = (event, fn) => tape.addEventListener(event, () => { if (tape === audio) fn(); });
  for (const event of ['play', 'pause', 'ended']) on(event, paintPlayer);
  on('play', () => { startedAt = audio.ended ? 0 : audio.currentTime; hush(); });
  // Pausing, also from the steering wheel, or the end of the clip means "I have an answer".
  on('pause', () => { if (state.phase === 'place' && clip.status === 'ready') listen(); });
  on('timeupdate', () => {
    if (setup.voice && state.phase === 'place' && !audio.paused && audio.currentTime - startedAt >= LISTEN_AFTER) audio.pause();
    document.querySelector('.record')?.style.setProperty('--p', audio.duration ? audio.currentTime / audio.duration : 0);
  });
}

// Bluetooth car displays show the media title, so make sure it gives nothing away.
if ('mediaSession' in navigator && 'MediaMetadata' in window) {
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Mystery song', artist: 'Yearworm' });
}

// Back from a dead zone.
window.addEventListener('online', () => { if (clip.status === 'offline') { cue(); render(); } });

// Safari only lets a player start by itself once a tap has started it, so every
// tap that begins something also runs this.
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let unlocked = false;
function unlock() {
  unlockVoice();
  if (unlocked) return;
  unlocked = true;
  for (const tape of tapes) {
    if (tape.getAttribute('src')) { tape.load(); continue; }
    tape.src = SILENCE;
    tape.play().catch(() => {});
  }
}

// ---- car mode ----
// Reads out what happens, so the driver can play by ear while a passenger taps.

let said = Promise.resolve();

function say(...lines) {
  if (!setup.car) return;
  setSession('playback');
  said = speak(lines);
}

const teamOf = (player) => TEAMS[player.team];
const nameOf = (i) => teamOf(state.players[i]).name;
const yearsOf = (player) => player.timeline.map((c) => deck[c].year);

function announce() {
  if (state.phase === 'setup') return silence();
  if (state.phase === 'over') {
    return state.winners.length > 1 ? say(line.tie) : say(line.win(teamOf(state.players[state.winners[0]]).name));
  }
  const me = state.players[state.turn];
  if (state.phase === 'place') {
    if (setup.car) prepare([line.song(deck[state.card])]);
    if (state.fresh.length) return say(line.next);
    const how = setup.voice && !explained ? [line.howTo] : [];
    explained = true;
    return say(line.up(teamOf(me).name), ...timeline(yearsOf(me)), ...how);
  }
  if (setup.car) audio.pause();
  const n = state.fresh.length;
  say(state.correct ? line.right : line.no, line.song(deck[state.card]),
    ...(state.stolenBy !== null ? [line.stole(nameOf(state.stolenBy))] : []),
    ...(!state.correct && n ? [line.lose(n)] : []),
    ...(state.named ? [line.named] : []),
    ...(!state.correct ? [] : reached(state) ? [line.lockToWin] : [line.risk(n), line.choose]));
}

// ---- voice answers ----
// The microphone is only open while the music is quiet: otherwise it hears the
// song, and Bluetooth drops to phone-call sound. iPads are unreliable at this,
// so every step can also be tapped.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const canListen = !!Recognition;
let ear = null;     // the running recognizer
let deaf = 0;       // tries in a row without a usable answer
let rounds = 0;     // times it gave up and tried something else
let open = false;   // is it hearing us yet?
let unheard = 0;    // sessions in a row that noticed no sound
let tester = null;  // the microphone test on the start screen
let micNote = '';
let micError = '';
let explained = false;

// Tells iPads whether to use music or phone-call sound.
function setSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* not supported */ }
}

function hush() {
  const old = ear;
  ear = null;
  try { old?.abort(); } catch { /* already stopped */ }
  paintMic();
}

// Asks for the microphone while the settings are open, not in the middle of a
// game, and shows what it heard.
function tryMic() {
  const r = new Recognition();
  tester = r;
  micError = '';
  const note = (text) => { if (tester === r) { micNote = text; render(); } };
  r.lang = 'en-US';
  r.onstart = () => note('Say something to test the microphone.');
  r.onresult = (e) => note(`Heard “${e.results[0][0].transcript.trim()}”. Voice answers are ready.`);
  r.onerror = (e) => {
    if (!e.error.endsWith('not-allowed')) return;
    setup.voice = false;
    micError = micHelp;
    note('');
  };
  try { r.start(); } catch { /* the game will report it */ }
}
function endTest() {
  const old = tester;
  tester = null;
  micNote = '';
  try { old?.abort(); } catch { /* already stopped */ }
}
const micHelp = 'Couldn’t use the microphone. Allow it for this page, and open the game in Safari itself, not from the Home Screen.';
const deafHelp = 'Not hearing you? Close Safari completely and open the game again.';

// iOS 27 can stop hearing the page after a listening session is cut short
// (WebKit bug 321436). So let sessions end by themselves where possible, and
// use wakeMic(), the workaround reported there, before each one.
async function listen() {
  if (!setup.voice || ear) return;
  const r = new Recognition();
  ear = r;
  r.lang = 'en-US';
  r.maxAlternatives = 5;
  r.interimResults = true; // some recognizers never send the final one
  let guesses = [];
  let timer;
  let stirred = false; // did it notice any sound at all?
  const finish = () => {
    clearTimeout(timer);
    if (ear !== r) return;
    ear = null;
    paintMic();
    answer(guesses);
  };
  const cutAfter = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (ear !== r) return;
      if (!stirred && isApple && ++unheard >= 3) micError = deafHelp;
      finish();
      try { r.abort(); } catch { /* already stopped */ }
    }, ms);
  };
  r.onstart = () => { if (ear === r) { open = true; paintMic(); beep(); } };
  r.onspeechstart = () => { stirred = true; };
  r.onresult = (e) => {
    if (ear !== r) return;
    stirred = true;
    unheard = 0;
    micError = '';
    const results = [...e.results];
    const final = results.every((x) => x.isFinal !== false);
    guesses = results.length === 1 ? [...results[0]].map((g) => g.transcript) : [results.map((x) => x[0].transcript).join(' ')];
    cutAfter(final ? 700 : 2500);
  };
  r.onerror = (e) => {
    if (ear !== r) return;
    if (!e.error.endsWith('not-allowed')) return finish();
    clearTimeout(timer);
    ear = null;
    micError = micHelp;
    paintMic();
  };
  r.onend = finish;
  open = false;
  paintMic();
  setSession('auto');
  if (isApple) await wakeMic();
  if (ear !== r) return;
  cutAfter(state.phase === 'place' && !audio.ended ? 8000 : 12000);
  try { r.start(); } catch { finish(); }
}

function answer(guesses) {
  // Quiet in the middle of the song: they're still thinking, so play on.
  if (!guesses.length && state.phase === 'place' && state.slot === null && state.stealing === null && audio.currentTime && !audio.ended) return replay();
  const card = deck[state.card];
  const now = {
    phase: state.phase, ys: yearsOf(state.players[state.turn]), slot: state.slot, card, stealing: state.stealing !== null,
    rivals: state.players.flatMap((p, i) => canSteal(state, i) ? [p.team] : []),
  };
  let command = null;
  for (const text of guesses) if ((command = parse(text, now))) break;
  // Knowing the song earns a token. Nothing is said about it until the answer.
  const named = state.phase === 'place' && state.stealing === null && !state.named && guesses.some((text) => namesSong(text, card));
  if (named) dispatch({ type: 'name', named: true });
  if (named || command) deaf = rounds = 0;
  if (command) obey(command); else if (named) ask(line.whereTo); else retry();
}

// Plays on, or from the top once the clip is over.
function replay() {
  if (audio.paused) togglePlay();
}

async function lockIn() {
  const at = state;
  say(line.lockedFor);
  await said;
  if (state === at) dispatch({ type: 'next' });
}

async function ask(...lines) {
  const { card, phase } = state;
  say(...lines);
  await said;
  if (state.card === card && state.phase === phase && audio.paused) listen();
}

function retry() {
  if (++deaf >= 3) {
    deaf = 0;
    // Nobody seems to be there: stop, rather than talk to an empty car.
    if (state.phase === 'over') return;
    if (++rounds >= 4) { rounds = 0; return say(line.tapWhenReady); }
    if (state.phase === 'place') return replay();
    if (rounds === 2) return lockIn();
  }
  ask(state.phase === 'over' ? line.playAgain : state.phase === 'reveal' ? line.choose : state.stealing !== null ? line.where(nameOf(state.stealing)) : state.slot !== null ? line.yesNo : line.whereTo);
}

function obey(command) {
  if (command.steal !== undefined) {
    dispatch({ type: 'steal', by: state.players.findIndex((p) => p.team === command.steal) });
    return ask(line.where(TEAMS[command.steal].name));
  }
  if (command.slot !== undefined) {
    const thief = state.stealing;
    dispatch({ type: 'select', slot: command.slot });
    if (thief !== null) return ask(state.stealing === null ? line.check : line.where(nameOf(thief)));
    return ask(...place(yearsOf(state.players[state.turn]), command.slot));
  }
  switch (command) {
    case 'yes': return dispatch({ type: 'guess' });
    case 'no':
      if (state.stealing !== null) { dispatch({ type: 'steal', by: state.stealing }); return ask(line.yesNo); }
      return ask(line.whereThen);
    case 'skip': return state.players[state.turn].tokens ? dispatch({ type: 'skip' }) : ask(line.noTokens);
    case 'replay': return replay();
    case 'restart': return playAgain();
    case 'again': return dispatch({ type: 'again' });
    case 'bank': return dispatch({ type: 'next' });
  }
}

// After an answer is read out: ask what's next, or move on if there's no choice.
async function converse() {
  if (!setup.voice || (state.phase !== 'reveal' && state.phase !== 'over')) return;
  const at = state;
  await said;
  if (state !== at) return;
  if (state.phase === 'over') return ask(line.playAgain);
  if (state.correct && !reached(state)) listen();
  else dispatch({ type: 'next' });
}

function paintMic() {
  const b = document.querySelector('.mic');
  if (!b) return;
  b.classList.toggle('on', !!ear);
  b.textContent = !ear ? 'Answer by voice' : open ? 'Listening…' : 'One moment…';
  document.querySelector('.mic-error').textContent = micError;
}

const micButton = () => setup.voice && [
  h('button', { class: 'chip mic', 'data-key': 'mic', onclick: () => {
    if (ear) return hush();
    silence();
    if (audio.paused) listen(); else audio.pause(); // pausing starts listening
  } }),
  h('p', { class: 'mic-error', role: 'status' })];

// Stops the screen from locking during a game. The browser drops the lock
// whenever the page is hidden, so it is asked for again on return.
let lock = null;
async function keepAwake() {
  const playing = state.phase === 'place' || state.phase === 'reveal';
  try {
    if (playing && (!lock || lock.released) && document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen');
    else if (!playing) { await lock?.release(); lock = null; }
  } catch { /* not supported, or low battery */ }
}
document.addEventListener('visibilitychange', keepAwake);

// ---- view ----

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ''));
  return el;
}

const cards = (n) => `${n} ${n === 1 ? 'card' : 'cards'}`;
const tokens = (n) => `${n} ${n === 1 ? 'token' : 'tokens'}`;
const coin = () => h('i', { class: 'coin', 'aria-hidden': 'true' });
const names = (list) => new Intl.ListFormat('en').format(list);

function render() {
  const view = { setup: setupView, place: tableView, reveal: tableView, over: overView }[state.phase];
  const focus = document.activeElement?.dataset?.key;
  document.body.classList.toggle('car', setup.car && state.phase !== 'setup');
  const old = document.querySelector('.board');
  const from = old && state.turn === shownTurn ? old.scrollLeft : null; // null: another team's timeline
  paintTeam();
  app.replaceChildren(...view());
  slide(from);
  if (focus) app.querySelector(`[data-key="${focus}"]`)?.focus({ preventScroll: true });
  paintPlayer();
  paintMic();
}

// The whole screen takes the color of the team whose turn it is.
let shownTurn = null;
function paintTeam() {
  const who = state.phase === 'over' ? (state.winners.length === 1 ? state.winners[0] : null) : state.turn ?? null;
  const root = document.documentElement;
  if (who === null) delete root.dataset.team; else root.dataset.team = state.players[who].team;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--denim').trim();

  const turn = state.phase === 'place' ? state.turn : null;
  if (turn !== null && turn !== shownTurn && state.players.length > 1) {
    document.querySelector('.handover')?.remove();
    const flash = h('div', { class: 'handover', 'aria-hidden': 'true' }, h('b', {}, teamOf(state.players[turn]).icon), h('span', {}, teamOf(state.players[turn]).name));
    flash.addEventListener('animationend', (e) => { if (e.target === flash) flash.remove(); });
    document.body.append(flash);
  }
  if (turn !== null || state.phase === 'setup') shownTurn = turn;
}

function setupView() {
  const team = (t, i) => h('label', { 'data-team': i },
    h('input', {
      type: 'checkbox', checked: setup.teams.includes(i), 'data-key': `team-${i}`,
      onchange: (e) => { setup.teams = TEAMS.map((_, x) => x).filter((x) => x === i ? e.target.checked : setup.teams.includes(x)); render(); },
    }),
    h('span', {}, h('i', { 'aria-hidden': 'true' }, t.icon), t.name));
  deck = chosenSongs();
  const songs = deck.length;
  const unheard = deck.filter((c) => !heard[songKey(c)]).length;
  const enough = 5 + 5 * setup.teams.length;
  const missing = !setup.teams.length ? 'Pick a team' : !setup.lists.length ? 'Pick a playlist'
    : songs < enough ? `Only ${songs} songs: pick more` : null;
  const toggle = (list, x, on) => on ? [...list, x] : list.filter((y) => y !== x);
  const option = (key, title, about, after = render) => h('label', { class: 'switch' },
    h('input', { type: 'checkbox', role: 'switch', checked: setup[key], 'data-key': key, onchange: (e) => { setup[key] = e.target.checked; after(); } }),
    h('span', {}, h('b', {}, title), ...about));
  return [h('form', {
    class: 'setup', onsubmit: (e) => { e.preventDefault(); start(); },
  },
    // The o is a record.
    h('h1', { 'aria-label': 'Yearworm' }, h('span', { 'aria-hidden': 'true' }, 'Yearw', h('i', { class: 'disc' }), 'rm')),
    h('p', { class: 'lead' }, 'Hear a song and place it on your timeline. Keep going for more cards, or lock them in before a wrong guess loses them.'),
    h('div', { class: 'column' },
      h('fieldset', { class: 'choices teams' }, h('legend', {}, 'Who’s playing?'), TEAMS.map(team)),
      h('fieldset', { class: 'choices targets' }, h('legend', {}, 'Cards to win'),
        [5, 7, 10].map((n) => h('label', {},
          h('input', { type: 'radio', name: 'target', value: n, checked: n === setup.target, 'data-key': `target-${n}`, onchange: () => { setup.target = n; setup.targets = {}; render(); } }),
          h('span', {}, String(n)))),
        setup.teams.length > 1 && h('p', {}, 'Or give a team a head start'),
        setup.teams.length > 1 && h('div', { class: 'handicaps' }, setup.teams.map((t) => h('label', { 'data-team': t },
          h('i', { 'aria-hidden': 'true' }, TEAMS[t].icon),
          h('select', { 'aria-label': `Cards the ${TEAMS[t].name} need to win`, 'data-key': `cards-${t}`, onchange: (e) => { setup.targets[t] = Number(e.target.value); } },
            TARGETS.map((n) => h('option', { value: n, selected: n === targetOf(t) }, String(n)))))))),
      h('fieldset', { class: 'switches' }, h('legend', {}, 'Settings'),
        option('clean', 'Clean songs only', ['Leaves out songs that Deezer marks as explicit.']),
        option('car', 'Car mode', ['Reads everything aloud and starts each song.'], () => { if (!setup.car) { setup.voice = false; endTest(); } render(); }),
        canListen && option('voice', 'Voice answers', ['Experimental. The music stops every ten seconds to hear you. Your browser may send the sound to its maker.', micNote && h('em', { role: 'status' }, micNote)],
          () => { if (setup.voice) { setup.car = true; tryMic(); } else endTest(); render(); }))),
    h('div', { class: 'column' },
      h('fieldset', { class: 'genres' }, h('legend', {}, `Playlists${songs ? `: ${songs} songs${unheard < songs ? `, ${unheard} new to you` : ''}` : ''}`),
        [...new Set(lists.map((l) => l.genre))].map((g) => h('div', { class: 'choices genre', role: 'group', 'aria-label': g },
          h('b', {}, g),
          lists.filter((l) => l.genre === g).map((l) => h('label', {},
            h('input', {
              type: 'checkbox', 'data-key': `list-${l.id}`, checked: setup.lists.includes(l.id), 'aria-label': `${g}, ${l.name}`,
              onchange: (e) => { setup.lists = lists.map((x) => x.id).filter((id) => id === l.id ? e.target.checked : setup.lists.includes(id)); render(); },
            }),
            h('span', {}, l.name)))))),
      h('fieldset', { class: 'choices decades' }, h('legend', {}, setup.decades.length ? 'Only these years' : 'All years, or pick some'),
        DECADES.map((d) => h('label', {},
          h('input', { type: 'checkbox', 'data-key': `decade-${d}`, checked: setup.decades.includes(d), 'aria-label': `${d}s`, onchange: (e) => { setup.decades = toggle(setup.decades, d, e.target.checked); render(); } }),
          h('span', {}, `${String(d % 100).padStart(2, '0')}s`))))),
    micError && h('p', { class: 'mic-error', role: 'alert' }, micError),
    h('button', { class: 'primary', disabled: !!missing }, missing ?? 'Start game'))];
}

const chosenSongs = () => pickSongs(lists, { ids: setup.lists, decades: setup.decades, clean: setup.clean });
const targetOf = (team) => setup.targets[team] ?? setup.target;

function playAgain() {
  dispatch({ type: 'reset' });
  start();
}

function start() {
  endTest();
  unlock();
  deck = chosenSongs();
  misses = 0;
  gameStart = Date.now();
  dispatch({
    type: 'start', years: deck.map((c) => c.year), order: deal(deck, heard),
    players: setup.teams.map((team) => ({ team, target: targetOf(team) })),
  });
}

function strip(i) {
  const c = deck[i];
  return h('div', { class: 'strip', style: `--ink: var(--d${Math.min(7, Math.max(0, Math.floor((c.year - 1950) / 10)))})` },
    h('span', { class: 'song' }, c.title), h('span', { class: 'year' }, String(c.year)), h('span', { class: 'artist' }, c.artist));
}

function slotName(t, i) {
  const y = (k) => deck[t[k]].year;
  if (i === 0) return `Before ${y(0)}`;
  if (i === t.length) return `After ${y(i - 1)}`;
  return `Between ${y(i - 1)} and ${y(i)}`;
}

// The timeline is a carousel. Redrawing would reset it, so put it back where it
// was, then glide to the chosen spot or the revealed card.
function slide(from) {
  const line = document.querySelector('.board');
  if (!line) return;
  line.scrollLeft = from ?? (line.scrollWidth - line.clientWidth) / 2;
  const target = line.querySelector('.slot.on, .right, .wrong');
  if (target) {
    const a = line.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    line.scrollTo({ left: line.scrollLeft + b.left + b.width / 2 - a.left - a.width / 2, behavior: calm ? 'auto' : 'smooth' });
  }
  const fade = () => {
    line.classList.toggle('more-left', line.scrollLeft > 4);
    line.classList.toggle('more-right', line.scrollLeft < line.scrollWidth - line.clientWidth - 4);
  };
  line.addEventListener('scroll', fade, { passive: true });
  fade();
}

// One timeline. Tabs show which cards are locked in and which can still be lost.
function board(me, revealed) {
  const wrong = revealed && !state.correct;
  const row = wrong ? me.timeline.toSpliced(state.slot, 0, state.card) : me.timeline;
  const cells = [];
  row.forEach((c, i) => {
    if (!revealed) cells.push(spot(me.timeline, i));
    const now = revealed && c === state.card;
    const [look, tab] = now && wrong ? ['wrong', state.stolenBy !== null ? 'Stolen' : 'Wrong spot']
      : !state.fresh.includes(c) ? ['locked', 'Locked']
        : wrong ? ['lost', 'Lost'] : [now ? 'fresh right' : 'fresh', 'At risk'];
    cells.push(h('li', { class: `held ${look}` }, h('span', { class: 'tab' }, tab), strip(c)));
  });
  if (!revealed) cells.push(spot(me.timeline, row.length));
  return h('ol', { class: 'line board', 'aria-label': `${teamOf(me).name}’s timeline` }, cells);
}

function spot(timeline, i) {
  const on = state.slot === i;
  const thief = state.steals.find((t) => t.slot === i);
  return h('li', { class: 'gap' }, h('button', {
    class: on ? 'slot on' : thief ? 'slot thief' : 'slot', 'data-key': `slot${i}`, 'aria-pressed': String(on),
    'data-team': thief ? state.players[thief.by].team : null,
    'aria-label': slotName(timeline, i) + (thief ? `, the ${nameOf(thief.by)}’ steal` : ''),
    onclick: () => dispatch({ type: 'select', slot: i }),
  }, on ? ['?', h('small', {}, 'This song')] : thief ? [teamOf(state.players[thief.by]).icon, h('small', {}, 'Steal')] : '+'));
}

// The other teams can bet a token that this guess is wrong.
function stealRow() {
  const rivals = state.players.flatMap((p, i) => i !== state.turn && (canSteal(state, i) || state.stealing === i || state.steals.some((t) => t.by === i)) ? [i] : []);
  if (!rivals.length) return null;
  return h('div', { class: rivals.length > 5 ? 'steals crowd' : 'steals', role: 'group', 'aria-label': 'Steal' },
    h('b', {}, 'Steal?'),
    rivals.map((i) => {
      const p = state.players[i];
      return h('button', {
        'data-team': p.team, 'data-key': `steal${i}`, 'aria-pressed': String(state.stealing === i || state.steals.some((t) => t.by === i)),
        'aria-label': `${nameOf(i)}, ${tokens(p.tokens)}`, onclick: () => dispatch({ type: 'steal', by: i }),
      }, teamOf(p).icon, rivals.length < 4 && ` ${nameOf(i)}`);
    }));
}

// Links for the answer. "Wrong year?" opens the playlist on GitHub to correct it.
function moreAbout(c) {
  const on = lists.filter((l) => l.cards.some((x) => songKey(x) === songKey(c)));
  const deezer = clip.link && !setup.car && h('a', { class: 'deezer', href: clip.link, target: '_blank', rel: 'noopener' }, 'Listen on Deezer');
  if (!on.length) return h('p', { class: 'fix' }, deezer);
  const link = (l, text) => h('a', { href: `${REPO}/edit/main/playlists/${l.id}.txt`, target: '_blank', rel: 'noopener' }, text);
  return h('p', { class: 'fix' }, deezer, on.length === 1 ? link(on[0], 'Wrong year?')
    : [deezer && ' ', 'Wrong year? Fix it in ', on.flatMap((l, i) => [i ? ' and ' : '', link(l, `${l.genre} ${l.name}`)])]);
}

// One slim row for any number of teams. The bars show how far each one is from
// winning; the gold part can still be lost.
function scoreboard(risk) {
  const uneven = new Set(state.players.map((p) => p.target)).size > 1;
  const size = state.players.length > 5 ? 'crowd' : state.players.length > 2 ? 'several' : 'few';
  const tab = (p, i) => {
    const mine = i === state.turn;
    const n = p.timeline.length - (mine ? risk : 0);
    const part = (count) => `width: ${100 * count / p.target}%`;
    return h('li', { 'data-team': p.team, 'aria-current': mine ? 'true' : null },
      h('i', { class: 'icon', 'aria-hidden': 'true' }, teamOf(p).icon),
      h('span', { class: 'name' }, teamOf(p).name),
      h('b', { 'aria-label': `${n} of ${p.target} cards` }, String(n), uneven && size !== 'crowd' && h('small', {}, `/${p.target}`), mine && risk > 0 && h('em', {}, `+${risk}`)),
      h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: part(n) }), mine && h('span', { class: 'risky', style: part(risk) })));
  };
  return h('header', { class: 'score' },
    h('ol', { class: size, 'aria-label': 'Cards per team' }, state.players.map(tab)),
    h('button', { class: 'close', 'aria-label': 'End game', title: 'End game', onclick: () => { if (confirm('End this game and start over?')) dispatch({ type: 'reset' }); } }));
}

function tableView() {
  const me = state.players[state.turn];
  const revealed = state.phase === 'reveal';
  const risk = state.fresh.length;
  const again = revealed && state.correct && !reached(state);
  const nextName = state.players.length > 1 ? `Next: ${teamOf(state.players[(state.turn + 1) % state.players.length]).name}` : 'Next song';
  const c = deck[state.card];
  return [
    scoreboard(risk),
    h('section', { class: revealed ? 'stage revealed' : 'stage' },
      h('button', { class: 'record', 'data-key': 'play', onclick: togglePlay }, h('span', { class: 'label' })),
      h('div', { class: 'call', 'aria-live': 'polite' }, revealed
        ? [h('h2', { class: 'verdict' }, state.correct ? `Right on, ${teamOf(me).name}!` : `Not this time, ${teamOf(me).name}.`),
          h('div', { class: 'answer' }, h('strong', {}, String(c.year)), h('p', {}, h('b', {}, c.title), ' ', h('span', {}, c.artist))),
          h('p', {}, state.stolenBy !== null && `The ${nameOf(state.stolenBy)} steal the card! `,
            !state.correct ? (risk ? `You lose your ${risk === 1 ? '' : `${risk} `}unlocked ${risk === 1 ? 'card' : 'cards'}.` : state.stolenBy === null && 'The card is out of the game.')
              : again ? `${cards(risk)} at risk. Another, or lock in?` : 'That’s enough to win.'),
          h('div', { class: 'actions' },
            again && h('button', { class: 'primary', 'data-key': 'go', onclick: () => dispatch({ type: 'again' }) }, 'Another song'),
            h('button', { class: again ? 'primary alt' : 'primary', 'data-key': again ? 'bank' : 'go', onclick: () => dispatch({ type: 'next' }) },
              again ? `Lock in ${cards(risk)}` : state.correct ? 'Lock in and win' : nextName),
            micButton()),
          h('div', { class: 'extras' },
            (state.named || me.tokens < MAX_TOKENS) && h('button', { class: 'chip name', 'data-key': 'name', 'aria-pressed': String(state.named), onclick: () => dispatch({ type: 'name' }) },
              coin(), state.named ? 'Named it: +1 token' : 'We named the song: +1 token'),
            moreAbout(c))]
        : [h('h2', { class: 'who' }, h('span', {}, teamOf(me).name), h('small', {}, 'Your turn', h('span', { class: 'purse', role: 'img', 'aria-label': tokens(me.tokens) }, Array.from({ length: me.tokens }, coin)))),
          h('p', { class: 'hint' }),
          h('div', { class: 'actions' },
            h('button', { class: 'primary', 'data-key': 'go', disabled: state.slot === null || state.stealing !== null, onclick: () => dispatch({ type: 'guess' }) }, 'Check it'),
            micButton(),
            clip.status === 'offline'
              ? h('button', { class: 'quiet', onclick: () => dispatch({ type: 'swap' }) }, 'Try another song')
              : me.tokens > 0 && h('button', { class: 'chip', onclick: () => dispatch({ type: 'skip' }) }, coin(), 'Skip: 1 token')),
          stealRow()])),
    board(me, revealed),
  ];
}

// Updates only the player, so that playing a clip never redraws the table.
function paintPlayer() {
  const rec = document.querySelector('.record');
  if (!rec) return;
  const playing = !audio.paused && !audio.ended;
  const label = { loading: 'Cueing', ready: playing ? 'Pause' : 'Play', offline: 'Retry', idle: 'Load' }[clip.status];
  rec.classList.toggle('spinning', playing);
  rec.disabled = clip.status === 'loading';
  rec.querySelector('.label').textContent = label;
  const hint = document.querySelector('.hint');
  if (!hint) return;
  hint.textContent = clip.status === 'offline'
    ? 'Can’t get music from Deezer right now. Check the connection, then tap Retry.'
    : state.stealing !== null
      ? `${nameOf(state.stealing)}, tap where it really belongs.`
    : state.slot === null
      ? 'Play it, then tap a + where it belongs.'
      : `${slotName(state.players[state.turn].timeline, state.slot)}? Check it, or move it.`;
}

function overView() {
  const ranked = [...state.players].sort((a, b) => (a.target - a.timeline.length) - (b.target - b.timeline.length));
  const w = state.winners.map((i) => teamOf(state.players[i]).name);
  return [h('section', { class: 'over' },
    h('div', { class: 'champion', 'aria-hidden': 'true' }, state.winners.map((i) => teamOf(state.players[i]).icon)),
    h('h1', {}, w.length > 1 ? `${names(w)} tie!` : `${w[0]} win!`),
    h('ol', { class: ranked.length > 4 ? 'scores two' : 'scores' }, ranked.map((p) => h('li', {}, h('span', {}, `${teamOf(p).icon} ${teamOf(p).name}`), h('b', {}, `${p.timeline.length}/${p.target}`)))),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: playAgain }, 'Play again'),
      h('button', { class: 'quiet', onclick: () => dispatch({ type: 'reset' }) }, 'Change teams'))),
  h('ol', { class: 'line board', 'aria-label': 'Winning timeline' }, state.players[state.winners[0]].timeline.map((c) => h('li', {}, strip(c))))];
}

// After a reload there has been no tap yet, and iPads mute the page after a call.
document.addEventListener('click', () => { if (state.phase !== 'setup') unlock(); }, true);

// ---- go ----

try {
  const res = await fetch('decks.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(res.statusText);
  lists = await res.json();
  loadVoice();
  setup.lists = [(lists.find((l) => l.id === 'country-hits') ?? lists[0]).id];
  restore();
  if (state.phase === 'place') cue();
  keepAwake();
  render();
  navigator.serviceWorker?.register('sw.js').catch(() => {});
} catch (e) {
  console.error(e);
  app.replaceChildren(h('p', { class: 'lead' }, 'The playlists didn’t load. Check the connection and reload the page.'));
}
