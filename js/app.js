/* Playloop: the site is playable in place.
   Theme, command palette, random game, favourites, recent plays, copy, filters. */
(function () {
  'use strict';

  var root = document.documentElement;
  var BASE = document.body.getAttribute('data-root') || '';
  var GENRE_LABEL = {
    platformer: 'Platformer', puzzle: 'Puzzle', shooter: 'Shooter', roguelike: 'Roguelike',
    strategy: 'Strategy', rpg: 'Adventure & RPG', racing: 'Racing', arcade: 'Arcade',
    sports: 'Sports', sandbox: 'Sandbox', horror: 'Horror & survival', sim: 'Simulation',
    other: 'Everything else'
  };
  var PLATFORM_LABEL = { html5: 'HTML5', godot: 'Godot', unity: 'Unity WebGL', pygame: 'pygame', love2d: 'LÖVE', wasm: 'WebAssembly', other: 'Other' };
  var PLATFORM_LONG = {
    html5: 'HTML5 and JavaScript', godot: 'Godot, with a web export',
    unity: 'Unity, with a WebGL build', pygame: 'pygame (Python)',
    love2d: 'LÖVE, with a web build', wasm: 'WebAssembly', other: 'other languages'
  };
  var SAVED_KEY = 'playloop-saved';
  var RECENT_KEY = 'playloop-recent';

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function stars(n) {
    return n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'k' : String(n);
  }

  function oneLine(game) {
    var author = game.author || game.repo.split('/')[0];
    var platform = PLATFORM_LONG[game.platform] || 'an open stack';
    if (game.genre === 'other') return game.name + ' is a game from ' + author + ', built in ' + platform + '.';
    return game.name + ' is a ' + (GENRE_LABEL[game.genre] || 'Game').toLowerCase() + ' from ' + author + ', built in ' + platform + '.';
  }

  function store(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { return []; }
  }

  /* ---------------- filter dropdowns ---------------- */

  function closeAllDropdowns() {
    Array.prototype.forEach.call(document.querySelectorAll('.filter-list'), function (list) {
      if (list.hidden) return;
      list.hidden = true;
      var btn = document.getElementById(list.id.replace(/-list$/, ''));
      if (btn) {
        btn.setAttribute('aria-expanded', 'false');
        btn.removeAttribute('aria-activedescendant');
      }
      Array.prototype.forEach.call(list.querySelectorAll('[data-active]'), function (opt) {
        opt.removeAttribute('data-active');
      });
    });
  }

  function makeDropdown(btn, list, onChange) {
    if (!btn || !list) return null;
    var options = Array.prototype.slice.call(list.querySelectorAll('[role="option"]'));
    var nameEl = btn.querySelector('.filter-name');
    var valueEl = btn.querySelector('.filter-value');
    var current = btn.getAttribute('data-value') || '';
    var active = 0;

    function labelOf(value) {
      for (var i = 0; i < options.length; i++) {
        if (options[i].getAttribute('data-value') === value) return options[i].textContent.trim();
      }
      return value || '';
    }

    function paint() {
      if (valueEl) valueEl.textContent = labelOf(current);
      btn.setAttribute('aria-label', (nameEl ? nameEl.textContent : 'Filter') + ': ' + labelOf(current));
      options.forEach(function (opt) {
        opt.setAttribute('aria-selected', opt.getAttribute('data-value') === current ? 'true' : 'false');
      });
    }

    function markActive() {
      options.forEach(function (opt, i) {
        if (i === active) opt.setAttribute('data-active', 'true');
        else opt.removeAttribute('data-active');
      });
      var opt = options[active];
      if (opt) {
        list.setAttribute('aria-activedescendant', opt.id);
        btn.setAttribute('aria-activedescendant', opt.id);
        try { opt.scrollIntoView({ block: 'nearest' }); } catch (e) { /* older browsers */ }
      }
    }

    function place() {
      list.style.left = '';
      list.style.right = '';
      list.style.top = '';
      list.style.bottom = '';
      var pad = 12;
      var r = list.getBoundingClientRect();
      if (r.right > window.innerWidth - pad) {
        list.style.left = 'auto';
        list.style.right = '0';
        r = list.getBoundingClientRect();
      }
      if (r.left < pad) {
        list.style.left = '0';
        list.style.right = 'auto';
        r = list.getBoundingClientRect();
      }
      if (r.bottom > window.innerHeight - pad && r.top > window.innerHeight / 2) {
        list.style.top = 'auto';
        list.style.bottom = 'calc(100% + 6px)';
      }
    }

    function open() {
      closeAllDropdowns();
      list.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      active = 0;
      for (var i = 0; i < options.length; i++) {
        if (options[i].getAttribute('data-value') === current) active = i;
      }
      markActive();
      place();
      list.focus();
    }

    function close(back) {
      if (list.hidden) return;
      list.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      btn.removeAttribute('aria-activedescendant');
      Array.prototype.forEach.call(options, function (opt) { opt.removeAttribute('data-active'); });
      if (back) btn.focus();
    }

    function pick(value) {
      current = value;
      paint();
      close(true);
      if (onChange) onChange();
    }

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (list.hidden) open(); else close(true);
    });

    options.forEach(function (opt) {
      opt.addEventListener('mousedown', function (e) { e.preventDefault(); });
      opt.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        pick(opt.getAttribute('data-value'));
      });
    });

    list.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, options.length - 1); markActive(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); markActive(); }
      else if (e.key === 'Home') { e.preventDefault(); active = 0; markActive(); }
      else if (e.key === 'End') { e.preventDefault(); active = options.length - 1; markActive(); }
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        if (options[active]) pick(options[active].getAttribute('data-value'));
      } else if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'Tab') { close(false); }
    });

    document.addEventListener('mousedown', function (e) {
      if (list.hidden) return;
      if (list.contains(e.target) || btn.contains(e.target)) return;
      close(false);
    });

    window.addEventListener('resize', function () { close(false); });

    paint();
    return {
      get: function () { return current; },
      set: function (value, silent) {
        current = value;
        paint();
        if (!silent && onChange) onChange();
      }
    };
  }

  /* ---------------- theme ---------------- */

  var themeBtn = document.getElementById('theme-toggle');
  var themeLabel = document.getElementById('theme-label');
  var themeIcon = document.getElementById('theme-icon');
  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>';

  function applyTheme(theme, save) {
    root.setAttribute('data-theme', theme);
    if (save) {
      try { localStorage.setItem('playloop-theme', theme); } catch (e) { /* private mode */ }
    }
    var light = theme === 'light';
    if (themeLabel) themeLabel.textContent = light ? 'Dark' : 'Light';
    if (themeIcon) themeIcon.innerHTML = light ? MOON : SUN;
    if (themeBtn) {
      themeBtn.setAttribute('aria-pressed', light ? 'true' : 'false');
      themeBtn.setAttribute('aria-label', light ? 'Switch to dark theme' : 'Switch to light theme');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', light ? '#FAFAFA' : '#0B0B0C');
  }

  applyTheme(root.getAttribute('data-theme') === 'light' ? 'light' : 'dark', false);
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next, true);
      toast(next === 'light' ? 'Light theme' : 'Dark theme');
    });
  }

  /* ---------------- toast ---------------- */

  var toastHost = document.getElementById('toasts');
  function toast(message) {
    if (!toastHost) return;
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    toastHost.appendChild(el);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { el.remove(); }, 320);
    }, 2200);
  }

  /* ---------------- copy ---------------- */

  function fallback(text, done) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) { /* nothing else to try */ }
    area.remove();
    done();
  }

  function copyText(text, message) {
    function done() { toast(message); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
    } else {
      fallback(text, done);
    }
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function (btn) {
    btn.addEventListener('click', function () {
      var block = btn.closest('.code');
      var pre = block ? block.querySelector('pre') : null;
      if (pre) copyText(pre.textContent, 'Embed code copied');
    });
  });

  /* ---------------- search clear ---------------- */

  Array.prototype.forEach.call(document.querySelectorAll('form.search'), function (form) {
    var input = form.querySelector('input[name="q"]');
    var clear = form.querySelector('[data-search-clear]');
    if (!input || !clear) return;
    function sync() { clear.hidden = !input.value; }
    input.addEventListener('input', sync);
    clear.addEventListener('click', function () {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
    sync();
  });

  /* ---------------- game data ---------------- */

  var gamesPromise = null;
  var gamesCache = null;
  function loadGames() {
    if (!gamesPromise) {
      gamesPromise = fetch(BASE + 'data/games.json')
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (data) { gamesCache = data; return data; });
    }
    return gamesPromise;
  }

  /* ---------------- favourites ---------------- */

  function savedIds() {
    if (window.Playloop && Playloop.savedIds) return Playloop.savedIds();
    return read(SAVED_KEY);
  }

  function isSaved(id) { return savedIds().indexOf(id) !== -1; }

  function syncSaveButtons() {
    var saved = savedIds();
    Array.prototype.forEach.call(document.querySelectorAll('[data-save]'), function (btn) {
      var on = saved.indexOf(btn.getAttribute('data-save')) !== -1;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (btn.classList.contains('save-line')) {
        var label = btn.querySelector('span');
        if (label) label.textContent = on ? 'Saved' : 'Save';
        btn.setAttribute('aria-label', on ? 'Remove from saved games' : 'Save this game');
      } else {
        btn.setAttribute('aria-label', on ? 'Remove from saved games' : 'Save this game');
      }
    });
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('[data-save]') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    var id = btn.getAttribute('data-save');
    if (window.Playloop && Playloop.toggleSave) { Playloop.toggleSave(id); return; }
    var saved = savedIds();
    var at = saved.indexOf(id);
    if (at === -1) {
      saved.unshift(id);
      toast('Saved. Find it under Saved.');
    } else {
      saved.splice(at, 1);
      toast('Removed from saved.');
    }
    store(SAVED_KEY, saved);
    syncSaveButtons();
    document.dispatchEvent(new CustomEvent('playloop:saved'));
  });

  /* ---------------- recent plays ---------------- */

  function recordRecent(id) {
    var list = read(RECENT_KEY).filter(function (x) { return x !== id; });
    list.unshift(id);
    store(RECENT_KEY, list.slice(0, 8));
  }

  /* ---------------- cards ---------------- */

  function card(game, base) {
    var genre = game.genre === 'other' ? 'Other' : (GENRE_LABEL[game.genre] || 'Game');
    var minutes = game.minutes || 10;
    var players = game.players || 1;
    var author = game.author || game.repo.split('/')[0];
    var where = game.playable
      ? '<span class="badge ok here"><span class="dot"></span>Play here</span>'
      : '<span class="badge off here"><span class="dot"></span>Plays off site</span>';
    return '<article class="card">' +
      '<div class="shot" aria-hidden="true">' + cover(game) +
      '<span class="badge">' + esc(game.licence) + '</span>' +
      where +
      '<button class="star" type="button" data-save="' + esc(game.id) + '" aria-pressed="false" aria-label="Save this game">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.7l5.8-.8z"/></svg></button>' +
      '</div>' +
      '<div class="body"><h3><a href="' + (base || '') + 'games/' + esc(game.id) + '.html">' + esc(game.name) + '</a></h3>' +
      '<p class="one-line">' + esc(oneLine(game)) + '</p>' +
      '<div class="by"><span>' + esc(author) + '</span><span aria-hidden="true">·</span><span>' + minutes + ' min</span>' +
      '<span aria-hidden="true">·</span><span>' + (players === 2 ? '2 players' : '1 player') + '</span></div>' +
      '</div></article>';
  }

  function cover(game) {
    var initials = (game.name.match(/[A-Za-z0-9]+/g) || ['?']).slice(0, 2)
      .map(function (w) { return w[0]; }).join('').toUpperCase();
    var dots = '';
    for (var i = 0; i < 40; i++) {
      dots += '<circle cx="' + (58 + (i % 8) * 76) + '" cy="' + (46 + Math.floor(i / 8) * 76) + '" r="2"/>';
    }
    return '<svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">' +
      '<rect width="640" height="360" fill="var(--surface-2)"/>' +
      '<g class="cover-dots">' + dots + '</g>' +
      '<text class="cover-mark" x="34" y="300" font-family="Inter, sans-serif" font-weight="600" font-size="196" ' +
      'letter-spacing="-12">' + esc(initials) + '</text></svg>';
  }

  function renderCards(list, host, base) {
    host.innerHTML = list.map(function (g) { return card(g, base || ''); }).join('');
    syncSaveButtons();
  }

  function skeletons(host, count) {
    if (!host) return;
    var one = '<article class="card is-skeleton" aria-hidden="true">' +
      '<div class="shot sk" style="border-radius:0"></div>' +
      '<div class="body"><span class="sk" style="height:18px;width:72%"></span>' +
      '<span class="sk" style="height:12px;width:94%"></span>' +
      '<span class="sk" style="height:12px;width:38%;margin-top:10px"></span></div></article>';
    host.innerHTML = new Array(count + 1).join(one);
  }

  /* ---------------- random game (R) ---------------- */

  function surprise() {
    loadGames().then(function (games) {
      if (!games.length) return;
      var pick = games[Math.floor(Math.random() * games.length)];
      location.href = BASE + 'games/' + pick.id + '.html';
    }).catch(function () { toast('The game list did not load.'); });
  }

  var surpriseBtn = document.getElementById('surprise');
  if (surpriseBtn) surpriseBtn.addEventListener('click', surprise);
  var surpriseHome = document.getElementById('surprise-home');
  if (surpriseHome) surpriseHome.addEventListener('click', surprise);

  /* ---------------- command palette ---------------- */

  var modal = document.getElementById('palette');
  var palInput = document.getElementById('palette-input');
  var palList = document.getElementById('palette-list');
  var palBtn = document.getElementById('palette-open');
  var palItems = [];
  var shown = [];

  function sectionItems() {
    return [
      { label: 'Play a game', href: BASE + 'index.html#play', meta: 'Start' },
      { label: 'Browse all games', href: BASE + 'index.html#games', meta: 'Index' },
      { label: 'Saved games', href: BASE + 'saved.html', meta: 'Page' },
      { label: 'Best of Playloop', href: BASE + 'best.html', meta: 'Page' },
      { label: 'New this month', href: BASE + 'new.html', meta: 'Page' },
      { label: 'All games, A to Z', href: BASE + 'all.html', meta: 'Page' },
      { label: 'Licences explained', href: BASE + 'licences.html', meta: 'Page' },
      { label: 'How we choose', href: BASE + 'about.html', meta: 'Page' }
    ];
  }

  function renderPalette(sel) {
    var html = '';
    var lastGroup = '';
    shown.forEach(function (item, i) {
      if (item.group && item.group !== lastGroup) {
        html += '<li class="group" role="presentation">' + esc(item.group) + '</li>';
        lastGroup = item.group;
      }
      html += '<li role="presentation"><a href="' + esc(item.href) + '"' + (i === sel ? ' class="sel"' : '') + ' role="option" aria-selected="' + (i === sel) + '">' +
        '<span>' + esc(item.label) + '</span><span class="meta">' + esc(item.meta || '') + '</span></a></li>';
    });
    palList.innerHTML = html || '<li class="none">No matches. Try a game name, genre or section.</li>';
    Array.prototype.forEach.call(palList.querySelectorAll('a'), function (a) {
      a.addEventListener('click', closePalette);
    });
    var selEl = palList.querySelector('.sel');
    if (selEl && selEl.scrollIntoView) selEl.scrollIntoView({ block: 'nearest' });
  }

  function filterPalette() {
    var q = (palInput.value || '').toLowerCase().trim();
    shown = palItems.filter(function (item) {
      return item.label.toLowerCase().indexOf(q) !== -1 || (item.meta || '').toLowerCase().indexOf(q) !== -1;
    }).slice(0, 40);
  }

  function openPalette() {
    if (!modal) return;
    modal.classList.add('open');
    palInput.value = '';
    shown = palItems.slice(0, 10);
    renderPalette(0);
    setTimeout(function () { palInput.focus(); }, 20);
    loadGames().then(function (games) {
      var current = palInput.value;
      var gameItems = games.map(function (g) {
        return {
          label: g.name,
          href: BASE + 'games/' + g.id + '.html',
          meta: (GENRE_LABEL[g.genre] || 'Game') + ' · ' + g.licence,
          group: 'Games'
        };
      });
      palItems = sectionItems().concat(gameItems);
      if (palInput.value === current && modal.classList.contains('open')) {
        filterPalette();
        renderPalette(0);
      }
    }).catch(function () { /* sections still work */ });
  }

  function closePalette() {
    if (modal) modal.classList.remove('open');
  }

  if (modal && palInput && palList) {
    palItems = sectionItems();
    if (palBtn) palBtn.addEventListener('click', openPalette);
    palInput.addEventListener('input', function () {
      filterPalette();
      renderPalette(0);
    });
    modal.addEventListener('mousedown', function (e) {
      if (e.target === modal) closePalette();
    });
    document.addEventListener('keydown', function (e) {
      var open = modal.classList.contains('open');
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) closePalette(); else openPalette();
        return;
      }
      if (!open) return;
      var sel = palList.querySelector('.sel');
      var index = Array.prototype.indexOf.call(palList.querySelectorAll('a'), sel);
      if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); renderPalette(Math.min(index + 1, shown.length - 1)); }
      if (e.key === 'ArrowUp') { e.preventDefault(); renderPalette(Math.max(index - 1, 0)); }
      if (e.key === 'Enter' && shown[index]) {
        e.preventDefault();
        location.href = shown[index].href;
        closePalette();
      }
    });
  }

  /* ---------------- R: random game ---------------- */

  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (modal && modal.classList.contains('open')) return;
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      surprise();
    }
  });

  /* ---------------- fullscreen ---------------- */

  var fullBtn = document.getElementById('fullscreen');
  if (fullBtn) {
    fullBtn.addEventListener('click', function () {
      var panel = document.getElementById('player');
      if (!panel) return;
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (panel.requestFullscreen) {
        panel.requestFullscreen().catch(function () { toast('Fullscreen is not available here.'); });
      } else {
        toast('Fullscreen is not available in this browser.');
      }
    });
  }

  /* ---------------- home: opener and grid ---------------- */

  var openerFrame = document.getElementById('opener-frame');
  var grid = document.getElementById('grid');

  function durationBucket(m) { return m < 5 ? 'short' : (m <= 20 ? 'medium' : 'long'); }

  function heroPool(games) {
    var pool = games.filter(function (g) { return g.playable; });
    return pool.length ? pool : games;
  }

  function openerShow(game) {
    if (!openerFrame) return;
    var frame = document.getElementById('opener-iframe');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'opener-iframe';
      frame.setAttribute('allow', 'autoplay; fullscreen; gamepad; accelerometer; gyroscope; clipboard-write');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-forms allow-modals allow-pointer-lock allow-orientation-lock');
      openerFrame.innerHTML = '';
      openerFrame.appendChild(frame);
    }
    frame.src = game.play.url;
    frame.title = 'Play ' + game.name;
    document.getElementById('opener-kicker').textContent = 'Daily pick';
    var title = document.getElementById('opener-title');
    var link = document.getElementById('opener-link');
    title.textContent = game.name;
    link.href = 'games/' + game.id + '.html';
    document.getElementById('opener-desc').textContent = oneLine(game);
    document.getElementById('opener-meta').innerHTML =
      '<span class="badge">' + esc(game.licence) + '</span>' +
      '<span class="badge">' + (game.minutes || 10) + ' min</span>' +
      '<span class="badge">' + (game.players === 2 ? '2 players' : '1 player') + '</span>' +
      '<span class="badge">' + esc((game.controls || ['keyboard']).join(', ')) + '</span>';
    var page = document.getElementById('opener-page');
    if (page) page.href = 'games/' + game.id + '.html';
    var save = document.getElementById('opener-save');
    if (save) {
      save.setAttribute('data-save', game.id);
      save.textContent = 'Save';
      syncSaveButtons();
    }
  }

  if (openerFrame) {
    var touched = false;
    var another = document.getElementById('another');
    if (another) {
      another.addEventListener('click', function () {
        touched = true;
        loadGames().then(function (games) {
          var pool = heroPool(games);
          var pick = pool[Math.floor(Math.random() * pool.length)];
          openerShow(pick);
        });
      });
    }

    /* the daily pick is seeded from the date: same game for everyone, new each day */
    loadGames().then(function (games) {
      if (touched) return;
      var pool = heroPool(games).slice().sort(function (a, b) { return a.id < b.id ? -1 : 1; });
      if (!pool.length) return;
      var seed = 0;
      var day = new Date().toISOString().slice(0, 10);
      for (var i = 0; i < day.length; i++) seed = (seed * 31 + day.charCodeAt(i)) % 1000000007;
      var pick = pool[seed % pool.length];
      var link = document.getElementById('opener-page');
      if (pick && link && link.getAttribute('href') !== 'games/' + pick.id + '.html') openerShow(pick);
    }).catch(function () { /* the server-rendered pick stays */ });
  }

  /* ---------------- home: filters, recent ---------------- */

  if (grid) {
    var els = {
      q: document.querySelector('.search input[name="q"]'),
      mq: document.getElementById('m-search'),
      count: document.getElementById('result-count'),
      clear: document.getElementById('clear-all'),
      moreWrap: document.getElementById('load-more-wrap'),
      more: document.getElementById('load-more')
    };
    var dd = {};
    Array.prototype.forEach.call(document.querySelectorAll('.filter[data-filter]'), function (btn) {
      dd[btn.getAttribute('data-filter')] = makeDropdown(btn, document.getElementById(btn.id + '-list'), function () {
        onFilterChange();
      });
    });
    var PAGE = 24;
    var all = [];
    var state = { q: '', genre: '', licence: '', duration: '', players: '', controls: '', where: '', sort: 'stars', shown: PAGE };

    function match(game) {
      if (state.where === 'here' && !game.playable) return false;
      if (state.where === 'offsite' && game.playable) return false;
      if (state.genre && game.genre !== state.genre) return false;
      if (state.licence && game.licence !== state.licence) return false;
      if (state.players && String(game.players || 1) !== state.players) return false;
      if (state.controls && (game.controls || []).indexOf(state.controls) === -1) return false;
      if (state.duration && durationBucket(game.minutes || 10) !== state.duration) return false;
      if (!state.q) return true;
      var q = state.q.toLowerCase().trim();
      if (!q) return true;
      var hay = (game.name + ' ' + game.repo + ' ' + (game.language || '') + ' ' +
        (game.topics || []).join(' ') + ' ' + (GENRE_LABEL[game.genre] || '') + ' ' + game.licence).toLowerCase();
      return q.split(/\s+/).every(function (word) { return hay.indexOf(word) !== -1; });
    }

    function sortGames(list) {
      return list.slice().sort(function (a, b) {
        if (!!a.playable !== !!b.playable) return a.playable ? -1 : 1;
        if (state.sort === 'name') return a.name.localeCompare(b.name);
        if (state.sort === 'new') return (b.updated || '').localeCompare(a.updated || '');
        return b.stars - a.stars;
      });
    }

    function render(reset) {
      var list = sortGames(all.filter(match));
      if (reset) state.shown = PAGE;
      var slice = list.slice(0, state.shown);
      renderCards(slice, grid);
      if (!list.length) {
        grid.innerHTML = '<div class="empty">' +
          '<svg viewBox="0 0 56 56" aria-hidden="true"><use href="#mark"/></svg>' +
          '<b>No games match that.</b>' +
          '<span>Clear the filters to see all ' + all.length + '.</span>' +
          '<button class="btn btn-secondary btn-sm" type="button" data-clear style="margin-top:8px">Clear filters</button></div>';
        var inline = grid.querySelector('[data-clear]');
        if (inline) inline.addEventListener('click', clearAll);
      }
      var active = (state.q ? 1 : 0) + (state.genre ? 1 : 0) + (state.licence ? 1 : 0) +
        (state.duration ? 1 : 0) + (state.players ? 1 : 0) + (state.controls ? 1 : 0) + (state.where ? 1 : 0);
      els.count.textContent = (list.length === 0 ? 'No games' : list.length + (list.length === 1 ? ' game' : ' games')) +
        (state.q ? ' for “' + state.q + '”' : '');
      els.clear.hidden = active === 0 || list.length === 0;
      els.moreWrap.hidden = list.length <= state.shown;
      if (!els.moreWrap.hidden) els.more.textContent = 'Load ' + Math.min(PAGE, list.length - state.shown) + ' more';
      syncUrl();
    }

    function syncUrl() {
      var params = new URLSearchParams();
      if (state.q) params.set('q', state.q);
      if (state.genre) params.set('genre', state.genre);
      if (state.licence) params.set('licence', state.licence);
      if (state.duration) params.set('length', state.duration);
      if (state.players) params.set('players', state.players);
      if (state.controls) params.set('controls', state.controls);
      if (state.where) params.set('where', state.where);
      if (state.sort !== 'stars') params.set('sort', state.sort);
      var qs = params.toString();
      history.replaceState(null, '', qs ? '?' + qs : location.pathname);
    }

    function readUrl() {
      var p = new URLSearchParams(location.search);
      state.q = p.get('q') || '';
      state.genre = p.get('genre') || '';
      state.licence = p.get('licence') || '';
      state.duration = p.get('length') || '';
      state.players = p.get('players') || '';
      state.controls = p.get('controls') || '';
      state.where = p.get('where') || '';
      state.sort = p.get('sort') || 'stars';
      if (els.q) els.q.value = state.q;
      if (els.mq) els.mq.value = state.q;
      ['genre', 'licence', 'duration', 'players', 'controls', 'where', 'sort'].forEach(function (key) {
        if (dd[key]) dd[key].set(state[key], true);
      });
    }

    function onFilterChange(reset) {
      state.q = els.q ? els.q.value : (els.mq ? els.mq.value : '');
      ['genre', 'licence', 'duration', 'players', 'controls', 'where', 'sort'].forEach(function (key) {
        if (dd[key]) state[key] = dd[key].get();
      });
      render(reset !== false);
    }

    function clearAll() {
      if (els.q) els.q.value = '';
      if (els.mq) els.mq.value = '';
      ['genre', 'licence', 'duration', 'players', 'controls', 'where'].forEach(function (k) {
        if (dd[k]) dd[k].set('', true);
      });
      if (dd.sort) dd.sort.set('stars', true);
      onFilterChange();
      var field = (els.q && els.q.offsetParent) ? els.q : els.mq;
      if (field) field.focus();
    }

    if (els.q) {
      els.q.addEventListener('input', function () {
        if (els.mq) els.mq.value = els.q.value;
        onFilterChange();
      });
    }
    if (els.mq) {
      els.mq.addEventListener('input', function () {
        if (els.q) els.q.value = els.mq.value;
        onFilterChange();
      });
    }
    els.clear.addEventListener('click', clearAll);
    els.more.addEventListener('click', function () {
      state.shown += PAGE;
      render(false);
    });

    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (e.key === '/' && !typing && !(modal && modal.classList.contains('open'))) {
        e.preventDefault();
        var field = (els.q && els.q.offsetParent) ? els.q : els.mq;
        if (field) field.focus();
      }
      if (e.key === 'Escape' && els.q && document.activeElement === els.q && els.q.value) {
        els.q.value = '';
        if (els.mq) els.mq.value = '';
        onFilterChange();
      }
    });

    skeletons(grid, 8);
    loadGames().then(function (data) {
      all = data;
      readUrl();
      render(true);
      renderRecent();
      renderContinue();
    }).catch(function (err) {
      els.count.textContent = 'Could not load the game list.';
      grid.innerHTML = '<div class="empty"><b>The catalogue did not load.</b>' +
        '<span>Try a refresh, or open the <a href="all.html">plain list of all games</a>.</span></div>';
      if (window.console) console.error('Playloop: games.json failed', err);
    });

    /* recent strip */
    function renderRecent() {
      var host = document.getElementById('recent');
      var section = document.getElementById('recent-section');
      if (!host || !section) return;
      var ids = read(RECENT_KEY);
      var list = ids.map(function (id) {
        return all.filter(function (g) { return g.id === id; })[0];
      }).filter(Boolean);
      section.hidden = list.length === 0;
      host.innerHTML = list.map(function (g) {
        return '<a class="recent-item" href="games/' + esc(g.id) + '.html">' +
          '<span class="recent-name">' + esc(g.name) + '</span>' +
          '<span class="recent-meta">' + esc(GENRE_LABEL[g.genre] || 'Game') + ' · ' + (g.minutes || 10) + ' min</span>' +
          '</a>';
      }).join('');
      var clear = document.getElementById('recent-clear');
      if (clear && !clear.dataset.bound) {
        clear.dataset.bound = '1';
        clear.addEventListener('click', function () {
          store(RECENT_KEY, []);
          renderRecent();
          toast('Recent list cleared.');
        });
      }
    }

    document.addEventListener('playloop:saved', function () { /* stars already synced */ });

    /* continue playing: the signed-in person's last games, hidden otherwise */
    function renderContinue() {
      var section = document.getElementById('continue-section');
      var host = document.getElementById('continue-grid');
      if (!section || !host || !window.Playloop || !Playloop.continueGames) return;
      Playloop.continueGames(6).then(function (ids) {
        if (!ids || !ids.length) return;
        var list = ids.map(function (id) {
          return all.filter(function (g) { return g.id === id; })[0];
        }).filter(Boolean);
        if (!list.length) return;
        host.innerHTML = list.map(function (g) { return card(g); }).join('');
        syncSaveButtons();
        section.hidden = false;
      }).catch(function () { /* stays hidden */ });
    }
    document.addEventListener('playloop:account', renderContinue);
  }

  /* ---------------- saved page ---------------- */

  var savedGrid = document.getElementById('saved-grid');
  if (savedGrid) {
    var emptyState = document.getElementById('saved-empty');
    skeletons(savedGrid, 4);
    function renderSaved() {
      loadGames().then(function (games) {
        var ids = savedIds();
        var list = ids.map(function (id) {
          return games.filter(function (g) { return g.id === id; })[0];
        }).filter(Boolean);
        savedGrid.innerHTML = list.map(function (g) { return card(g); }).join('');
        savedGrid.hidden = list.length === 0;
        if (emptyState) emptyState.hidden = list.length !== 0;
        syncSaveButtons();
      }).catch(function () {
        savedGrid.innerHTML = '';
        if (emptyState) emptyState.hidden = false;
      });
    }
    document.addEventListener('playloop:saved', renderSaved);
    renderSaved();
  }

  /* ---------------- game page ---------------- */

  var gameBody = document.body.getAttribute('data-game');
  if (gameBody) {
    recordRecent(gameBody);
    syncSaveButtons();
  }
})();
