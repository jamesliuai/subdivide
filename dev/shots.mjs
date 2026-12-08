// Regenerates the README images in docs/ with headless Chrome and a bot that
// plays along. Needs Node 22+ (global WebSocket) and ffmpeg for the GIF.
//
//   python3 -m http.server 5174      # in another terminal
//   node dev/shots.mjs
//
// CHROME=/path/to/chrome and BASE=http://host:port/ override the defaults.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://localhost:5174/';
const OUT = fileURLToPath(new URL('../docs/', import.meta.url));
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The bot: presses each note up to 30 ms early or late, drops about 1 in 25,
// and always drops the notes listed in window.__skip.
const BOT = `(() => {
  const { game, audio } = window.__subdivide;
  window.__skip = window.__skip || new Set();
  window.__botTick = () => {
    if (game.state !== 'playing' || game.demo) return;
    const notes = game.chart.notes;
    const now = audio.heardNow();
    for (let i = game.nextNote; i < notes.length; i++) {
      const n = notes[i];
      if (n._j === undefined) n._j = (Math.random() - 0.5) * 0.06;
      const at = game.songStart + n.time + n._j + game.inputOffset;
      if (n._done) continue;
      if (at > now) break;
      n._done = true;
      if (Math.random() < 0.04 || window.__skip.has(i)) continue;
      game.press((at - audio.offset) * 1000);
    }
  };
  return true;
})()`;

// Replace the audio clock with one we advance by hand, so the GIF gets
// exactly one frame per 1/fps seconds of game time however slow capture is.
const VIRTUAL_CLOCK = `(() => {
  const { audio } = window.__subdivide;
  window.__V = audio.ctx.currentTime;
  audio.sync = () => {};
  audio.offset = 0;
  audio.heardNow = () => window.__V;
  Object.defineProperty(audio, 'now', { get: () => window.__V, configurable: true });
  return true;
})()`;

const STEP = (dt) => `(() => {
  const { game, audio } = window.__subdivide;
  window.__V += ${dt};
  window.__botTick();
  const t = audio.heardNow() + 0.008 - game.songStart;
  game.vt = t;
  game.update(t);
  game.render(t);
  return t;
})()`;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const profile = mkdtempSync(join(tmpdir(), 'subdivide-shots-'));
  const frames = mkdtempSync(join(tmpdir(), 'subdivide-frames-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  try {
    for (let i = 0; ; i++) {
      try {
        await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
        break;
      } catch (err) {
        if (i > 80) throw err;
        await sleep(100);
      }
    }
    const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const js = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || expression);
      return r.result.value;
    };
    const until = async (expression, timeout = 90000) => {
      const t0 = Date.now();
      while (!(await js(expression))) {
        if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${expression}`);
        await sleep(30);
      }
    };
    const key = (k) => js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)} })), true`);
    // seeds Math.random, which picks the round's seed and drives the bot
    const seed = (n) =>
      js(`(() => { let a = ${n} >>> 0; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return true; })()`);
    const capture = async (file) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(file, Buffer.from(data, 'base64'));
    };
    const shot = async (name) => {
      await capture(join(OUT, name));
      console.log('wrote docs/' + name);
    };
    const open = async ({ width = 1440, height = 900, dark = false, phone = false } = {}) => {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: phone });
      await send('Emulation.setTouchEmulationEnabled', { enabled: phone, maxTouchPoints: phone ? 5 : 1 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      await send('Page.navigate', { url: BASE });
      await until(`document.readyState === 'complete' && !!window.__subdivide`);
      await js(`document.fonts.ready.then(() => true)`);
      await js(`window.__subdivide.store.data.plays = 10, true`); // no first-run hint
      await sleep(300);
    };
    // start a Play round at preset index `preset`, with a seeded chart
    const round = async (preset, n) => {
      await key('p');
      await key(String(preset + 1));
      await sleep(400); // let the menu's preview staff finish swapping
      await seed(n);
      await key('Enter');
      await until(`window.__subdivide.game.state === 'playing' && !window.__subdivide.game.demo`);
      await js(BOT);
    };
    const runBot = () => js(`clearInterval(window.__bot), window.__bot = setInterval(window.__botTick, 5), true`);
    await send('Page.enable');
    await send('Runtime.enable');

    // menu
    await open();
    await sleep(3000);
    await shot('menu.png');

    // a Hard round mid-play, then its results
    await round(2, 54);
    await runBot();
    await until(`window.__subdivide.game.vt > 10.7`);
    await shot('play.png');
    await until(`window.__subdivide.ui.screen === 'results'`);
    await sleep(1900);
    await shot('results.png');

    // learn
    await key('Escape');
    await sleep(400);
    await key('l');
    await js(`document.querySelector('#list .item[data-i="11"]').click(), true`);
    await sleep(3000);
    await shot('learn.png');
    await key('p'); // leave the menu on Play for the next page load

    // dark, Expert
    await open({ dark: true });
    await round(3, 96);
    await runBot();
    await until(`window.__subdivide.game.vt > 11.15`);
    await shot('dark.png');

    // phone
    await open({ width: 390, height: 844, phone: true });
    await sleep(3000);
    await shot('phone.png');

    // animated: a Medium round, 6 s of play on a hand-stepped clock
    const fps = 25;
    await open({ width: 960, height: 540 });
    await round(1, 455);
    await js(VIRTUAL_CLOCK);
    await js(`(() => { const n = window.__subdivide.game.chart.notes; const i = n.findIndex((x) => x.time > 7.4); window.__skip = new Set([i]); return i; })()`);
    let t = await js(STEP(0));
    while (t < 3.6) t = await js(STEP(1 / fps));
    for (let f = 0; f < fps * 6; f++) {
      await js(STEP(1 / fps));
      await capture(join(frames, `f${String(f).padStart(4, '0')}.png`));
    }
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(fps),
      '-i',
      join(frames, 'f%04d.png'),
      '-vf',
      'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
      '-loop',
      '0',
      join(OUT, 'play.gif'),
    ]);
    console.log('wrote docs/play.gif');

    ws.close();
  } finally {
    chrome.kill();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
    rmSync(frames, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
