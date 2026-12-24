// Plays the recorded lines from tools/voice.py back to back. Falls back to the
// browser's own voice for a line without a recording, or with no signal.

let files = {};      // line -> file name
let ctx = null;
let playing = null;  // {sources, done}
const clips = new Map();

export async function loadVoice() {
  try {
    const res = await fetch('voice/lines.json');
    if (res.ok) files = await res.json();
  } catch { /* the browser's voice will do */ }
}

// Browsers only allow sound after a tap, so call this from one.
export function unlock() {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return;
  ctx ??= new Context();
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  if (isApple && !woken) { woken = true; wakeMic(); }
}

// Every browser on an iPhone or iPad is Safari underneath.
export const isApple = /^Apple/.test(navigator.vendor) && navigator.maxTouchPoints > 1;
let woken = false;

// A phrase nobody hears. It keeps iOS able to hear the page afterwards.
export function wakeMic() {
  if (!('speechSynthesis' in window)) return Promise.resolve();
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance('Listening now');
    u.lang = 'en-US';
    u.volume = 0;
    u.onend = u.onerror = () => done();
    setTimeout(done, 2500);
    speechSynthesis.speak(u);
  });
}

// "Go ahead": the microphone is open.
export function beep() {
  if (ctx?.state !== 'running') return;
  const tone = ctx.createOscillator();
  const level = ctx.createGain();
  const t = ctx.currentTime;
  tone.frequency.value = 880;
  level.gain.setValueAtTime(0.15, t);
  level.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
  tone.connect(level).connect(ctx.destination);
  tone.start(t);
  tone.stop(t + 0.16);
}

function clip(line) {
  if (!clips.has(line)) {
    const loading = fetch(`voice/${files[line]}`)
      .then((r) => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); })
      .then((b) => ctx.decodeAudioData(b));
    loading.catch(() => clips.delete(line)); // try again next time
    clips.set(line, loading);
  }
  return clips.get(line);
}

const recorded = (lines) => ctx && lines.every((l) => files[l]);

export function prepare(lines) {
  if (recorded(lines)) for (const l of lines) clip(l).catch(() => {});
}

export function silence() {
  const was = playing;
  playing = null;
  was?.sources.forEach((s) => { try { s.stop(); } catch { /* not started */ } });
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  was?.done();
}

const within = (ms, promise) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

// Resolves when the lines have been said, or cut off by silence().
export function speak(lines) {
  silence();
  return new Promise((done) => {
    const mine = playing = { sources: [], done };
    const finish = () => { if (playing === mine) playing = null; done(); };
    (async () => {
      if (!recorded(lines)) throw new Error('not recorded');
      const buffers = await within(4000, Promise.all(lines.map(clip)));
      if (ctx.state !== 'running') await within(600, ctx.resume());
      if (playing !== mine) return;
      let at = ctx.currentTime + 0.05;
      for (const b of buffers) {
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(ctx.destination);
        s.start(at);
        at += b.duration;
        mine.sources.push(s);
      }
      // onended can go missing when a call or the lock screen interrupts.
      setTimeout(finish, (at - ctx.currentTime) * 1000);
    })().catch(() => {
      if (playing !== mine) return;
      if (!('speechSynthesis' in window)) return finish();
      const text = lines.join(' ');
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.onend = u.onerror = finish;
      setTimeout(finish, 2000 + text.length * 90); // some browsers never send "end"
      speechSynthesis.speak(u);
    });
  });
}
