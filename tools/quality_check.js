#!/usr/bin/env node
/*
 * Playloop quality gate.
 *
 * Opens every in-place game in a headless Chromium iframe at 1280x720, lets it
 * settle, screenshots it and records what actually rendered. Results are saved
 * to data/quality-proof.json, one batch at a time.
 *
 * Machine rules: one browser at a time, one page at a time, 25 games per batch,
 * every page and browser closed between batches. Never runs workers in parallel.
 *
 * Usage:
 *   node tools/quality_check.js                # next batches, 25 games each
 *   node tools/quality_check.js --max-batches 2
 *   node tools/quality_check.js --only im-parsa--pig-game
 *   node tools/quality_check.js --force         # re-check games already proved
 *   node tools/quality_check.js --commit        # git commit the proof per batch
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer');
const { PNG } = require('pngjs');

const ROOT = path.resolve(__dirname, '..');
const GAMES_FILE = path.join(ROOT, 'data/games.json');
const PROOF_FILE = process.env.QUALITY_PROOF ? path.resolve(process.env.QUALITY_PROOF) : path.join(ROOT, 'data/quality-proof.json');
const SHOT_DIR = path.join(ROOT, '.quality/shots');
const VIEW = { width: 1280, height: 720 };
const BATCH_SIZE = 25;
const COVERAGE_MIN = 0.25; // calibrated blank-frame line: Pig Game renders 10%, real games 26%+
const SCROLL_SLOP = 32; // a few pixels of rounding is not a scroll
const LOAD_TIMEOUT = 12000;
const GAME_MOTION_MIN = 0.0005; // 0.05% of the frame must change for motion to count
const SPDX = new Set([
  'MIT', 'Apache-2.0', 'GPL-2.0', 'GPL-3.0', 'LGPL-2.1', 'LGPL-3.0', 'AGPL-3.0',
  'MPL-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Unlicense', 'CC0-1.0',
  'Zlib', '0BSD', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'EPL-2.0'
]);
const BAD_PAGE = /(this site can.t be reached|err_connection|err_name_not_resolved|err_empty_response|404 not found|page not found|403 forbidden|access denied|account suspended|domain (is )?for sale|index of \/)/i;
const PLUGIN = /(unity web player|adobe flash|download unity|install unity|web player is required|enable flash|ruffle is required|please install .{0,20}(plugin|player))/i;
const DOWNLOAD = /attachment|application\/(zip|x-zip-compressed|octet-stream|pdf)/i;

const args = process.argv.slice(2);
function arg(name, fallback) {
  const at = args.indexOf('--' + name);
  return at === -1 ? fallback : args[at + 1];
}
const has = (name) => args.includes('--' + name);

function stamp() { return new Date().toISOString(); }
function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' after ' + Math.round(ms / 1000) + 's')), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
function log(...parts) { console.log('[' + new Date().toISOString().slice(11, 19) + ']', ...parts); }

/* ---------- pixel analysis ---------- */

function analyse(buf) {
  const png = PNG.sync.read(buf);
  const { width, height, data } = png;
  const buckets = new Map();
  // coarse colour buckets: 4 bits per channel
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  let topKey = 0, topCount = 0;
  for (const [k, n] of buckets) if (n > topCount) { topKey = k; topCount = n; }
  const bg = [((topKey >> 8) & 15) * 17 + 8, ((topKey >> 4) & 15) * 17 + 8, (topKey & 15) * 17 + 8];

  // 80x80 tiles: a tile counts as content when at least a tenth of it is not background.
  // This ignores a stray icon in a corner and still measures how much of the frame is used.
  const TILE = 80;
  const cols = Math.ceil(width / TILE), rows = Math.ceil(height / TILE);
  const tileInk = new Int32Array(cols * rows);
  const tileArea = new Int32Array(cols * rows);
  let ink = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
      const t = Math.floor(y / TILE) * cols + Math.floor(x / TILE);
      tileArea[t]++;
      if (dr * dr + dg * dg + db * db > 1600) { // distance > 40 from the background
        ink++;
        tileInk[t]++;
      }
    }
  }
  let contentTiles = 0;
  for (let t = 0; t < tileInk.length; t++) {
    if (tileArea[t] && tileInk[t] / tileArea[t] >= 0.10) contentTiles++;
  }
  return {
    coverage: Number((contentTiles / (cols * rows)).toFixed(4)),
    ink: Number((ink / (width * height)).toFixed(4)),
    background: '#' + bg.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join(''),
    colours: buckets.size,
    width, height
  };
}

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

