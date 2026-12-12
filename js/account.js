/* Playloop accounts: sign in, saves, ratings and plays.
   Plain fetch to the Supabase auth and REST endpoints. No SDK, no build step.
   If the service does not answer, every page still works and its buttons do nothing. */
(function () {
  'use strict';

  var URL = 'https://kzoavfirecvniowblgja.supabase.co';
  var KEY = 'sb_publishable_omGVAHw8QdYT8EtGItfLUQ_8kLVTn9I';
  var SESSION_KEY = 'playloop-session';
  var LOCAL_KEY = 'playloop-saved';
  var PLAY_WINDOW = 30 * 60 * 1000;
  var BASE = document.body.getAttribute('data-root') || '';

  var session = loadSession();
  var saves = [];
  var ready = Promise.resolve();
  var refreshing = null;

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function readLocal() {
    try {
      var raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }

  function writeLocal(list) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); } catch (e) { /* private mode */ }
  }

  function loadSession() {
    try {
      var s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (!s || !s.access_token || !s.user) return null;
      return s;
    } catch (e) { return null; }
  }

  function saveSession(s) {
    session = s || null;
    try {
      if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* private mode */ }
  }

  function uid() {
    return session && session.user ? session.user.id : '';
  }

  function username() {
    if (!session || !session.user) return '';
    var meta = session.user.user_metadata || {};
    if (meta.username) return String(meta.username);
    return String(session.user.email || '').split('@')[0];
  }

  function adoptSession(data) {
    if (!data || !data.access_token) return false;
    saveSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token || '',
      expires_at: Date.now() + ((data.expires_in || 3600) * 1000),
      user: data.user || (session ? session.user : null)
    });
    return true;
  }

  function ensureToken() {
    if (!session) return Promise.resolve(null);
    if (Date.now() < (session.expires_at || 0) - 60000) return Promise.resolve(session.access_token);
    if (!session.refresh_token) { signOutLocal(); return Promise.resolve(null); }
    if (!refreshing) {
      refreshing = fetch(URL + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      }).then(function (r) {
        return r.text().then(function (t) {
          var d = null;
          try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; }
          if (!r.ok || !d || !d.access_token) throw new Error('refresh failed');
          return d;
        });
      }).then(function (d) {
        adoptSession(d);
        return session ? session.access_token : null;
      }).catch(function () {
        signOutLocal();
        return null;
      }).then(function (token) {
        refreshing = null;
        return token;
      });
    }
    return refreshing;
  }

  function api(path, opts) {
    opts = opts || {};
    return ensureToken().then(function (token) {
      var headers = { apikey: KEY, Authorization: 'Bearer ' + (token || KEY) };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.prefer) headers.Prefer = opts.prefer;
      return fetch(URL + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: 'no-store'
      });
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var err = new Error(errorText(data));
          err.status = r.status;
          throw err;
        }
        return data;
      });
    });
  }

  function errorText(data) {
    if (!data) return '';
    if (typeof data === 'string') return data;
    return data.error_description || data.msg || data.message || data.error || '';
  }

  function post(path, body) {
    return fetch(URL + path, {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!r.ok) {
          var err = new Error(errorText(data));
          err.code = data && (data.error_code || data.code);
          throw err;
        }
        return data;
      });
    });
  }

  function toast(message) {
    var host = document.getElementById('toasts');
    if (!host) return;
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    host.appendChild(el);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { el.remove(); }, 320);
    }, 2200);
  }

  /* ---------------- saves ---------------- */

  function savedIds() {
    return session ? saves.slice() : readLocal();
  }

  function isSaved(id) {
    return savedIds().indexOf(id) !== -1;
  }

  function applySaveState() {
    var list = savedIds();
    Array.prototype.forEach.call(document.querySelectorAll('[data-save]'), function (btn) {
      var on = list.indexOf(btn.getAttribute('data-save')) !== -1;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', on ? 'Remove from saved games' : 'Save this game');
      var label = btn.querySelector('span');
      if (label && btn.classList.contains('save-line')) label.textContent = on ? 'Saved' : 'Save';
    });
  }

  function toggleSave(id) {
    if (!id) return;
    var local = readLocal();
    if (!session) {
      var at = local.indexOf(id);
      if (at === -1) { local.unshift(id); toast('Saved in this browser. Sign in to keep it.'); }
      else { local.splice(at, 1); toast('Removed from saved.'); }
      writeLocal(local);
      applySaveState();
      document.dispatchEvent(new CustomEvent('playloop:saved'));
      return;
    }
    var on = saves.indexOf(id) !== -1;
    var before = saves.slice();
    if (on) {
      saves = saves.filter(function (x) { return x !== id; });
      applySaveState();
      document.dispatchEvent(new CustomEvent('playloop:saved'));
      toast('Removed from saved.');
      api('/rest/v1/saves?user_id=eq.' + encodeURIComponent(uid()) + '&game_id=eq.' + encodeURIComponent(id), { method: 'DELETE' })
        .catch(function () {
          saves = before;
          applySaveState();
          document.dispatchEvent(new CustomEvent('playloop:saved'));
          toast('Could not change that save just now.');
        });
    } else {
      saves.unshift(id);
      applySaveState();
      document.dispatchEvent(new CustomEvent('playloop:saved'));
      toast('Saved to your account.');
      api('/rest/v1/saves', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [{ user_id: uid(), game_id: id }]
      }).catch(function () {
        saves = before;
        applySaveState();
        document.dispatchEvent(new CustomEvent('playloop:saved'));
        toast('Could not save that just now.');
      });
    }
  }

  function loadSaves() {
    if (!session) { saves = []; applySaveState(); return Promise.resolve([]); }
    return api('/rest/v1/saves?select=game_id&order=created_at.desc')
      .then(function (rows) {
        saves = (rows || []).map(function (r) { return r.game_id; });
        applySaveState();
        document.dispatchEvent(new CustomEvent('playloop:saved'));
        return saves;
      });
  }

  function pushLocalSaves() {
    var local = readLocal();
    if (!session || !local.length) return Promise.resolve();
    return api('/rest/v1/saves', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: local.map(function (id) { return { user_id: uid(), game_id: id }; })
    }).catch(function () { /* the account list still loads */ });
  }

  /* ---------------- header and dialog ---------------- */

  function avatarOf(name) {
    return '<span class="account-avatar" aria-hidden="true">' +
      esc((name.match(/[A-Za-z0-9]/) || ['P'])[0].toUpperCase()) + '</span>';
  }

  function renderAccount() {
    var hosts = document.querySelectorAll('[data-account]');
    Array.prototype.forEach.call(hosts, function (host) {
      var panel = host.getAttribute('data-account') === 'panel';
      if (!session) {
        host.innerHTML = '<button class="account-open" type="button" data-auth-open data-auth-mode="signin">Sign in</button>' +
          '<a class="account-signup" href="#auth" data-auth-open data-auth-mode="signup">Sign up</a>';
        return;
      }
      var name = username();
      if (panel) {
        host.innerHTML =
          '<p class="panel-account-name">Signed in as <b>' + esc(name) + '</b></p>' +
          '<a class="panel-link" href="' + BASE + 'saved.html">My saves</a>' +
          '<a class="panel-link" href="' + BASE + 'index.html#continue-section">Continue playing</a>' +
          '<button class="panel-link" type="button" data-signout>Sign out</button>';
        return;
      }
      host.innerHTML =
        '<button class="account-name" type="button" data-account-toggle aria-expanded="false" aria-haspopup="menu" aria-controls="account-menu">' +
        avatarOf(name) + '<span class="account-label">' + esc(name) + '</span></button>' +
        '<div class="account-menu" id="account-menu" role="menu" hidden>' +
        '<a role="menuitem" href="' + BASE + 'saved.html">My saves</a>' +
        '<a role="menuitem" href="' + BASE + 'index.html#continue-section">Continue playing</a>' +
        '<button role="menuitem" type="button" data-signout>Sign out</button>' +
        '</div>';
    });
  }

  function closeMenu() {
    var menu = document.querySelector('.account-menu');
    var btn = document.querySelector('[data-account-toggle]');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleMenu() {
    var menu = document.querySelector('.account-menu');
    var btn = document.querySelector('[data-account-toggle]');
    if (!menu || !btn) return;
    var open = menu.hidden;
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function closeMobileMenu() {
    var panel = document.getElementById('mobile-menu');
    var btn = document.getElementById('menu-open');
    if (!panel) return;
    panel.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', 'Open menu');
    }
  }

  function toggleMobileMenu() {
    var panel = document.getElementById('mobile-menu');
    var btn = document.getElementById('menu-open');
    if (!panel) return;
    var open = panel.hidden;
    panel.hidden = !open;
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }
  }

  function authModal() { return document.getElementById('auth-modal'); }

  function showError(id, message) {
    var el = document.getElementById(id);
    if (!el) return;
    if (!message) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = message;
    el.hidden = false;
  }

  function setMode(mode) {
    var signin = document.getElementById('signin-form');
    var signup = document.getElementById('signup-form');
    var title = document.getElementById('auth-title');
    if (!signin || !signup) return;
    var up = mode === 'signup';
    signin.hidden = up;
    signup.hidden = !up;
    if (title) title.textContent = up ? 'Create an account' : 'Sign in';
    Array.prototype.forEach.call(document.querySelectorAll('[data-auth-tab]'), function (tab) {
      tab.setAttribute('aria-selected', tab.getAttribute('data-auth-tab') === (up ? 'signup' : 'signin') ? 'true' : 'false');
    });
    showError('signin-error', '');
    showError('signup-error', '');
  }

  function openAuth(mode) {
    var modal = authModal();
    if (!modal) return;
    setMode(mode || 'signin');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    var form = document.getElementById(mode === 'signup' ? 'signup-form' : 'signin-form');
    var field = form ? form.querySelector('input') : null;
    setTimeout(function () { if (field) field.focus(); }, 30);
  }

  function closeAuth() {
    var modal = authModal();
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
  }

  function friendly(message, code) {
    var m = String(message || '').toLowerCase();
    if (code === 'user_already_exists' || m.indexOf('already registered') !== -1 || m.indexOf('already been registered') !== -1) {
      return 'That email is already used. Sign in instead.';
    }
    if (m.indexOf('invalid login credentials') !== -1 || m.indexOf('invalid_grant') !== -1) {
      return 'Wrong email or password.';
    }
    if (m.indexOf('email not confirmed') !== -1) return 'That email is not confirmed yet.';
    if (m.indexOf('database error saving new user') !== -1) {
      return 'That username is taken, so the account could not be made. Try another one.';
    }
    if (m.indexOf('password should be') !== -1 || m.indexOf('password is too short') !== -1) {
      return 'Use a password with at least 6 characters.';
    }
    if (m.indexOf('unable to validate email') !== -1 || m.indexOf('invalid email') !== -1 || m.indexOf('email address') !== -1 && m.indexOf('invalid') !== -1) {
      return 'That email does not look right.';
    }
    if (m.indexOf('rate limit') !== -1 || m.indexOf('too many') !== -1) {
      return 'Too many tries. Wait a minute, then try again.';
    }
    if (!m || m.indexOf('failed to fetch') !== -1 || m.indexOf('networkerror') !== -1) {
      return 'The account service did not answer. Try again.';
    }
    return message;
  }

  function busy(form, on, label) {
    if (!form) return;
    var btn = form.querySelector('[data-submit]');
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = label;
      btn.disabled = true;
    } else {
      btn.textContent = btn.dataset.label || 'Sign in';
      btn.disabled = false;
    }
  }

  function afterSignIn(message) {
    renderAccount();
    closeAuth();
    closeMenu();
    closeMobileMenu();
    clearForms();
    toast(message || ('Signed in as ' + username()));
    ready = pushLocalSaves().then(loadSaves);
    document.dispatchEvent(new CustomEvent('playloop:account'));
    logPlay(document.body.getAttribute('data-game'));
  }

  function clearForms() {
    ['signin-form', 'signup-form'].forEach(function (id) {
      var form = document.getElementById(id);
      if (form) form.reset();
    });
    showError('signin-error', '');
    showError('signup-error', '');
  }

  function signInWith(email, password) {
    return post('/auth/v1/token?grant_type=password', { email: email, password: password })
      .then(function (data) {
        if (!adoptSession(data)) throw new Error('Sign in did not return a session.');
      });
  }

  function signUpWith(usernameValue, email, password) {
    return post('/auth/v1/signup', { email: email, password: password, data: { username: usernameValue } })
      .then(function (data) {
        if (!data || !data.access_token) {
          throw new Error('Check your email to confirm the account, then sign in.');
        }
        adoptSession(data);
      });
  }

  function signOutLocal() {
    saveSession(null);
    saves = [];
    renderAccount();
    applySaveState();
    document.dispatchEvent(new CustomEvent('playloop:saved'));
  }

  function signOut() {
    var token = session ? session.access_token : '';
    signOutLocal();
    closeMenu();
    closeMobileMenu();
    toast('Signed out.');
    if (token) {
      fetch(URL + '/auth/v1/logout', { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + token } })
        .catch(function () { /* the local session is gone either way */ });
    }
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var menuBtn = t.closest('#menu-open');
    if (menuBtn) { e.preventDefault(); toggleMobileMenu(); return; }
    var opener = t.closest('[data-auth-open]');
    if (opener) { e.preventDefault(); closeMobileMenu(); openAuth(opener.getAttribute('data-auth-mode') || 'signin'); return; }
    var closer = t.closest('[data-auth-close]');
    if (closer) { e.preventDefault(); closeAuth(); return; }
    var tab = t.closest('[data-auth-tab]');
    if (tab) { e.preventDefault(); setMode(tab.getAttribute('data-auth-tab')); return; }
    var nameBtn = t.closest('[data-account-toggle]');
    if (nameBtn) { e.preventDefault(); toggleMenu(); return; }
    if (t.closest('[data-signout]')) { e.preventDefault(); signOut(); return; }
    if (t.closest('#mobile-menu a')) { closeMobileMenu(); return; }
    if (t.closest('.account-menu')) { closeMenu(); return; }
    if (!t.closest('#mobile-menu')) closeMobileMenu();
    closeMenu();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var modal = authModal();
    if (modal && modal.classList.contains('open')) closeAuth();
    closeMenu();
    closeMobileMenu();
  });

  var modal = authModal();
  if (modal) {
    modal.setAttribute('aria-hidden', 'true');
    modal.addEventListener('mousedown', function (e) {
      if (e.target === modal) closeAuth();
    });
  }

  var signinForm = document.getElementById('signin-form');
  if (signinForm) {
    signinForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = (signinForm.elements.email.value || '').trim();
      var password = signinForm.elements.password.value || '';
      if (!email || !password) { showError('signin-error', 'Type your email and password.'); return; }
      showError('signin-error', '');
      busy(signinForm, true, 'Signing in…');
      signInWith(email, password).then(function () {
        busy(signinForm, false);
        afterSignIn();
      }).catch(function (err) {
        busy(signinForm, false);
        showError('signin-error', friendly(err.message, err.code));
      });
    });
  }

  var signupForm = document.getElementById('signup-form');
  if (signupForm) {
    signupForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = (signupForm.elements.username.value || '').trim();
      var email = (signupForm.elements.email.value || '').trim();
      var password = signupForm.elements.password.value || '';
      if (!/^[A-Za-z0-9._-]{3,24}$/.test(name)) {
        showError('signup-error', 'Use 3 to 24 letters, numbers, dots, dashes or underscores for the username.');
        return;
      }
      if (!email || email.indexOf('@') < 1) { showError('signup-error', 'Type your email.'); return; }
      if (password.length < 6) { showError('signup-error', 'Use a password with at least 6 characters.'); return; }
      showError('signup-error', '');
      busy(signupForm, true, 'Making the account…');
      signUpWith(name, email, password).then(function () {
        busy(signupForm, false);
        afterSignIn('Account made. You are signed in as ' + username() + '.');
      }).catch(function (err) {
        busy(signupForm, false);
        showError('signup-error', friendly(err.message, err.code));
      });
    });
  }

  /* ---------------- ratings ---------------- */

  function starsText(stats) {
    if (!stats || !stats.rating_count) return '';
    var avg = Number(stats.avg_score || 0).toFixed(1).replace('.0', '');
    var count = Number(stats.rating_count);
    return 'Average ' + avg + ' out of 5, from ' + count + (count === 1 ? ' rating.' : ' ratings.');
  }

  function initRating() {
    var host = document.getElementById('rating');
    if (!host) return;
    var id = host.getAttribute('data-game');
    var note = document.getElementById('rate-note');
    var buttons = host.querySelectorAll('[data-rate]');
    var mine = 0;
    var stats = null;

    function paint() {
      Array.prototype.forEach.call(buttons, function (btn) {
        var value = Number(btn.getAttribute('data-rate'));
        var on = mine > 0 && value <= mine;
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.setAttribute('aria-label', 'Rate ' + value + (value === 1 ? ' star' : ' stars'));
      });
      if (!note) return;
      var parts = [];
      if (stats && stats.rating_count) parts.push(starsText(stats));
      else if (stats) parts.push('No ratings yet. Be the first.');
      else parts.push('Rate this game from 1 to 5.');
      if (mine) parts.push('You rated it ' + mine + ' out of 5.');
      note.textContent = parts.join(' ');
    }

    function loadStats() {
      return api('/rest/v1/game_stats?select=game_id,avg_score,rating_count&game_id=eq.' + encodeURIComponent(id))
        .then(function (rows) {
          stats = rows && rows.length ? rows[0] : { rating_count: 0, avg_score: 0 };
          paint();
        }).catch(function () { /* the neutral text stays */ });
    }

    function loadMine() {
      if (!session) return Promise.resolve();
      return api('/rest/v1/ratings?select=score&game_id=eq.' + encodeURIComponent(id) + '&user_id=eq.' + encodeURIComponent(uid()))
        .then(function (rows) { mine = rows && rows.length ? Number(rows[0].score) : 0; paint(); })
        .catch(function () { /* a rating of mine is optional */ });
    }

    Array.prototype.forEach.call(buttons, function (btn) {
      btn.addEventListener('click', function () {
        if (!session) { openAuth('signin'); return; }
        var value = Number(btn.getAttribute('data-rate'));
        mine = value;
        paint();
        api('/rest/v1/ratings', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates,return=minimal',
          body: [{ user_id: uid(), game_id: id, score: value }]
        }).then(function () {
          toast('Rated ' + value + ' out of 5.');
          return loadStats();
        }).catch(function () {
          mine = 0;
          paint();
          toast('Could not save that rating just now.');
        });
      });
    });

    paint();
    loadStats();
    loadMine();
    document.addEventListener('playloop:account', loadMine);
  }

  /* ---------------- plays ---------------- */

  function logPlay(id) {
    if (!session || !id) return;
    api('/rest/v1/plays?select=created_at&game_id=eq.' + encodeURIComponent(id) + '&order=created_at.desc&limit=1')
      .then(function (rows) {
        var last = rows && rows.length ? Date.parse(rows[0].created_at) : 0;
        if (last && Date.now() - last < PLAY_WINDOW) return null;
        return api('/rest/v1/plays', {
          method: 'POST',
          prefer: 'return=minimal',
          body: [{ user_id: uid(), game_id: id }]
        });
      }).catch(function () { /* a missed play row is not worth a message */ });
  }

  function continueGames(limit) {
    return ready.then(function () {
      if (!session) return [];
      return api('/rest/v1/plays?select=game_id&order=created_at.desc&limit=60')
        .then(function (rows) {
          var out = [];
          (rows || []).forEach(function (row) {
            if (out.indexOf(row.game_id) === -1) out.push(row.game_id);
          });
          return out.slice(0, limit || 6);
        }).catch(function () { return []; });
    });
  }

  /* ---------------- boot ---------------- */

  renderAccount();
  applySaveState();

  var game = document.body.getAttribute('data-game');
  initRating();

  if (session) {
    ready = loadSaves().catch(function () {
      return ensureToken().then(function (token) {
        if (!token) return [];
        return loadSaves();
      });
    }).catch(function () { return []; });
    ready.then(function () { logPlay(game); });
  }

  if (session) {
    document.documentElement.classList.add('account-syncing');
    var unsync = function () { document.documentElement.classList.remove('account-syncing'); };
    ready.then(unsync, unsync);
    setTimeout(unsync, 8000);
  }

  window.Playloop = {
    savedIds: savedIds,
    isSaved: isSaved,
    toggleSave: toggleSave,
    continueGames: continueGames,
    openAuth: openAuth,
    ready: function () { return ready; }
  };
})();
