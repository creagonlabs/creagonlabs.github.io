#!/usr/bin/env node
/*
 * Fix records whose play address is a repository page (github.com / gitlab.com).
 *
 * A repository page is never a game, so each record gets real candidates: the
 * repo's homepage field, its GitHub Pages site, and any play link named in its
 * README. Each candidate is tested with the gate's rule: a game surface (canvas,
 * WebGL scene or board) must be present, the pixels must move between two samples
 * one second apart or after a click plus ArrowRight and Space, and a click must
 * not just open a menu.
 *
 * Results are written to a JSON file for tools/fix_repo_apply.py, and progress is
 * saved as it goes, so a stop loses nothing.
 *
 * Usage:
 *   node tools/fix_repo_links.js --out /tmp/fix.json [--shard 0/2] [--limit N]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { PNG } = require('pngjs');

const ROOT = path.resolve(__dirname, '..');
const GAMES_FILE = path.join(ROOT, 'data/games.json');
const SHOT_DIR = path.join(ROOT, '.quality/repo-fix');
const VIEW = { width: 1280, height: 720 };
const MOTION_MIN = 0.0005;
const RECORD_MS = 75000;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REPO_PAGE = /^https?:\/\/(www\.)?(github|gitlab)\.com\/[^/]+\/[^/?#]+\/?$/i;
const BAD_PAGE = /(this site can.t be reached|err_connection|err_name_not_resolved|err_empty_response|404 not found|page not found|403 forbidden|access denied|account suspended|domain (is )?for sale|index of \/)/i;
const PLUGIN = /(unity web player|adobe flash|download unity|install unity|web player is required|enable flash|ruffle is required)/i;
const BAD_LINK = /(shields\.io|badge|travis-ci|codecov|sonarcloud|circleci|appveyor|twitter\.com|x\.com\/|npmjs\.com|pypi\.org|opencollective|paypal|buymeacoffee|gitter|discord|youtube\.com|youtu\.be|reddit\.com|wikipedia\.org|spdx\.org|opensource\.org|doxygen|api\.github|raw\.githubusercontent|usercontent\.github|store\.steampowered|steampowered\.com|\.git$|mit-license|choosealicense)/i;
const PLAYISH = /(play|demo|game|live|try|preview|build|web|app)/i;

const args = process.argv.slice(2);
function arg(name, fallback) { const at = args.indexOf('--' + name); return at === -1 ? fallback : args[at + 1]; }
const OUT = path.resolve(arg('out', '/tmp/fix.json'));
const SHARD = String(arg('shard', ''));
const LIMIT = Number(arg('limit', 0));

const SYSROOT = '/tmp/sysroot/usr/lib/x86_64-linux-gnu';
if (!process.env.LD_LIBRARY_PATH && fs.existsSync(SYSROOT)) process.env.LD_LIBRARY_PATH = SYSROOT;
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(process.env.HOME || '', '.cache/puppeteer/chrome-headless-shell');
  try {
    const dir = fs.readdirSync(base).sort().pop();
    const shell = path.join(base, dir, 'chrome-headless-shell-linux64/chrome-headless-shell');
    if (fs.existsSync(shell)) return shell;
  } catch (e) { /* no shell */ }
  try { return puppeteer.executablePath(); } catch (e) { return undefined; }
}
const CHROME = findChrome();

function log(...parts) { fs.writeSync(1, '[' + new Date().toISOString().slice(11, 19) + '] ' + parts.join(' ') + '\n'); }
function stamp() { return new Date().toISOString(); }

/* ---------- pixels ---------- */
function pixelDiff(a, b) {
  if (!a || !b || a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(a.data[i] - b.data[i]) > 12 || Math.abs(a.data[i + 1] - b.data[i + 1]) > 12 ||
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
  const ink = new Int32Array(cols * rows), area = new Int32Array(cols * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
      const t = Math.floor(y / TILE) * cols + Math.floor(x / TILE);
      area[t]++;
      if (dr * dr + dg * dg + db * db > 1600) ink[t]++;
    }
  }
  let content = 0;
  for (let t = 0; t < ink.length; t++) if (area[t] && ink[t] / area[t] >= 0.10) content++;
  return Number((content / (cols * rows)).toFixed(4));
}