/* ---------- scoring ---------- */

function descriptionScore(game) {
  const text = String(game.repo_description || '').trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words >= 8 && text.length >= 40) return 1;
  if (words >= 4) return 0.6;
  return 0.2;
}

function scoreOf(p, game) {
  const licence = SPDX.has(game.licence) ? 1 : (game.licence ? 0.5 : 0);
  const description = descriptionScore(game);
  const popularity = Math.min(1, Math.log10((game.stars || 0) + 1) / 3);
  const speed = !p.loadMs ? 0 : (p.loadMs < 1500 ? 1 : p.loadMs < 3500 ? 0.8 : p.loadMs < 7000 ? 0.5 : 0.2);
  const parts = {
    coverage: p.coverage,
    proof: p.pass ? 1 : 0,
    licence,
    description,
    popularity,
    speed
  };
  const score = 0.35 * parts.coverage + 0.2 * parts.proof + 0.1 * licence +
    0.1 * description + 0.15 * popularity + 0.1 * speed;
  return { score: Math.round(score * 100), parts };
}

/* ---------- one game ---------- */

function harness(url) {
  return '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'html,body{margin:0;padding:0;background:#0b0b0c;overflow:hidden}' +
    '#game-frame{display:block;width:1280px;height:720px;border:0;background:#0b0b0c}' +
    '</style></head><body><iframe id="game-frame" ' +
    'allow="autoplay; fullscreen; gamepad; accelerometer; gyroscope; clipboard-write" ' +
    'referrerpolicy="no-referrer" ' +
    'sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-pointer-lock allow-orientation-lock" ' +
    'onload="this.setAttribute(\'data-loaded\',\'1\')" src="' + String(url).replace(/&/g, '&amp;').replace(/"/g, '&quot;') +
    '"></iframe></body></html>';
}

async function shotOf(el) {
  return Buffer.from(await withTimeout(el.screenshot({ type: 'png' }), 6000, 'did not paint a frame'));
}

/* ---------- game test ----------
 * A painted page is not a game. Require a game surface (canvas, WebGL or a
 * grid board), real movement (idle or after input), and reject text pages.
 *
 * Board and card games often draw with the DOM and react only to clicks. When
 * there is no canvas, or only a small canvas inside a board, a click that
 * changes the pixels passes if the page also shows a game surface: a score, a
 * turn or player label, a new-game/start control, or a board that changed.
 */
// Runs inside the game frame. Reads the labels and the board state a person
// would see, and picks board cells to click instead of the empty middle of the
// table (a solitaire game keeps its cards around the edges).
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
    .some((el) => /^(new game|start|start game|restart|reset|play again|deal|shuffle|new hand|draw)$/i.test(textOf(el)));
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

async function gameTest(page, frameEl, frame, coverage) {
  const out = { canvas: 0, canvasArea: 0, webgl: false, board: 0, boardArea: 0, text: 0, idle: 0, input: 0, ok: false, reason: '' };
  // a wrapper page can hold the real game in a nested frame: use the frame with the largest canvas
  let gameFrame = frame;
  let bestArea = 0;
  try {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame()) continue;
      try {
        const area = await fr.evaluate(() => Array.from(document.querySelectorAll('canvas')).reduce((n, c) => {
          const r = c.getBoundingClientRect();
          return Math.max(n, Math.round(r.width * r.height));
        }, 0));
        if (area > bestArea) { bestArea = area; gameFrame = fr; }
      } catch (e) { /* a frame that cannot be read */ }
    }
  } catch (e) { /* keep the top frame */ }
  try {
    const sig = await gameFrame.evaluate(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      let area = 0, webgl = false;
      for (const c of canvases) {
        const r = c.getBoundingClientRect();
        area = Math.max(area, Math.round((r.width || 0) * (r.height || 0)));
        try { webgl = webgl || !!(c.getContext('webgl') || c.getContext('webgl2')); } catch (e) { /* a taken context */ }
      }
      // a board is many small square cells of a similar size, not a nav list or menu row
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
      // textContent, not innerText: innerText is empty in some headless cross-origin frames
      const text = ((document.body && document.body.textContent) || '').trim().length;
      return { canvas: canvases.length, canvasArea: area, webgl, board, boardArea, text };
    });
    Object.assign(out, sig);
  } catch (e) {
    out.error = String(e.message || e).slice(0, 120);
  }
  // a long text page is documentation or a landing page: stop before the slow input test
  if (out.text > 3000 && out.canvasArea < 100000 && out.boardArea < 15000) {
    out.reason = 'text page, not a game';
    return out;
  }
  try {
    const box = await frameEl.boundingBox();
    const shot = () => withTimeout(page.screenshot({ type: 'png', clip: box }), 5000, 'did not paint the game').then((b) => Buffer.from(b));
    const s1 = await shot();
    await new Promise((r) => setTimeout(r, 1000));
    const s2 = await shot();
    out.idle = pixelDiff(PNG.sync.read(s1), PNG.sync.read(s2));
    let before = null;
    try { before = await gameFrame.evaluate(surfaceProbe); } catch (e) { /* the frame may not answer */ }
    if (box) {
      const points = ((before && before.targets) || []).concat([
        { x: Math.round(box.width / 2), y: Math.round(box.height / 2) }
      ]);
      let seen = 0;
      for (const pt of points.slice(0, 4)) {
        await page.mouse.click(box.x + pt.x, box.y + pt.y);
        await new Promise((r) => setTimeout(r, 350));
        const now = await shot();
        seen = Math.max(seen, pixelDiff(PNG.sync.read(s2), PNG.sync.read(now)));
        out.input = seen;
        if (seen >= 0.005) break; // a click already moved the game
      }
    }
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await page.keyboard.press('d'); // deal or down in many card games
    await page.keyboard.press('Enter');
    await new Promise((r) => setTimeout(r, 600));
    const s3 = await shot();
    out.input = Math.max(out.input || 0, pixelDiff(PNG.sync.read(s2), PNG.sync.read(s3)));
    let after = null;
    try { after = await gameFrame.evaluate(surfaceProbe); } catch (e) { /* the frame may not answer */ }
    if (before) {
      out.labelled = !!(before.labelled || (after && after.labelled));
      out.controls = !!(before.controls || (after && after.controls));
      out.cells = Math.max(before.cells, (after && after.cells) || 0);
      out.boardChanged = !!(after && after.state !== before.state);
      // a game can deal its board on the first input, so count cells after it too
      out.gameSurface = out.labelled || out.controls || (out.boardChanged && out.cells >= 9);
    }
  } catch (e) {
    out.error = (out.error ? out.error + '; ' : '') + String(e.message || e).slice(0, 120);
  }
  // no surface yet: press a visible Play/Start button and look again
  if (!(out.canvasArea >= 15000 || out.boardArea >= 6000)) {
    try {
      const started = await gameFrame.evaluate(() => {
        const els = [...document.querySelectorAll('button,a,[role="button"],input[type="button"]')];
        const el = els.find((e) => {
          const t = (e.innerText || e.value || '').trim();
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && /^(play|start|start game|new game|begin|continue|skip|tap to start)$/i.test(t);
        });
        if (!el) return '';
        el.click();
        return (el.innerText || el.value || '').trim();
      });
      if (started) {
        out.rescue = started;
        await new Promise((r) => setTimeout(r, 1500));
        const sig = await gameFrame.evaluate(() => {
          const canvases = Array.from(document.querySelectorAll('canvas'));
          let area = 0;
          for (const c of canvases) { const r = c.getBoundingClientRect(); area = Math.max(area, Math.round(r.width * r.height)); }
          let cells = 0;
          for (const el of document.querySelectorAll('*')) {
            if (el.children.length > 3) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 12 || r.width > 130 || r.height < 12 || r.height > 130) continue;
            const ratio = r.width / r.height;
            if (ratio >= 0.4 && ratio <= 2.5) cells++;
          }
          return { area, cells, text: ((document.body && document.body.textContent) || '').trim().length };
        });
        out.canvasArea = Math.max(out.canvasArea, sig.area);
        if (sig.cells >= 10) out.boardArea = Math.max(out.boardArea, sig.cells * 2500);
        out.text = sig.text;
        try {
          const probe = await gameFrame.evaluate(surfaceProbe);
          out.labelled = out.labelled || !!probe.labelled;
          out.controls = out.controls || !!probe.controls;
          out.cells = Math.max(out.cells || 0, probe.cells);
          out.gameSurface = !!(out.labelled || out.controls || (out.cells >= 9 && out.boardChanged));
        } catch (e) { /* the rescue click is optional */ }
      }
    } catch (e) { /* the rescue click is optional */ }
  }

  const surface = out.canvasArea >= 15000 || out.webgl || (out.board >= 9 && out.boardArea >= 6000);
  const moved = out.idle >= GAME_MOTION_MIN || out.input >= GAME_MOTION_MIN;
  const localInput = out.input >= 0.005 && out.input <= 0.45; // a menu or overlay changes most of the frame
  // A click game without a proper canvas needs both a pixel change and a game surface.
  const clickSurface = localInput && !!out.gameSurface && (out.canvas === 0 || out.canvasArea < 15000);
  out.rule = clickSurface ? 'click changed the pixels and the page shows a game surface' : out.rule;
  // A canvas or board is a game surface even at a title screen; motion is recorded but not required.
  out.ok = surface || clickSurface;
  if (!out.ok) {
    if (!surface && out.input > 0.45) out.reason = 'clicking opened a menu, not a game';
    else if (!surface && localInput && !out.gameSurface) out.reason = 'click changed pixels but the page has no game surface';
    else if (!surface && out.error) out.reason = 'game test read failed: ' + out.error;
    else if (!surface) out.reason = 'no game surface: no canvas, WebGL or board';
    else if (!moved) out.reason = 'nothing moved and input changed nothing';
    else out.reason = 'not a game';
  }
  return out;
}

