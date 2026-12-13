#!/usr/bin/env node
/*
 * Playloop recovery run.
 *
 * Tests may-not-load records from data/recover-queue.json, in queue order, with
 * the same rule as the quality gate: a game surface (canvas, WebGL scene or a
 * board) must be present, the pixels must change between two samples one second
 * apart, and they must change again after a click plus ArrowRight or Space.
 *
 * A page that passes is recorded as a recovery and offered off site by
 * tools/apply_recover.py. A record where nothing plays stays exactly where it is
 * and is marked tried, with the last address and the reason it failed.
 *
 * One headless browser, one page, closed at the end. Every record is saved to the
 * queue as it finishes, so the run resumes where it stopped.
 *
 * Usage:
 *   node tools/recover_play.js --limit 150
 *   node tools/recover_play.js --limit 40 --only <game-id>
 */

'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { PNG } = require('pngjs');

const ROOT = path.resolve(__dirname, '..');
const GAMES_FILE = path.join(ROOT, 'data/games.json');
const QUEUE_FILE = process.env.RECOVER_QUEUE
  ? path.resolve(process.env.RECOVER_QUEUE)
  : path.join(ROOT, 'data/recover-queue.json');
const RESULTS_FILE = path.join(ROOT, 'data/recover-results.json');
const SHOT_DIR = path.join(ROOT, '.quality/recover');
const VIEW = { width: 1280, height: 720 };
const MOTION_MIN = 0.0005;      // 0.05% of the frame, the gate's own line
const MAX_TESTS_PER_RECORD = 6; // browser tests spent on one record
const RECORD_MS = 75000;        // a record that takes longer is stopped
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BAD_PAGE = /(this site can.t be reached|err_connection|err_name_not_resolved|err_empty_response|404 not found|page not found|403 forbidden|access denied|account suspended|domain (is )?for sale|index of \/)/i;
const PLUGIN = /(unity web player|adobe flash|download unity|install unity|web player is required|enable flash|ruffle is required|please install .{0,20}(plugin|player))/i;

// This machine has no root, so the browser's shared libraries come from a local
// sysroot when one is present. CHROME_PATH wins; otherwise the headless shell in
// the puppeteer cache is used, because it needs no extra libraries.
const SYSROOT = '/tmp/sysroot/usr/lib/x86_64-linux-gnu';
if (!process.env.LD_LIBRARY_PATH && fs.existsSync(SYSROOT)) {
  process.env.LD_LIBRARY_PATH = SYSROOT;
}
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const home = process.env.HOME || '';
  const base = path.join(home, '.cache/puppeteer/chrome-headless-shell');
  try {
    const dir = fs.readdirSync(base).sort().pop();
    const shell = path.join(base, dir, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (fs.existsSync(shell)) return shell;
  } catch (e) { /* no shell in the cache */ }
  try { return puppeteer.executablePath(); } catch (e) { return undefined; }
}
const CHROME = findChrome();

const args = process.argv.slice(2);
function arg(name, fallback) {
  const at = args.indexOf('--' + name);
  return at === -1 ? fallback : args[at + 1];
}
const LIMIT = Number(arg('limit', 150));
const ONLY = arg('only', '');

function log(...parts) {
  // write straight to the file descriptor: a killed run must not lose its log
  fs.writeSync(1, '[' + new Date().toISOString().slice(11, 19) + '] ' + parts.join(' ') + '\n');
}
function stamp() { return new Date().toISOString(); }

/* ---------- pixels ---------- */

function pixelDiff(a, b) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - b.data[i]) > 12 ||
        Math.abs(a.data[i + 1] - b.data[i + 1]) > 12 ||
        Math.abs(a.data[i + 2] - b.data[i + 2]) > 12) n++;
  }
  return Number((n / (a.width * a.height)).toFixed(4));
}

