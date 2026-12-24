import { initial, reached, reduce } from './game.js';
import { findPreview, FRESH_MS } from './deezer.js';
import { parse } from './voice.js';
import { TEAMS } from './teams.js';
import { place, say as line, timeline } from './lines.js';
import { loadVoice, prepare, silence, speak, unlock as unlockVoice } from './speech.js';

const SAVE = 'yearworm-v3';
const app = document.getElementById('app');
const audio = document.getElementById('audio');

let lists = [];               // every playlist: {id, name, cards}
let deck = [];                // the cards of the chosen playlists
let state = initial;
let clip = { status: 'idle' }; // idle | loading | ready | offline
let misses = 0;                // songs in a row that Deezer couldn't play
let request = 0;
let setup = { teams: [0, 1], target: 10, lists: [], car: false, voice: false };

// ---- state ----

function dispatch(action) {
  const before = state;
  state = reduce(state, action);
  if (state === before) return;
  hush();
  save();
  if (state.phase === 'place' && (state.card !== before.card || before.phase !== 'place')) cue();
  if (state.phase === 'setup' || state.phase === 'over') stop();
  if (state.phase !== before.phase) { announce(); converse(); }
  keepAwake();
  render();
}

function save() {
  try {
    if (state.phase === 'setup') localStorage.removeItem(SAVE);
    else localStorage.setItem(SAVE, JSON.stringify({ state, lists: setup.lists, car: setup.car, voice: setup.voice, sig: signature() }));
  } catch { /* private mode: the game just won't survive a reload */ }
}

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE));
    if (!saved) return;
    combine(saved.lists);
    // Card numbers only make sense for the deck they were dealt from.
    if (saved.sig !== signature()) return;
    state = saved.state;
    setup.lists = saved.lists;
    setup.car = !!saved.car;
    setup.voice = !!saved.voice && canListen;
  } catch { /* start fresh */ }
}

// Mixes the chosen playlists into one deck. A song on two of them counts once.
function combine(ids) {
  const cards = lists.filter((l) => ids.includes(l.id)).flatMap((l) => l.cards);
  deck = [...new Map(cards.map((c) => [`${c.artist}|${c.title}`, c])).values()];
}

const signature = () => deck.map((c) => `${c.artist}|${c.title}|${c.year}`).join('\n');

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---- audio ----
// The clip is looked up as soon as a card is drawn, so that play() can run
// directly inside the tap. iOS refuses audio that starts after a network wait.

function stop() {
  request++;
  audio.pause();
  audio.removeAttribute('src');
  clip = { status: 'idle' };
}

async function cue() {
  stop();
  const mine = request;
  clip = { status: 'loading' };
  let found;
  try {
    found = await findPreview(deck[state.card]);
  } catch {
    if (mine !== request) return;
    clip = { status: 'offline' };
    return render();
  }
  if (mine !== request) return;
  if (!found) return skipSong();
  misses = 0;
  clip = { status: 'ready', ...found };
  audio.src = found.url;
  render();
  if (!setup.car) return;
  await said; // let the turn be read out before the song starts
  setSession('playback');
  // If the browser refuses (after a reload, say), the Play button still works.
  if (mine === request && state.phase === 'place' && audio.paused) audio.play().catch(() => {});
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
  if (Date.now() - clip.at > FRESH_MS) { cue(); return render(); } // link expired
  setSession('playback');
  audio.play().catch((e) => {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') return;
    clip = { status: 'offline' };
    render();
  });
}