/* ---------- probes ---------- */
function surfaceSig() {
  const canvases = Array.from(document.querySelectorAll('canvas'));
  let area = 0, webgl = false;
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    area = Math.max(area, Math.round((r.width || 0) * (r.height || 0)));
    try { webgl = webgl || !!(c.getContext('webgl') || c.getContext('webgl2')); } catch (e) { /* taken */ }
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
  return { canvas: canvases.length, canvasArea: area, webgl, board, boardArea, text: text.length,
    sample: text.replace(/\s+/g, ' ').slice(0, 200), title: (document.title || '').slice(0, 120) };
}
function surfaceProbe() {
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const textOf = (el) => String(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').trim();
  const labelled = [...document.querySelectorAll('span,div,p,label,strong,b,output,td,th,li,h1,h2,h3')]
    .filter((el) => shown(el) && el.children.length === 0 && textOf(el).length > 0 && textOf(el).length <= 32)
    .some((el) => /^(score|points|turn|player|players|moves|level|total|current player|new game|restart)\b/i.test(textOf(el)));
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
  const state = cells.slice(0, 400).map((el) => String(el.className || '') + '|' + textOf(el).slice(0, 12)).join(';');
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

/* ---------- candidates ---------- */
async function readmeLinks(repo, branch) {
  const out = [];
  for (const name of ['README.md', 'readme.md', 'README.MD', 'README']) {
    for (const ref of [branch, 'main', 'master', 'gh-pages']) {
      if (!ref) continue;
      const url = `https://raw.githubusercontent.com/${repo}/${ref}/${name}`;
      try {
        const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(9000) });
        if (!res.ok) { try { await res.body.cancel(); } catch (e) { /* gone */ } continue; }
        const text = (await res.text()).slice(0, 200000);
        const found = text.match(/https?:\/\/[^\s)"'<>\]]+/g) || [];
        for (let link of found) {
          link = link.replace(/[.,;:]+$/, '');
          if (REPO_PAGE.test(link) || BAD_LINK.test(link)) continue;
          if (!/^https?:\/\//.test(link)) continue;
          if (!PLAYISH.test(link)) continue;
          if (!out.includes(link)) out.push(link);
        }
        if (out.length) return out.slice(0, 3);
      } catch (e) { /* next */ }
    }
  }
  return out.slice(0, 3);
}

async function candidatesFor(game) {
  const play = game.play || {};
  const repo = String(game.repo || '').replace(/\.git$/, '');
  const [owner, name] = repo.split('/');
  const out = [];
  const add = (u) => {
    u = String(u || '').trim();
    if (!u || REPO_PAGE.test(u) || out.includes(u)) return;
    if (!/^https?:\/\//.test(u)) return;
    out.push(u);
  };
  add(game.homepage);
  add(play.url);
  if (owner && name) {
    add(`https://${owner.toLowerCase()}.github.io/${name}/`);
    if (String(play.proof && play.proof.final_url || '').includes('github.io')) add(play.proof.final_url);
    for (const link of await readmeLinks(repo, game.default_branch || ''))
      add(link);
  }
  return out.filter((u) => !REPO_PAGE.test(u));
}

/* ---------- one page ---------- */
async function preflight(url) {
  const out = { url, finalUrl: '', status: 0, type: '', note: '' };
  try {
    const res = await fetch(url, { redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(9000) });
    out.finalUrl = res.url || url;
    out.status = res.status;
    out.type = (res.headers.get('content-type') || '').toLowerCase();
    try { if (res.body) await res.body.cancel(); } catch (e) { /* gone */ }
  } catch (e) { out.note = 'request failed: ' + String(e.message || e).slice(0, 70); }
  return out;
}

async function playTest(page, url, gid) {
  const out = { url, pass: false, reason: '', coverage: 0, idle: 0, input: 0, canvas: 0, board: 0, text: 0, title: '', shot: '' };
  const shot = async () => Buffer.from(await page.screenshot({ type: 'png' }));
  try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 }); }
  catch (e) { out.reason = 'did not load: ' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 80); return out; }
  try {
    await new Promise((r) => setTimeout(r, 1400));
    const sig = await page.evaluate(surfaceSig);
    Object.assign(out, { canvas: sig.canvas, board: sig.board, text: sig.text, title: sig.title });
    if (out.text < 900 && BAD_PAGE.test(sig.sample)) { out.reason = 'error page'; return out; }
    if (out.text < 900 && PLUGIN.test(sig.sample)) { out.reason = 'asks for a plugin'; return out; }
    if (out.text > 3000 && sig.canvasArea < 100000 && sig.boardArea < 15000) { out.reason = 'text page, not a game'; return out; }
    const s1 = await shot();
    await new Promise((r) => setTimeout(r, 1000));
    const s2 = await shot();
    const p1 = PNG.sync.read(s1), p2 = PNG.sync.read(s2);
    out.idle = pixelDiff(p1, p2);
    out.coverage = coverageOf(s2);
    let before = null;
    try { before = await page.evaluate(surfaceProbe); } catch (e) { /* frame */ }
    const points = ((before && before.targets) || []).concat([{ x: 640, y: 360 }, { x: 480, y: 280 }]);
    let seen = 0;
    for (const pt of points.slice(0, 4)) {
      await page.mouse.click(pt.x, pt.y);
      await new Promise((r) => setTimeout(r, 350));
      seen = Math.max(seen, pixelDiff(p2, PNG.sync.read(await shot())));
      if (seen >= 0.005) break;
    }
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await new Promise((r) => setTimeout(r, 600));
    const s3 = await shot();
    out.input = Math.max(seen, pixelDiff(p2, PNG.sync.read(s3)));
    let after = null;
    try { after = await page.evaluate(surfaceProbe); } catch (e) { /* frame */ }
    if (before) {
      out.boardChanged = !!(after && after.state !== before.state);
      out.labelled = !!(before.labelled || (after && after.labelled));
      out.controls = !!(before.controls || (after && after.controls));
      out.gameSurface = out.labelled || out.controls || (out.boardChanged && out.cells >= 9);
      out.cells = Math.max(before.cells, (after && after.cells) || 0);
    }
    if (out.input < 0.005) {
      let started = '';
      try {
        started = await page.evaluate(() => {
          const els = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')];
          const el = els.find((e) => {
            const r = e.getBoundingClientRect();
            const t = String(e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
            return r.width > 0 && r.height > 0 && /^(play|start|start game|new game|begin|continue|skip|tap to start)$/i.test(t);
          });
          if (!el) return '';
          el.click();
          return String(el.innerText || el.value || '').trim();
        });
      } catch (e) { /* optional */ }
      if (started) {
        await new Promise((r) => setTimeout(r, 1500));
        const s4 = await shot();
        out.input = Math.max(out.input, pixelDiff(p2, PNG.sync.read(s4)));
        out.started = started;
        const sig2 = await page.evaluate(surfaceSig);
        out.canvas = Math.max(out.canvas, sig2.canvasArea >= 15000 ? 1 : 0);
        out.text = sig2.text;
        const stillThere = await page.evaluate(() => [...document.querySelectorAll('button,a,[role="button"],input[type="button"]')]
          .some((e) => {
            const r = e.getBoundingClientRect();
            const t = String(e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
            return r.width > 0 && r.height > 0 && /^(play|start|start game|begin|continue|tap to start)$/i.test(t);
          }));
        if (stillThere && out.input < 0.02) { out.reason = 'a Play or Start button is still on screen: the game did not start'; return out; }
      }
    }
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, gid + '.png');
    fs.writeFileSync(file, s3);
    out.shot = path.relative(ROOT, file);
    const surface = out.canvas >= 1 || out.board >= 9;
    const clickSurface = out.input >= 0.005 && out.input <= 0.45 && out.gameSurface && !surface;
    if (!surface && !clickSurface) { out.reason = 'no game surface: no canvas, WebGL or board'; return out; }
    if (out.idle < MOTION_MIN && out.input < MOTION_MIN) { out.reason = 'nothing moved and a click and a key changed nothing'; return out; }
    if (out.input > 0.45) { out.reason = 'the click opened a menu or a new page, not a game'; return out; }
    out.pass = true;
    return out;
  } catch (e) {
    out.reason = 'test failed: ' + String(e.message || e).replace(/\s+/g, ' ').slice(0, 80);
    return out;
  }
}