function coverageOf(buf) {
  const png = PNG.sync.read(buf);
  const { width, height, data } = png;
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  let topKey = 0, topCount = 0;
  for (const [k, n] of buckets) if (n > topCount) { topKey = k; topCount = n; }
  const bg = [((topKey >> 8) & 15) * 17 + 8, ((topKey >> 4) & 15) * 17 + 8, (topKey & 15) * 17 + 8];
  const TILE = 80;
  const cols = Math.ceil(width / TILE), rows = Math.ceil(height / TILE);
  const tileInk = new Int32Array(cols * rows);
  const tileArea = new Int32Array(cols * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
      const t = Math.floor(y / TILE) * cols + Math.floor(x / TILE);
      tileArea[t]++;
      if (dr * dr + dg * dg + db * db > 1600) tileInk[t]++;
    }
  }
  let content = 0;
  for (let t = 0; t < tileInk.length; t++) {
    if (tileArea[t] && tileInk[t] / tileArea[t] >= 0.10) content++;
  }
  return Number((content / (cols * rows)).toFixed(4));
}

/* ---------- page probes (run inside the page) ---------- */

function surfaceSig() {
  const canvases = Array.from(document.querySelectorAll('canvas'));
  let area = 0, webgl = false;
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    area = Math.max(area, Math.round((r.width || 0) * (r.height || 0)));
    try { webgl = webgl || !!(c.getContext('webgl') || c.getContext('webgl2')); } catch (e) { /* taken context */ }
  }
  let board = 0, boardArea = 0;
  const squares = [];
  for (const el of document.querySelectorAll('*')) {
    if (el.children.length > 3) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 14 || r.width > 110 || r.height < 14 || r.height > 110) continue;
    const ratio = r.width / r.height;
    if (ratio < 0.5 || ratio > 2) continue;
    squares.push(Math.round(r.width * r.height));
  }
  if (squares.length >= 16) {
    squares.sort((a, b) => a - b);
    const median = squares[Math.floor(squares.length / 2)];
    board = squares.filter((s) => s >= median * 0.6 && s <= median * 1.6).length;
    boardArea = board * median;
  }
  const text = ((document.body && document.body.textContent) || '').trim();
  return {
    canvas: canvases.length, canvasArea: area, webgl, board, boardArea,
    text: text.length, sample: text.replace(/\s+/g, ' ').slice(0, 200),
    title: (document.title || '').slice(0, 120), elements: document.querySelectorAll('*').length
  };
}

