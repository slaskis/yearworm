import { initial, reached, reduce } from './game.js';
import { findPreview, FRESH_MS } from './deezer.js';
import { parse } from './voice.js';

const SAVE = 'yearworm-v2';
const app = document.getElementById('app');
const audio = document.getElementById('audio');

let lists = [];               // every playlist: {id, name, cards}
let deck = [];                // the cards of the chosen playlists
let state = initial;
let clip = { status: 'idle' }; // idle | loading | ready | offline
let misses = 0;                // songs in a row that Deezer couldn't play
let request = 0;
let setup = { names: ['', ''], target: 10, lists: [], car: false, voice: false };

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
audio.addEventListener('timeupdate', () => {
  document.querySelector('.record')?.style.setProperty('--p', audio.duration ? audio.currentTime / audio.duration : 0);
});

// Bluetooth car displays show the media title, so make sure it gives nothing away.
if ('mediaSession' in navigator && 'MediaMetadata' in window) {
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Mystery song', artist: 'Yearworm' });
}

// Back from a dead zone.
window.addEventListener('online', () => { if (clip.status === 'offline') { cue(); render(); } });

// ---- car mode ----
// Reads out what happens, so the driver can play by ear while a passenger taps.

let said = Promise.resolve();

function say(text) {
  if (!setup.car || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  said = new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.onend = u.onerror = done;
    setTimeout(done, 2000 + text.length * 90); // some browsers never send "end"
    speechSynthesis.speak(u);
  });
}

function announce() {
  if (state.phase === 'setup') { if ('speechSynthesis' in window) speechSynthesis.cancel(); return; }
  if (state.phase === 'over') {
    const w = state.winners.map((i) => state.players[i].name);
    return say(w.length > 1 ? `${names(w)} tie!` : `${w[0]} wins!`);
  }
  const me = state.players[state.turn];
  if (state.phase === 'place') {
    if (state.fresh.length) return say('Next song.');
    const ys = [...new Set(me.timeline.map((c) => String(deck[c].year)))];
    const how = setup.voice && !explained ? ' After the song, say a year.' : '';
    explained = true;
    return say(`${me.name}'s turn. You have ${names(ys)}.${how}`);
  }
  if (setup.car) audio.pause();
  const c = deck[state.card];
  const n = state.fresh.length;
  const then = !state.correct ? (n ? `You lose ${cards(n)}.` : '')
    : reached(state) ? 'Lock in to win!' : `${cards(n)} at risk. Another song, or lock in?`;
  say(`${state.correct ? 'Right!' : 'No.'} ${c.title}, by ${c.artist}, ${c.year}. ${then}`);
}