/* ---------- main ---------- */
(async () => {
  const games = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
  let targets = games.filter((g) => REPO_PAGE.test(String((g.play || {}).url || '')));
  if (SHARD) {
    const [i, n] = SHARD.split('/').map(Number);
    targets = targets.filter((g, k) => k % n === i);
  }
  if (LIMIT) targets = targets.slice(0, LIMIT);
  log('browser: ' + CHROME);
  log(targets.length + ' records with a repository-page play address');

  const done = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { started: stamp(), results: [] };
  const seen = new Set(done.results.map((r) => r.id));
  const save = () => {
    done.updated = stamp();
    fs.writeFileSync(OUT + '.tmp', JSON.stringify(done, null, 1));
    fs.renameSync(OUT + '.tmp', OUT);
  };

  const launch = () => puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars',
      '--mute-audio', '--disable-background-timer-throttling', '--window-size=1280,720']
  });
  let browser = await launch();
  let page = await browser.newPage();
  await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
  await page.setDefaultTimeout(20000);
  const quiet = async (p) => {
    p.on('dialog', (d) => d.dismiss().catch(() => {}));
    p.on('popup', (x) => x.close().catch(() => {}));
    p.on('console', () => {});
    p.on('pageerror', () => {});
  };
  await quiet(page);
  const fresh = async () => {
    await browser.close().catch(() => {});
    browser = await launch();
    page = await browser.newPage();
    await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
    await page.setDefaultTimeout(20000);
    await quiet(page);
  };

  let n = 0, fixed = 0, empty = 0;
  for (const game of targets) {
    if (seen.has(game.id)) continue;
    const started = Date.now();
    const entry = { id: game.id, repo: game.repo, old_url: game.play.url, candidates: [], fixed_url: '', checked: stamp() };
    let cands = [];
    try { cands = await candidatesFor(game); } catch (e) { cands = []; }
    entry.candidates = cands;
    log('record ' + game.id + ' :: ' + (cands.join(' , ').slice(0, 160) || 'no candidate'));
    for (const url of cands.slice(0, 3)) {
      if (Date.now() - started > RECORD_MS) break;
      const pf = await preflight(url);
      const tried = { url, status: pf.status, type: pf.type };
      if (pf.note || pf.status !== 200 || (pf.type && !/html/.test(pf.type))) {
        tried.verdict = 'no page';
        tried.note = pf.note || ('HTTP ' + pf.status + (pf.type ? ' ' + pf.type.split(';')[0] : ''));
        entry.tried = (entry.tried || []).concat(tried);
        continue;
      }
      let result;
      try {
        result = await Promise.race([
          playTest(page, url, game.id),
          new Promise((_, rej) => setTimeout(() => rej(new Error('did not answer in 12s')), 12000))
        ]).catch((e) => ({ pass: false, reason: String(e.message || e) }));
      } catch (e) { result = { pass: false, reason: String(e.message || e) }; }
      tried.idle = result.idle; tried.input = result.input; tried.coverage = result.coverage;
      if (result.pass) {
        tried.verdict = 'game played';
        entry.tried = (entry.tried || []).concat(tried);
        entry.fixed_url = pf.finalUrl || url;
        entry.evidence = { coverage: result.coverage, idle: result.idle, input: result.input, shot: result.shot, title: result.title };
        log('  PLAYED ' + entry.fixed_url + ' (coverage ' + Math.round((result.coverage || 0) * 100) + '%, idle ' + result.idle + ', input ' + result.input + ')');
        break;
      }
      tried.verdict = 'no game';
      tried.note = result.reason || 'no game surface';
      entry.tried = (entry.tried || []).concat(tried);
      log('  no  ' + url.slice(0, 90) + ' :: ' + tried.note);
      if (/did not answer|Target crashed|Session closed|Protocol error|did not load/i.test(String(result.reason || ''))) await fresh();
    }
    entry.result = entry.fixed_url ? 'fixed' : 'nothing';
    if (entry.result === 'fixed') fixed++; else empty++;
    done.results.push(entry);
    seen.add(game.id);
    n++;
    if (n % 5 === 0) save();
    await page.goto('about:blank').catch(() => {});
  }

  await page.close().catch(() => {});
  await browser.close().catch(() => {});
  save();
  log('done: ' + n + ' records, ' + fixed + ' fixed to a real play page, ' + empty + ' with nothing to play');
})().catch((e) => { console.error('fix_repo_links failed:', e && e.stack || e); process.exit(1); });