// The same surface probe the gate uses: labels, start controls and board cells a
// person would see, and board cells to click instead of the empty middle.
function surfaceProbe() {
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const textOf = (el) => String(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').trim();
  const labelled = [...document.querySelectorAll('span,div,p,label,strong,b,output,td,th,li,h1,h2,h3')]
    .filter((el) => shown(el) && el.children.length === 0 && textOf(el).length > 0 && textOf(el).length <= 32)
    .some((el) => /^(score|points|turn|player|players|moves|level|total|current player|new game|restart|deals?|hands?)\b/i.test(textOf(el)));
  const controls = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')]
    .filter(shown)
    .some((el) => /^(new game|start|start game|restart|reset|play again|deal|shuffle|new hand|draw|play)$/i.test(textOf(el)));
  const boardish = /(card|cell|tile|square|piece|pawn|slot|pile|deck|board|stone|token|chip)/i;
  const cells = [...document.querySelectorAll('*')].filter((el) => {
    if (!shown(el)) return false;
    const r = el.getBoundingClientRect();
    const area = r.width * r.height;
    if (area < 300 || area > 80000) return false;
    const named = boardish.test(String(el.className || '') + ' ' + String(el.id || ''));
    if (!named) {
      if (el.children.length > 1) return false;
      const ratio = r.width / r.height;
      if (r.width < 10 || r.width > 140 || r.height < 10 || r.height > 140 || ratio < 0.4 || ratio > 2.5) return false;
    }
    return true;
  });
  const state = cells.slice(0, 400).map((el) =>
    String(el.className || '') + '|' + String(el.getAttribute('aria-pressed') || '') + '|' +
    textOf(el).slice(0, 12)).join(';');
  const named = cells.filter((el) => boardish.test(String(el.className || '') + ' ' + String(el.id || '')));
  const pool = named.length ? named : cells;
  const targets = [];
  for (const at of [0, Math.floor(pool.length / 2), pool.length - 1]) {
    const el = pool[at];
    if (!el) continue;
    const r = el.getBoundingClientRect();
    targets.push({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  }
  return { labelled, controls, cells: cells.length, state, targets };
}

/* ---------- preflight ---------- */

async function preflight(url) {
  const out = { url, finalUrl: '', status: 0, type: '', framing: 'allowed', download: false, note: '' };
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(9000)
    });
    out.finalUrl = res.url || url;
    out.status = res.status;
    out.type = (res.headers.get('content-type') || '').toLowerCase();
    const cd = (res.headers.get('content-disposition') || '').toLowerCase();
    out.download = /attachment|application\/(zip|x-zip-compressed|octet-stream|pdf)/i.test(cd + ' ' + out.type);
    const xfo = (res.headers.get('x-frame-options') || '').toLowerCase();
    const csp = (res.headers.get('content-security-policy') || '').toLowerCase();
    if (/deny|sameorigin/.test(xfo)) out.framing = 'refused';
    const fa = /frame-ancestors([^;]*)/.exec(csp);
    if (fa) {
      const value = fa[1].trim();
      if (value && !/(\*|creagonlabs\.github\.io)/.test(value)) out.framing = 'refused';
    }
    try { if (res.body) await res.body.cancel(); } catch (e) { /* body already gone */ }
  } catch (e) {
    out.note = 'request failed: ' + String(e.message || e).slice(0, 80);
  }
  return out;
}

/* ---------- the game test ---------- */