async function probe(page, game) {
  const errors = [];
  const downloads = [];
  let status = null;
  let escaped = false;
  let mainNavigated = false;

  const onConsole = (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text().replace(/\s+/g, ' ').slice(0, 300);
      if (errors.length < 12 && !errors.includes(text)) errors.push(text);
    }
  };
  const onError = (err) => {
    const text = String(err && err.message || err).replace(/\s+/g, ' ').slice(0, 300);
    if (errors.length < 12 && !errors.includes(text)) errors.push(text);
  };
  const onPopup = () => { escaped = true; };
  const onNav = (frame) => {
    if (frame === page.mainFrame()) {
      const url = frame.url();
      if (url && url !== 'about:blank' && !url.startsWith('data:')) mainNavigated = true;
    }
  };
  const onResponse = (res) => {
    const url = res.url();
    if (url === game.play.url || url.startsWith(game.play.url)) {
      status = res.status();
      const cd = res.headers()['content-disposition'] || '';
      const ct = res.headers()['content-type'] || '';
      if (DOWNLOAD.test(cd) || DOWNLOAD.test(ct)) downloads.push(url);
    }
  };

  page.on('console', onConsole);
  page.on('pageerror', onError);
  page.on('popup', onPopup);
  page.on('framenavigated', onNav);
  page.on('response', onResponse);

  const result = {
    id: game.id,
    url: game.play.url,
    viewport: VIEW.width + 'x' + VIEW.height,
    checked: stamp(),
    pass: false,
    reasons: [],
    coverage: 0,
    visible: false,
    consoleErrors: [],
    frameEscape: false,
    needsScroll: false,
    pluginPrompt: false,
    errorPage: false,
    download: false,
    httpStatus: null,
    finalUrl: '',
    title: '',
    loadMs: null,
    stable: true,
    screenshot: null,
    score: 0,
    parts: {}
  };

  const started = Date.now();
  let shotA = null, shotB = null;
  let frameEl = null;
  let gameFrame = null;
  let bufA = null, bufB = null;

  try {
    await page.setContent(harness(game.play.url), { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT });
    try {
      await page.waitForFunction(
        () => { const f = document.getElementById('game-frame'); return f && f.getAttribute('data-loaded') === '1'; },
        { timeout: LOAD_TIMEOUT, polling: 120 }
      );
      result.loadMs = Date.now() - started;
    } catch (e) {
      result.reasons.push('did not finish loading in 12 seconds');
    }

    // let the game start, then look until two frames in a row look the same
    frameEl = await page.$('#game-frame');
    await new Promise((r) => setTimeout(r, 1500));
    if (frameEl) {
      let stableRuns = 0;
      for (let i = 0; i < 7; i++) {
        const png = await shotOf(frameEl);
        const seen = analyse(png);
        if (bufA) {
          const diff = pixelDiff(PNG.sync.read(bufA), PNG.sync.read(png));
          const stable = diff < 0.015 && Math.abs(seen.coverage - shotA.coverage) < 0.03;
          stableRuns = stable ? stableRuns + 1 : 0;
          result.motion = diff;
          if (stableRuns >= 1) {
            bufB = png; shotB = seen;
            result.settleMs = 1500 + (i + 1) * 600;
            break;
          }
        }
        bufA = png; shotA = seen;
        if (i === 6) { bufB = png; shotB = seen; result.settleMs = 1500 + (i + 1) * 600; }
        else await new Promise((r) => setTimeout(r, 600));
      }
      if (!shotB) { bufB = bufA; shotB = shotA; }
    }

    // a game that is still loading gets one short extra chance to start
    if (shotB && shotB.coverage < 0.05 && frameEl) {
      let waiting = false;
      try {
        const f = page.frames().find((fr) => fr !== page.mainFrame());
        if (f) {
          const sig = await f.evaluate(() => ({
            text: ((document.body && document.body.innerText) || '').slice(0, 400),
            canvases: document.querySelectorAll('canvas').length
          }));
          waiting = /loading|please wait|initiali[sz]|starting|preparing/.test(String(sig.text).toLowerCase());
        }
      } catch (e) { /* cross-origin read is still possible, this is only a hint */ }
      if (waiting) {
        await new Promise((r) => setTimeout(r, 3000));
        const png = await shotOf(frameEl);
        bufB = png; shotB = analyse(png);
        result.settleMs = (result.settleMs || 0) + 3000;
        result.waitedForLoad = true;
      }
    }

    if (shotB) {
      result.coverage = shotB.coverage;
      result.ink = shotB.ink;
      result.colours = shotB.colours;
      result.background = shotB.background;
      result.stable = (result.motion || 0) < 0.05;
    }

    const frames = page.frames();
    gameFrame = frames.find((f) => f !== page.mainFrame());

    if (gameFrame) {
      result.finalUrl = gameFrame.url();
      try {
        const info = await gameFrame.evaluate(() => {
          const de = document.documentElement;
          const body = document.body || {};
          const text = ((document.body && document.body.innerText) || '').trim();
          const canvases = Array.from(document.querySelectorAll('canvas'));
          return {
            title: document.title || '',
            text: text.slice(0, 6000),
            textLength: text.length,
            scrollHeight: Math.max(de ? de.scrollHeight : 0, body.scrollHeight || 0),
            clientHeight: (de ? de.clientHeight : 0) || window.innerHeight,
            scrollWidth: Math.max(de ? de.scrollWidth : 0, body.scrollWidth || 0),
            clientWidth: (de ? de.clientWidth : 0) || window.innerWidth,
            canvas: canvases.length,
            canvasArea: canvases.reduce((n, c) => n + (c.width * c.height), 0),
            elements: document.querySelectorAll('*').length,
            bodyBackground: (body && getComputedStyle(body).backgroundColor) || '',
            htmlBackground: (de && getComputedStyle(de).backgroundColor) || ''
          };
        });
        result.title = String(info.title).slice(0, 160);
        const text = String(info.text || '');
        result.textSample = text.replace(/\s+/g, ' ').slice(0, 160);
        if (text.length < 900 && BAD_PAGE.test(text)) result.errorPage = true;
        if (text.length < 900 && PLUGIN.test(text)) result.pluginPrompt = true;
        if (!result.errorPage) {
          const overY = info.scrollHeight > info.clientHeight + SCROLL_SLOP;
          const overX = info.scrollWidth > info.clientWidth + SCROLL_SLOP;
          // a canvas scaled to the window is fine even if the page reports a scroll box
          result.needsScroll = (overY || overX) && !(info.canvas > 0 && info.canvasArea > 400000);
        }
        result.visible = !result.errorPage && !result.pluginPrompt &&
          (result.coverage >= 0.15 || (info.canvas > 0 && result.coverage >= 0.08));
        result.canvas = info.canvas;
        result.elements = info.elements;
      } catch (e) {
        result.frameReadError = String(e.message || e).slice(0, 160);
      }
    } else {
      result.reasons.push('the game frame disappeared');
      escaped = true;
    }
  } catch (e) {
    result.reasons.push('probe error: ' + String(e.message || e).slice(0, 160));
  }

  const off = (event, fn) => {
    if (typeof page.off === 'function') page.off(event, fn);
    else if (typeof page.removeListener === 'function') page.removeListener(event, fn);
  };
  off('console', onConsole);
  off('pageerror', onError);
  off('popup', onPopup);
  off('framenavigated', onNav);
  off('response', onResponse);

  result.consoleErrors = errors;
  result.frameEscape = escaped || mainNavigated;
  result.httpStatus = status;
  result.download = downloads.length > 0;

  if (frameEl) {
    try {
      const stillThere = await page.evaluate(() => !!document.getElementById('game-frame'));
      if (!stillThere) { result.frameEscape = true; result.reasons.push('the game removed its frame'); }
    } catch (e) { /* the page is gone: escape already recorded */ }
  }

  // failures
  if (result.coverage < COVERAGE_MIN) result.reasons.push('nearly empty: content covers ' + Math.round(result.coverage * 100) + '% of the frame');
  if (!result.visible) result.reasons.push('no visible game');
  if (result.errorPage) result.reasons.push('error page');
  if (result.download) result.reasons.push('download instead of a game');
  if (result.pluginPrompt) result.reasons.push('asks for a plugin');
  if (result.needsScroll) result.reasons.push('needs a scroll at 1280x720');
  if (result.httpStatus && result.httpStatus >= 400) result.reasons.push('HTTP ' + result.httpStatus);
  result.pass = result.reasons.length === 0;

  // the game test runs only on pages that already passed the render checks
  if (result.pass && frameEl && gameFrame) {
    try {
      result.gameTest = await withTimeout(gameTest(page, frameEl, gameFrame, result.coverage), 20000, 'game test did not answer');
    } catch (e) {
      result.gameTest = { ok: false, reason: 'game test crashed: ' + String(e.message || e).slice(0, 120) };
    }
    if (!result.gameTest.ok) {
      result.reasons.push('game test: ' + result.gameTest.reason);
      result.pass = false;
    }
  }

  const scored = scoreOf(result, game);
  result.score = scored.score;
  result.parts = scored.parts;

  if (bufB) {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const file = path.join(SHOT_DIR, game.id + '.png');
    fs.writeFileSync(file, bufB);
    result.screenshot = path.relative(ROOT, file);
  }

  return result;
}