// ---- voice answers ----
// The microphone is only open while the music is quiet: otherwise it hears the
// song, and Bluetooth drops to phone-call sound. iPads are unreliable at this,
// so every step can also be tapped.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const canListen = !!Recognition;
let ear = null;     // the running recognizer
let deaf = 0;       // tries in a row without a usable answer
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
    if (command) { deaf = 0; obey(command); } else retry();
  };
  const timer = setTimeout(finish, 12000); // some recognizers never report back
  r.onresult = (e) => {
    const me = state.players[state.turn];
    const now = { phase: state.phase, ys: me.timeline.map((c) => deck[c].year), slot: state.slot };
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

async function ask(text) {
  const { card, phase } = state;
  say(text);
  await said;
  if (state.card === card && state.phase === phase && audio.paused) listen();
}

function retry() {
  if (++deaf >= 3) { deaf = 0; return say('Tap the screen when you’re ready.'); }
  ask(state.phase === 'reveal' ? 'Another song, or lock in?' : state.slot !== null ? 'Yes or no?' : 'Say a year, or before or after a year.');
}

function obey(command) {
  if (command.slot !== undefined) {
    dispatch({ type: 'select', slot: command.slot });
    return ask(`${slotName(state.players[state.turn].timeline, command.slot)}?`);
  }
  switch (command) {
    case 'yes': return dispatch({ type: 'guess' });
    case 'no': return ask('Okay, where then?');
    case 'replay': return togglePlay();
    case 'again': return dispatch({ type: 'again' });
    case 'bank': return dispatch({ type: 'next' });
  }
}

// After an answer is read out: ask what's next, or move on if there's no choice.
async function converse() {
  if (!setup.voice || state.phase !== 'reveal') return;
  const at = state;
  await said;
  if (state !== at) return;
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
    if ('speechSynthesis' in window) speechSynthesis.cancel();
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
  const at = state.phase === 'over' ? (state.winners.length === 1 ? state.winners[0] : null) : state.turn ?? null;
  const root = document.documentElement;
  if (at === null) delete root.dataset.team; else root.dataset.team = at % 8;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(root).getPropertyValue('--denim').trim();

  const turn = state.phase === 'place' ? state.turn : null;
  if (turn !== null && turn !== shownTurn && state.players.length > 1) {
    document.querySelector('.handover')?.remove();
    const flash = h('div', { class: 'handover', 'aria-hidden': 'true' }, h('span', {}, state.players[turn].name));
    flash.addEventListener('animationend', (e) => { if (e.target === flash) flash.remove(); });
    document.body.append(flash);
  }
  if (turn !== null || state.phase === 'setup') shownTurn = turn;
}

function setupView() {
  const row = (name, i) => h('div', { class: 'name-row' },
    h('input', {
      value: name, placeholder: `Team ${i + 1}`, maxlength: 16, 'aria-label': `Name of team ${i + 1}`,
      autocomplete: 'off', oninput: (e) => { setup.names[i] = e.target.value; },
    }),
    setup.names.length > 1 && h('button', {
      class: 'quiet', type: 'button', 'aria-label': `Remove team ${i + 1}`,
      onclick: () => { setup.names.splice(i, 1); render(); },
    }, 'Remove'));
  return [h('form', {
    class: 'setup', onsubmit: (e) => { e.preventDefault(); start(); },
  },
    h('h1', {}, 'Yearworm'),
    h('p', { class: 'lead' }, 'Hear a song. Decide where it belongs on your timeline. Keep going for more cards, or lock them in before a wrong guess loses them.'),
    h('fieldset', {}, h('legend', {}, 'Who’s playing?'), setup.names.map(row),
      setup.names.length < 8 && h('button', {
        class: 'quiet', type: 'button',
        onclick: () => { setup.names.push(''); render(); app.querySelectorAll('.name-row input')[setup.names.length - 1].focus(); },
      }, 'Add team')),
    h('fieldset', { class: 'choices lists' }, h('legend', {}, 'Playlists'),
      lists.map((l) => h('label', {},
        h('input', {
          type: 'checkbox', 'data-key': `list-${l.id}`, checked: setup.lists.includes(l.id),
          onchange: (e) => { setup.lists = lists.map((x) => x.id).filter((id) => id === l.id ? e.target.checked : setup.lists.includes(id)); render(); },
        }),
        h('span', {}, l.name, h('small', {}, `${l.cards.length} songs`))))),
    h('fieldset', { class: 'choices targets' }, h('legend', {}, 'Cards to win'),
      [5, 7, 10].map((n) => h('label', {},
        h('input', { type: 'radio', name: 'target', value: n, checked: n === setup.target, onchange: () => { setup.target = n; } }),
        h('span', {}, String(n))))),
    h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: setup.car, 'data-key': 'car', onchange: (e) => { setup.car = e.target.checked; if (!setup.car) setup.voice = false; render(); } }),
      h('span', {}, h('b', {}, 'Car mode'), ' Reads turns and answers aloud and starts each song. A passenger does the tapping. The driver just listens.')),
    canListen && h('label', { class: 'switch' },
      h('input', { type: 'checkbox', checked: setup.voice, 'data-key': 'voice', onchange: (e) => {
        setup.voice = e.target.checked;
        if (setup.voice) { setup.car = true; tryMic(); }
        render();
      } }),
      h('span', {}, h('b', {}, 'Voice answers (experimental)'), ' Say a year after each song, then yes, another or lock in. Your browser may send the sound to its maker to recognize it.')),
    micError && h('p', { class: 'mic-error', role: 'alert' }, micError),
    h('button', { class: 'primary', disabled: !setup.lists.length }, setup.lists.length ? 'Start game' : 'Pick a playlist'))];
}