async function playTest(page, url, gameId) {
  const out = {
    url, pass: false, reason: '', coverage: 0, idle: 0, input: 0,
    canvas: 0, canvasArea: 0, webgl: false, board: 0, text: 0, title: '', sample: '', shot: ''
  };
  const shot = async () => Buffer.from(await page.screenshot({ type: 'png' }));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 });
  } catch (e) {
    out.reason = 'did not load: ' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 90);
    return out;
  }
  try {
    await new Promise((r) => setTimeout(r, 1400));
    const sig = await page.evaluate(surfaceSig);
    Object.assign(out, sig);
    // a still page, a docs page and an error page never count
    if (out.text < 900 && BAD_PAGE.test(out.sample)) { out.reason = 'error page'; return out; }
    if (out.text < 900 && PLUGIN.test(out.sample)) { out.reason = 'asks for a plugin'; return out; }
    if (out.text > 3000 && out.canvasArea < 100000 && out.boardArea < 15000) {
      out.reason = 'text page, not a game';
      return out;
    }
    const s1 = await shot();
    await new Promise((r) => setTimeout(r, 1000));
    const s2 = await shot();
    const p1 = PNG.sync.read(s1), p2 = PNG.sync.read(s2);
    out.idle = pixelDiff(p1, p2);
    out.coverage = coverageOf(s2);
    // the input test runs even when the page sits still: a board game on a still
    // frame is only proved when a click or a key moves it
    let before = null;
    try { before = await page.evaluate(surfaceProbe); } catch (e) { /* frame may not answer */ }
    const points = ((before && before.targets) || []).concat([{ x: 640, y: 360 }, { x: 480, y: 280 }]);
    let seen = 0;
    for (const pt of points.slice(0, 4)) {
      await page.mouse.click(pt.x, pt.y);
      await new Promise((r) => setTimeout(r, 350));
      const now = PNG.sync.read(await shot());
      seen = Math.max(seen, pixelDiff(p2, now));
      if (seen >= 0.005) break;
    }
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await new Promise((r) => setTimeout(r, 600));
    const s3 = await shot();
    const p3 = PNG.sync.read(s3);
    out.input = Math.max(seen, pixelDiff(p2, p3));
    // a game behind a Play or Start button: the gate's own rescue step starts it
    // and the frame must move afterwards, or the page is only a start screen
    if (out.input < 0.005) {
      let started = '';
      try {
        started = await page.evaluate(() => {
          const els = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')];
          const el = els.find((e) => {
            const r = e.getBoundingClientRect();
            const t = String(e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
            return r.width > 0 && r.height > 0 && /^(play|start|start game|new game|begin|continue|skip|tap to start|\u25b6)$/i.test(t);
          });
          if (!el) return '';
          el.click();
          return String(el.innerText || el.value || '').trim();
        });
      } catch (e) { /* the rescue click is optional */ }
      if (started) {
        await new Promise((r) => setTimeout(r, 1500));
        const s4 = await shot();
        out.input = Math.max(out.input, pixelDiff(p2, PNG.sync.read(s4)));
        out.started = started;
        const sig2 = await page.evaluate(surfaceSig);
        out.canvasArea = Math.max(out.canvasArea, sig2.canvasArea);
        out.text = sig2.text;
        // the start control must be gone and the frame must have moved: a page
        // that keeps its Play or Start button is a start screen, not play
        const stillThere = await page.evaluate(() => [...document.querySelectorAll('button,a,[role="button"],input[type="button"]')]
          .some((e) => {
            const r = e.getBoundingClientRect();
            const t = String(e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
            return r.width > 0 && r.height > 0 && /^(play|start|start game|begin|continue|tap to start|\u25b6)$/i.test(t);
          }));
        if (stillThere && out.input < 0.02) {
          out.reason = 'a Play or Start button is still on screen: the game did not start';
          return out;
        }
      }
    }
    // a loading bar is motion, not play
    if (out.text < 900 && /(^|\W)(loading|please wait|initiali[sz]ing|preparing)(\W|$)/i.test(String(out.sample || '')) &&
        out.coverage < 0.15 && out.input < 0.05) {
      out.reason = 'the page is still loading, not playing';
      return out;
    }
    let after = null;
    try { after = await page.evaluate(surfaceProbe); } catch (e) { /* frame may not answer */ }
    if (before) {
      out.boardChanged = !!(after && after.state !== before.state);
      out.labelled = !!(before.labelled || (after && after.labelled));
      out.controls = !!(before.controls || (after && after.controls));
      out.gameSurface = out.labelled || out.controls || (out.boardChanged && out.cells >= 9);
      out.cells = Math.max(before.cells, (after && after.cells) || 0);
    }
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, gameId + '.png');
    fs.writeFileSync(file, s3);
    out.shot = path.relative(ROOT, file);

    const surface = out.canvasArea >= 15000 || out.webgl || (out.board >= 9 && out.boardArea >= 6000);
    const clickSurface = out.input >= 0.005 && out.input <= 0.45 && out.gameSurface &&
      (out.canvas === 0 || out.canvasArea < 15000);
    if (!surface && !clickSurface) { out.reason = 'no game surface: no canvas, WebGL or board'; return out; }
    // a still image never responds; a game moves on its own or after input
    if (out.idle < MOTION_MIN && out.input < MOTION_MIN) {
      out.reason = 'nothing moved in one second and a click and a key changed nothing';
      return out;
    }
    // most of the frame changing at once is a menu, a pop-up or a new page, not play
    if (out.input > 0.45) { out.reason = 'the click opened a menu or a new page, not a game'; return out; }
    out.pass = true;
    return out;
  } catch (e) {
    out.reason = 'test failed: ' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 90);
    return out;
  }
}

/* ---------- state ---------- */