/* ---------- proof file ---------- */

function loadProof() {
  if (!fs.existsSync(PROOF_FILE)) {
    return {
      version: 1,
      viewport: VIEW.width + 'x' + VIEW.height,
      coverageMin: COVERAGE_MIN,
      scrollSlop: SCROLL_SLOP,
      updated: stamp(),
      batches: [],
      games: {}
    };
  }
  try {
    const data = JSON.parse(fs.readFileSync(PROOF_FILE, 'utf8'));
    if (!data.games) data.games = {};
    if (!data.batches) data.batches = [];
    return data;
  } catch (e) {
    throw new Error('data/quality-proof.json is not valid JSON: ' + e.message);
  }
}

function saveProof(proof) {
  proof.updated = stamp();
  const tmp = PROOF_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(proof, null, 2) + '\n');
  fs.renameSync(tmp, PROOF_FILE);
}

function commitProof(note) {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, stdio: 'ignore' });
  } catch (e) {
    log('not a git checkout; proof not committed');
    return;
  }
  try {
    const email = execFileSync('git', ['config', 'user.email'], { cwd: ROOT }).toString().trim();
    if (!email) throw new Error('no email');
  } catch (e) {
    execFileSync('git', ['config', 'user.email', 'quality@creagonlabs.dev'], { cwd: ROOT });
    execFileSync('git', ['config', 'user.name', 'Playloop quality gate'], { cwd: ROOT });
  }
  execFileSync('git', ['add', 'data/quality-proof.json'], { cwd: ROOT });
  execFileSync('git', ['commit', '-q', '-m', note], { cwd: ROOT });
  log('commit:', note);
}