function start() {
  combine(setup.lists);
  misses = 0;
  dispatch({
    type: 'start', target: setup.target, years: deck.map((c) => c.year), order: shuffle(deck.map((_, i) => i)),
    players: setup.names.map((n, i) => n.trim() || `Team ${i + 1}`),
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
  return h('ol', { class: 'line board', 'aria-label': `${me.name}’s timeline` }, cells);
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
    return h('li', { 'data-team': i % 8, 'aria-current': mine ? 'true' : null },
      h('span', { class: 'name' }, p.name),
      h('b', {}, String(n), mine && risk > 0 && h('i', {}, `+${risk}`)),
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
  const nextName = state.players.length > 1 ? `Next: ${state.players[(state.turn + 1) % state.players.length].name}` : 'Next song';
  const c = deck[state.card];
  return [
    scoreboard(risk),
    h('section', { class: 'stage' },
      h('button', { class: 'record', 'data-key': 'play', onclick: togglePlay }, h('span', { class: 'label' })),
      h('div', { class: 'call', 'aria-live': 'polite' }, revealed
        ? [h('h2', {}, state.correct ? `Right on, ${me.name}!` : `Not this time, ${me.name}.`),
          h('p', {}, `${c.title} by ${c.artist} came out in ${c.year}.`,
            !state.correct ? (risk ? ` You lose the ${cards(risk)} you hadn’t locked in.` : ' The card is out of the game.')
              : again ? ` ${cards(risk)} at risk. Go for another, or lock in?` : ' That’s enough to win.'),
          h('div', { class: 'actions' },
            again && h('button', { class: 'primary', 'data-key': 'go', onclick: () => dispatch({ type: 'again' }) }, 'Another song'),
            h('button', { class: again ? 'primary alt' : 'primary', 'data-key': again ? 'bank' : 'go', onclick: () => dispatch({ type: 'next' }) },
              again ? `Lock in ${cards(risk)}` : state.correct ? 'Lock in and win' : nextName),
            micButton(),
            clip.link && !setup.car && h('a', { href: clip.link, target: '_blank', rel: 'noopener' }, 'Listen on Deezer'))]
        : [h('h2', { class: 'who' }, h('span', {}, me.name), h('small', {}, 'Your turn')),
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
  const w = state.winners.map((i) => state.players[i].name);
  return [h('section', { class: 'over' },
    h('h1', {}, w.length > 1 ? `${names(w)} tie!` : `${w[0]} wins!`),
    h('ol', { class: 'scores' }, ranked.map((p) => h('li', {}, h('span', {}, p.name), h('b', {}, String(p.timeline.length))))),
    h('div', { class: 'actions' },
      h('button', { class: 'primary', onclick: () => { setup = { ...setup, names: state.players.map((p) => p.name), target: state.target }; dispatch({ type: 'reset' }); start(); } }, 'Play again'),
      h('button', { class: 'quiet', onclick: () => { setup = { ...setup, names: state.players.map((p) => p.name), target: state.target }; dispatch({ type: 'reset' }); } }, 'Change teams'))),
  h('ol', { class: 'line board', 'aria-label': 'Winning timeline' }, state.players[state.winners[0]].timeline.map((c) => h('li', {}, strip(c))))];
}

// ---- go ----

try {
  const res = await fetch('decks.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(res.statusText);
  lists = await res.json();
  setup.lists = [lists[0].id];
  restore();
  if (state.phase === 'place') cue();
  keepAwake();
  render();
  navigator.serviceWorker?.register('sw.js').catch(() => {});
} catch (e) {
  console.error(e);
  app.replaceChildren(h('p', { class: 'lead' }, 'The playlists didn’t load. Check the connection and reload the page.'));
}