for (const ev of ['play', 'pause', 'ended']) audio.addEventListener(ev, paintPlayer);
audio.addEventListener('play', () => hush());
// Pausing, also from the steering wheel, or the end of the clip means "I have an answer".
audio.addEventListener('pause', () => {
  if (state.phase === 'place' && clip.status === 'ready') listen();
});
// With voice answers the music stops by itself now and then, to listen.
const LISTEN_AFTER = 15;
let startedAt = 0;
audio.addEventListener('play', () => { startedAt = audio.ended ? 0 : audio.currentTime; });
audio.addEventListener('timeupdate', () => {
  if (setup.voice && state.phase === 'place' && !audio.paused && audio.currentTime - startedAt >= LISTEN_AFTER) audio.pause();
  document.querySelector('.record')?.style.setProperty('--p', audio.duration ? audio.currentTime / audio.duration : 0);
});

// Bluetooth car displays show the media title, so make sure it gives nothing away.
if ('mediaSession' in navigator && 'MediaMetadata' in window) {
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Mystery song', artist: 'Yearworm' });
}

// Back from a dead zone.
window.addEventListener('online', () => { if (clip.status === 'offline') { cue(); render(); } });

// Safari only lets a player start by itself once a tap has started it, so every
// tap that begins something also runs this.
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
function unlock() {
  unlockVoice();
  if (audio.dataset.unlocked) return;
  audio.dataset.unlocked = 'yes';
  if (audio.getAttribute('src')) return audio.load();
  audio.src = SILENCE;
  audio.play().catch(() => {});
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
  say(state.correct ? line.right : line.no, line.song(deck[state.card]), ...(
    !state.correct ? (n ? [line.lose(n)] : [])
      : reached(state) ? [line.lockToWin] : [line.risk(n), line.choose]));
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

// Asks for the microphone while the settings are open, not in the middle of a game.
function tryMic() {
  micError = '';
  const r = new Recognition();
  r.onstart = () => r.abort();
  r.onerror = (e) => {
    if (!e.error.endsWith('not-allowed')) return;
    setup.voice = false;
    micError = micHelp;
    render();
  };
  try { r.start(); } catch { /* the game will report it */ }
}
const micHelp = 'Couldn’t use the microphone. Allow it for this page, and open the game in Safari itself, not from the Home Screen.';

function listen() {
  if (!setup.voice || ear) return;
  const r = new Recognition();
  ear = r;
  r.lang = 'en-US';
  r.maxAlternatives = 5;
  let command = null;
  let ended = false;
  const finish = () => {
    clearTimeout(timer);
    if (ended || ear !== r) return;
    ended = true;
    hush();
    if (command) { deaf = rounds = 0; obey(command); } else retry();
  };
  const timer = setTimeout(finish, 12000); // some recognizers never report back
  r.onresult = (e) => {
    const now = { phase: state.phase, ys: yearsOf(state.players[state.turn]), slot: state.slot };
    for (const guess of e.results[0]) if ((command = parse(guess.transcript, now))) break;
    finish();
  };
  r.onerror = (e) => {
    if (ear !== r) return;
    if (e.error.endsWith('not-allowed')) { micError = micHelp; ended = true; hush(); } else finish();
  };
  r.onend = finish;
  setSession('play-and-record');
  micError = '';
  try { r.start(); } catch { finish(); }
  paintMic();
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
  ask(state.phase === 'over' ? line.playAgain : state.phase === 'reveal' ? line.choose : state.slot !== null ? line.yesNo : line.whereTo);
}

function obey(command) {
  if (command.slot !== undefined) {
    dispatch({ type: 'select', slot: command.slot });
    return ask(...place(yearsOf(state.players[state.turn]), command.slot));
  }
  switch (command) {
    case 'yes': return dispatch({ type: 'guess' });
    case 'no': return ask(line.whereThen);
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
  b.textContent = ear ? 'Listening…' : 'Answer by voice';
  document.querySelector('.mic-error').textContent = micError;
}

const micButton = () => setup.voice && [
  h('button', { class: 'quiet mic', 'data-key': 'mic', onclick: () => {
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
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}

const cards = (n) => `${n} ${n === 1 ? 'card' : 'cards'}`;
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
  combine(setup.lists);
  const songs = deck.length;
  const missing = !setup.teams.length ? 'Pick a team' : !setup.lists.length ? 'Pick a playlist' : null;
  return [h('form', {
    class: 'setup', onsubmit: (e) => { e.preventDefault(); start(); },
  },
    h('h1', {}, 'Yearworm'),
    h('p', { class: 'lead' }, 'Hear a song and place it on your timeline. Keep going for more cards, or lock them in before a wrong guess loses them.'),
    h('fieldset', { class: 'choices teams' }, h('legend', {}, 'Who’s playing?'), TEAMS.map(team)),
    h('fieldset', { class: 'choices targets' }, h('legend', {}, 'Cards to win'),
      [5, 7, 10].map((n) => h('label', {},
        h('input', { type: 'radio', name: 'target', value: n, checked: n === setup.target, onchange: () => { setup.target = n; } }),
        h('span', {}, String(n))))),
    h('div', { class: 'switches' },
    h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: setup.car, 'data-key': 'car', onchange: (e) => { setup.car = e.target.checked; if (!setup.car) setup.voice = false; render(); } }),
      h('span', {}, h('b', {}, 'Car mode'), ' Reads everything aloud and starts each song. A passenger does the tapping.')),
    canListen && h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: setup.voice, 'data-key': 'voice', onchange: (e) => {
        setup.voice = e.target.checked;
        if (setup.voice) { setup.car = true; tryMic(); }
        render();
      } }),
      h('span', {}, h('b', {}, 'Voice answers (experimental)'), ' No tapping at all: say a year when the music stops, then yes, another or lock in. Your browser may send the sound to its maker to recognize it.'))),
    h('fieldset', { class: 'genres' }, h('legend', {}, `Playlists${songs ? `: ${songs} songs` : ''}`),
      [...new Set(lists.map((l) => l.genre))].map((g) => h('div', { class: 'choices genre', role: 'group', 'aria-label': g },
        h('b', {}, g),
        lists.filter((l) => l.genre === g).map((l) => h('label', {},
          h('input', {
            type: 'checkbox', 'data-key': `list-${l.id}`, checked: setup.lists.includes(l.id), 'aria-label': `${g}, ${l.name}`,
            onchange: (e) => { setup.lists = lists.map((x) => x.id).filter((id) => id === l.id ? e.target.checked : setup.lists.includes(id)); render(); },
          }),
          h('span', {}, l.name)))))),
    micError && h('p', { class: 'mic-error', role: 'alert' }, micError),
    h('button', { class: 'primary', disabled: !!missing }, missing ?? 'Start game'))];
}