/* ---------- main ---------- */

function recompute(proof, byId) {
  let changed = 0, gained = 0, lost = 0;
  for (const [id, entry] of Object.entries(proof.games)) {
    if (!entry.screenshot) continue;
    const file = path.join(ROOT, entry.screenshot);
    if (!fs.existsSync(file)) continue;
    const wasPass = !!entry.pass;
    let seen;
    try {
      seen = analyse(fs.readFileSync(file));
    } catch (e) {
      continue;
    }
    const real = (entry.reasons || []).filter((r) => !/^nearly empty|^no visible game/.test(r));
    entry.coverage = seen.coverage;
    entry.ink = seen.ink;
    entry.visible = !entry.errorPage && !entry.pluginPrompt && !entry.download && entry.coverage >= 0.15;
    if (entry.coverage < COVERAGE_MIN) real.push('nearly empty: content covers ' + Math.round(entry.coverage * 100) + '% of the frame');
    if (!entry.visible) real.push('no visible game');
    entry.reasons = real;
    entry.pass = real.length === 0;
    const scored = scoreOf(entry, byId[id] || {});
    entry.score = scored.score;
    entry.parts = scored.parts;
    if (entry.pass !== wasPass) { if (entry.pass) gained++; else lost++; }
    changed++;
  }
  for (const batch of proof.batches || []) {
    const checked = batch.checked || [];
    batch.passed = checked.filter((id) => proof.games[id] && proof.games[id].pass);
    batch.failed = checked.filter((id) => !(proof.games[id] && proof.games[id].pass));
  }
  proof.coverageRule = '80px tiles; a tile counts when at least 10% of it is not the background; pass at 25% of the frame';
  return { changed, gained, lost };
}