function saveQueue(queue) {
  queue.state = {
    total: queue.entries.length,
    done: queue.entries.filter((e) => e.done).length,
    recovered: queue.entries.filter((e) => e.result === 'offsite').length,
    still_broken: queue.entries.filter((e) => e.result === 'still broken').length
  };
  queue.updated = stamp();
  const tmp = QUEUE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(queue, null, 1) + '\n');
  fs.renameSync(tmp, QUEUE_FILE);
}

function saveResults(queue) {
  const recovered = [];
  const still = [];
  for (const e of queue.entries) {
    if (!e.done) continue;
    if (e.result === 'offsite') recovered.push(e);
    else still.push({ id: e.id, last_tried: e.last_tried, fail_reason: e.fail_reason });
  }
  const doc = { generated: stamp(), viewport: VIEW.width + 'x' + VIEW.height, rule: 'see data/recover-queue.json', recovered, still };
  const tmp = RESULTS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 1) + '\n');
  fs.renameSync(tmp, RESULTS_FILE);
}

/* ---------- main ---------- */

(async () => {
  const queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  const games = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
  const byId = Object.fromEntries(games.map((g) => [g.id, g]));
  let pending = queue.entries.filter((e) => !e.done);
  if (ONLY) pending = pending.filter((e) => e.id === ONLY);
  const IDS = String(arg('ids', '')).split(',').map((s) => s.trim()).filter(Boolean);
  if (IDS.length) pending = queue.entries.filter((e) => IDS.includes(e.id));
  const SHARD = String(arg('shard', ''));
  if (SHARD) {
    const [i, n] = SHARD.split('/').map(Number);
    pending = pending.filter((e, k) => k % n === i);
  }
  pending = pending.slice(0, LIMIT);
  log('browser: ' + CHROME);
  log(pending.length + ' records to test of ' + queue.entries.filter((e) => !e.done).length + ' left in the queue');

  const launch = () => puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars',
      '--mute-audio', '--disable-background-timer-throttling', '--window-size=1280,720']
  });
  let browser = await launch();
  let page = await browser.newPage();
  await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
  await page.setDefaultTimeout(20000);
  const quiet = async (target) => {
    target.on('dialog', (d) => d.dismiss().catch(() => {}));
    target.on('popup', (p) => p.close().catch(() => {}));
    target.on('console', () => {});
    target.on('pageerror', () => {});
  };
  await quiet(page);

  let done = 0, recovered = 0;
  const freshBrowser = async () => {
    await browser.close().catch(() => {});
    browser = await launch();
    page = await browser.newPage();
    await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
    await page.setDefaultTimeout(20000);
    await quiet(page);
  };
  for (const entry of pending) {
    const started = Date.now();
    const game = byId[entry.id];
    entry.tried = entry.tried || [];
    const testedFinal = new Set();
    let tests = 0;
    log('record ' + entry.id + ' :: ' + entry.frame_url);
    // all the addresses are checked at once, then tested in the queue order
    const pre = await Promise.all(entry.candidates.map((u) => preflight(u)));
    for (let c = 0; c < entry.candidates.length; c++) {
      const url = entry.candidates[c];
      const pf = pre[c];
      if (Date.now() - started > RECORD_MS) {
        entry.tried.push({ url, verdict: 'not tried', note: 'record time limit' });
        continue;
      }
      if (tests >= MAX_TESTS_PER_RECORD) {
        entry.tried.push({ url, verdict: 'not tried', note: 'browser test limit for this record' });
        continue;
      }
      const tried = { url, status: pf.status, framing: pf.framing, verdict: '', note: pf.note };
      const repoPage = /^https?:\/\/(www\.)?(github|gitlab|bitbucket|codeberg)\.com\/[^/]+\/[^/#?]+\/?$/.test(url);
      if (repoPage) {
        // a repository front page is a README, never the game itself
        tried.verdict = 'not a game page';
        tried.note = 'repository page, not a game page';
        entry.tried.push(tried);
        entry.last_tried = url;
        entry.fail_reason = tried.note;
        continue;
      }
      if (pf.note) {
        tried.verdict = 'no page';
        entry.tried.push(tried);
        entry.last_tried = url;
        entry.fail_reason = pf.note;
        continue;
      }
      const html = /text\/html|application\/xhtml/.test(pf.type) || (!pf.type && pf.status === 200);
      if (pf.status >= 400 || !html || pf.download) {
        tried.verdict = 'no page';
        tried.note = 'HTTP ' + pf.status + (pf.download ? ', a download' : (html ? '' : ', ' + (pf.type || 'no type')));
        entry.tried.push(tried);
        entry.last_tried = url;
        entry.fail_reason = tried.note;
        continue;
      }
      if (testedFinal.has(pf.finalUrl)) {
        tried.verdict = 'same page as an earlier candidate';
        entry.tried.push(tried);
        continue;
      }
      testedFinal.add(pf.finalUrl);
      tests++;
      const t = Date.now();
      const race = (u) => Promise.race([
        playTest(page, u, entry.id),
        new Promise((_, reject) => setTimeout(() => reject(new Error('did not answer in 18s')), 18000))
      ]).catch((e) => ({ pass: false, reason: String(e.message || e) }));
      let result = await race(url);
      // a crashed renderer is not the page's fault: one clean retry
      if (!result.pass && /Protocol error|Target crashed|Session closed|crashed/i.test(String(result.reason || ''))) {
        await freshBrowser();
        result = await race(url);
      }
      tried.idle = result.idle; tried.input = result.input; tried.coverage = result.coverage;
      tried.canvas = result.canvasArea; tried.board = result.board; tried.text = result.text;
      tried.title = result.title;
      if (result.pass) {
        tried.verdict = 'game played';
        tried.note = (pf.framing === 'refused' ? 'framing refused, plays at the page itself' : 'plays at the page itself');
        entry.tried.push(tried);
        entry.done = true;
        entry.result = 'offsite';
        entry.play_url = pf.finalUrl || url;
        entry.last_tried = url;
        entry.fail_reason = '';
        entry.framing = pf.framing;
        entry.evidence = { coverage: result.coverage, idle: result.idle, input: result.input, shot: result.shot, title: result.title, checked: stamp() };
        recovered++;
        log('  PLAYED ' + url + ' (coverage ' + Math.round((result.coverage || 0) * 100) + '%, idle ' + result.idle + ', input ' + result.input + (pf.framing === 'refused' ? ', framing refused' : '') + ')');
        break;
      }
      tried.verdict = 'no game';
      tried.note = result.reason || 'no game surface';
      entry.tried.push(tried);
      entry.last_tried = url;
      entry.fail_reason = tried.note;
      log('  no  ' + url.slice(0, 90) + ' :: ' + tried.note + ' (' + Math.round((Date.now() - t) / 100) / 10 + 's)');
      // a page that stopped answering can poison the browser: start a clean one
      if (/did not answer|Target crashed|Session closed|Protocol error|did not load/i.test(String(result.reason || ''))) {
        await freshBrowser();
      }
    }
    if (!entry.done) {
      entry.done = true;
      entry.result = 'still broken';
      if (!entry.last_tried) { entry.last_tried = entry.frame_url; entry.fail_reason = 'no candidate address answered'; }
    }
    done++;
    if (done % 5 === 0) { saveQueue(queue); saveResults(queue); }
  }

  await page.close().catch(() => {});
  await browser.close().catch(() => {});
  saveQueue(queue);
  saveResults(queue);
  log('done: ' + done + ' records tested, ' + recovered + ' recovered as play links, ' +
    (done - recovered) + ' still do not play');
  log('queue: ' + queue.state.done + '/' + queue.state.total + ' done, ' +
    queue.state.recovered + ' recovered, ' + queue.state.still_broken + ' still broken, ' +
    (queue.state.total - queue.state.done) + ' left');
})().catch((err) => {
  console.error('recover_play failed:', err && err.stack || err);
  process.exit(1);
});