function playAgain() {
  setup = { ...setup, teams: state.players.map((p) => p.team), target: state.target };
  dispatch({ type: 'reset' });
  start();
}

function start() {
  unlock();
  combine(setup.lists);
  misses = 0;
  dispatch({
    type: 'start', target: setup.target, years: deck.map((c) => c.year), order: shuffle(deck.map((_, i) => i)),
    players: setup.teams,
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
    const [look, tab] = now && wrong ? ['wrong', 'Wrong spot']
      : !state.fresh.includes(c) ? ['locked', 'Locked']
        : wrong ? ['lost', 'Lost'] : [now ? 'fresh right' : 'fresh', 'At risk'];
    cells.push(h('li', { class: `held ${look}` }, h('span', { class: 'tab' }, tab), strip(c)));
  });
  if (!revealed) cells.push(spot(me.timeline, row.length));
  return h('ol', { class: 'line board', 'aria-label': `${teamOf(me).name}’s timeline` }, cells);
}

function spot(timeline, i) {
  const on = state.slot === i;
  return h('li', { class: 'gap' }, h('button', {
    class: on ? 'slot on' : 'slot', 'data-key': `slot${i}`, 'aria-pressed': String(on), 'aria-label': slotName(timeline, i),
    onclick: () => dispatch({ type: 'select', slot: i }),
  }, on ? ['?', h('small', {}, 'This song')] : '+'));
}