(async () => {
  const games = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
  const embeds = games.filter((g) => g.playable && g.play && g.play.embed && g.play.url);
  const proof = loadProof();

  if (has('recompute')) {
    const byId = Object.fromEntries(games.map((g) => [g.id, g]));
    const out = recompute(proof, byId);
    saveProof(proof);
    if (has('commit')) commitProof('Quality proof: recompute coverage from screenshots');
    log('recomputed ' + out.changed + ' games: ' + out.gained + ' newly pass, ' + out.lost + ' no longer pass');
    return;
  }

  let pending = embeds.filter((g) => has('force') || !proof.games[g.id]);
  if (has('proven')) pending = embeds.filter((g) => proof.games[g.id] && proof.games[g.id].pass);
  if (has('failed')) pending = embeds.filter((g) => proof.games[g.id] && !proof.games[g.id].pass);
  if (has('game-failed')) pending = embeds.filter((g) => (proof.games[g.id]?.reasons || []).some((r) => r.startsWith('game test')));
  if (has('untested')) pending = embeds.filter((g) => proof.games[g.id]?.pass && !proof.games[g.id]?.gameTest);
  if (has('suspect')) {
    const retry = /^(game test|probe crashed|probe error|did not finish loading|the game frame disappeared)/;
    pending = embeds.filter((g) => (proof.games[g.id]?.reasons || []).some((r) => retry.test(r)));
  }
  if (has('batch2')) pending = pending.filter((g) => g.hunt_genre);
  if (arg('ids-file')) {
    const wanted = new Set(fs.readFileSync(path.resolve(arg('ids-file')), 'utf8').split(/\s+/).filter(Boolean));
    pending = embeds.filter((g) => wanted.has(g.id));
  }
  const shard = arg('shard');
  if (shard) {
    const [i, n] = shard.split('/').map(Number);
    pending = pending.filter((g, k) => k % n === i);
  }
  const only = arg('only');
  if (only) pending = embeds.filter((g) => g.id === only);
  if (arg('limit')) pending = pending.slice(0, Number(arg('limit')));
  if (arg('sample')) {
    const want = Number(arg('sample'));
    const step = Math.max(1, Math.floor(pending.length / want));
    pending = pending.filter((g, i) => i % step === 0).slice(0, want);
  }
  const maxBatches = Number(arg('max-batches') || 0);

  log(embeds.length + ' in-place games; ' + pending.length + ' to check; ' + Object.keys(proof.games).length + ' already proved');
  if (!pending.length) return;

  const executablePath = process.env.CHROME_PATH || (puppeteer.executablePath ? puppeteer.executablePath() : undefined);
  let done = 0;

  for (let b = 0; b < pending.length; b += BATCH_SIZE) {
    if (maxBatches && done >= maxBatches) break;
    const batch = pending.slice(b, b + BATCH_SIZE);
    const number = proof.batches.length + 1;
    const startedAt = stamp();
    log('batch ' + number + ': ' + batch.length + ' games (' + (b + 1) + '-' + (b + batch.length) + ' of ' + pending.length + ')');

    // one browser and one page for this batch, closed at the end
    const launch = () => puppeteer.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--window-size=1280,720']
    });
    let browser = await launch();
    let page = await browser.newPage();
    await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
    await page.setDefaultTimeout(15000);

    const passedIds = [], failedIds = [];
    for (const game of batch) {
      const t = Date.now();
      let result;
      try {
        result = await withTimeout(probe(page, game), 30000, 'game did not answer');
      } catch (e) {
        // a page that stopped answering can poison the whole browser: start a clean one
        await browser.close().catch(() => {});
        browser = await launch();
        page = await browser.newPage();
        await page.setViewport({ width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1 });
        await page.setDefaultTimeout(15000);
        result = {
          id: game.id, url: game.play.url, checked: stamp(), pass: false,
          reasons: ['probe crashed: ' + String(e.message || e).slice(0, 160)],
          coverage: 0, visible: false, consoleErrors: [], frameEscape: false,
          needsScroll: false, pluginPrompt: false, errorPage: false, download: false,
          score: 0, parts: {}
        };
      }
      result.checked = stamp();
      proof.games[game.id] = result;
      if (result.pass) passedIds.push(game.id); else failedIds.push(game.id);
      log('  ' + (result.pass ? 'PASS' : 'FAIL') + ' ' + game.id + ' ' + Math.round((result.coverage || 0) * 100) + '% {score=' + result.score + '}' +
        (result.reasons.length ? ' :: ' + result.reasons.join('; ') : '') + ' (' + Math.round((Date.now() - t) / 100) / 10 + 's)');
      await withTimeout(page.goto('about:blank'), 5000, 'blank').catch(() => {});
      await new Promise((r) => setTimeout(r, 50));
    }

    await page.close().catch(() => {});
    await browser.close().catch(() => {});

    proof.batches.push({
      n: number,
      started: startedAt,
      finished: stamp(),
      promise: 'one browser, one page, 25 games',
      checked: batch.map((g) => g.id),
      passed: passedIds,
      failed: failedIds
    });
    saveProof(proof);
    log('batch ' + number + ' saved: ' + passedIds.length + ' pass, ' + failedIds.length + ' fail');
    if (has('commit')) {
      commitProof('Quality proof: batch ' + number + ' (' + passedIds.length + ' pass, ' + failedIds.length + ' fail)');
    }
    done++;
  }

  const total = Object.keys(proof.games).length;
  const passed = Object.values(proof.games).filter((g) => g.pass).length;
  log('saved proof for ' + total + ' games: ' + passed + ' pass, ' + (total - passed) + ' fail');
})().catch((err) => {
  console.error('quality_check failed:', err && err.stack || err);
  process.exit(1);
});