// One slim row for any number of teams. The bars show how far each one is from
// winning; the gold part can still be lost.
function scoreboard(risk) {
  const tab = (p, i) => {
    const mine = i === state.turn;
    const n = p.timeline.length - (mine ? risk : 0);
    const part = (count) => `width: ${100 * count / state.target}%`;
    return h('li', { 'data-team': p.team, 'aria-current': mine ? 'true' : null },
      h('i', { class: 'icon', 'aria-hidden': 'true' }, teamOf(p).icon),
      h('span', { class: 'name' }, teamOf(p).name),
      h('b', {}, String(n), mine && risk > 0 && h('em', {}, `+${risk}`)),
      h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { style: part(n) }), mine && h('span', { class: 'risky', style: part(risk) })));
  };
  const size = state.players.length > 5 ? 'crowd' : state.players.length > 3 ? 'several' : 'few';
  return h('header', { class: 'score' },
    h('ol', { class: size, 'aria-label': `Cards per team. ${state.target} to win.` }, state.players.map(tab)),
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
    h('section', { class: 'stage' },
      h('button', { class: 'record', 'data-key': 'play', onclick: togglePlay }, h('span', { class: 'label' })),
      h('div', { class: 'call', 'aria-live': 'polite' }, revealed
        ? [h('h2', {}, state.correct ? `Right on, ${teamOf(me).name}!` : `Not this time, ${teamOf(me).name}.`),
          h('p', {}, `${c.title} by ${c.artist} came out in ${c.year}.`,
            !state.correct ? (risk ? ` You lose the ${cards(risk)} you hadn’t locked in.` : ' The card is out of the game.')
              : again ? ` ${cards(risk)} at risk. Go for another, or lock in?` : ' That’s enough to win.'),
          h('div', { class: 'actions' },
            again && h('button', { class: 'primary', 'data-key': 'go', onclick: () => dispatch({ type: 'again' }) }, 'Another song'),
            h('button', { class: again ? 'primary alt' : 'primary', 'data-key': again ? 'bank' : 'go', onclick: () => dispatch({ type: 'next' }) },
              again ? `Lock in ${cards(risk)}` : state.correct ? 'Lock in and win' : nextName),
            micButton(),
            clip.link && !setup.car && h('a', { href: clip.link, target: '_blank', rel: 'noopener' }, 'Listen on Deezer'))]
        : [h('h2', { class: 'who' }, h('span', {}, teamOf(me).name), h('small', {}, 'Your turn')),
          h('p', { class: 'hint' }),
          h('div', { class: 'actions' },
            h('button', { class: 'primary', 'data-key': 'go', disabled: state.slot === null, onclick: () => dispatch({ type: 'guess' }) }, 'Check it'),
            micButton(),
            // No dodging a hard song while cards are at risk.
            (!risk || clip.status === 'offline') && h('button', { class: 'quiet', onclick: () => dispatch({ type: 'swap' }) }, 'Swap song'))])),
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
    : state.slot === null
      ? 'Play the song, then tap a + where it belongs.'
      : `${slotName(state.players[state.turn].timeline, state.slot)}? Check it, or tap another spot.`;
}

function overView() {
  const ranked = [...state.players].sort((a, b) => b.timeline.length - a.timeline.length);
  const w = state.winners.map((i) => teamOf(state.players[i]).name);
  return [h('section', { class: 'over' },
    h('h1', {}, w.length > 1 ? `${names(w)} tie!` : `${w[0]} win!`),
    h('ol', { class: 'scores' }, ranked.map((p) => h('li', {}, h('span', {}, `${teamOf(p).icon} ${teamOf(p).name}`), h('b', {}, String(p.timeline.length))))),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: playAgain }, 'Play again'),
      h('button', { class: 'quiet', onclick: () => { setup = { ...setup, teams: state.players.map((p) => p.team), target: state.target }; dispatch({ type: 'reset' }); } }, 'Change teams'))),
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
