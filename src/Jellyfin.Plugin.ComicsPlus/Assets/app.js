/* Comics Plus web app: library, reader, requests, bookmarks, stats. Plain JavaScript, no build step. */
(function () {
  'use strict';

  var VERSION = '0.1.0';
  var root = document.getElementById('cp-root');
  var EMBED = /[?&]embed=1/.test(location.search);
  var PREFIX = location.pathname.replace(/\/ComicsPlus\/app\/?$/i, '');
  var EXT = /\.(cbz|zip|cbr|rar|cb7|7z|cbt|tar)$/i;
  var S = { auth: null, cfg: null, me: null, series: [], bookIndex: {}, lastHash: '#/home', reqTimer: null };
  var RD = null;
  var TV = /Tizen|SMART-TV|SmartTV|Web0S|webOS|AFTM|BRAVIA|HbbTV/i.test(navigator.userAgent) || /[?&]tv=1/.test(location.search);
  if (TV) { document.documentElement.classList.add('tv'); }

  // ------------------------------------------------------------------ helpers
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function natural(a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }); }
  function fmtTime(sec) { var m = Math.round(sec / 60); if (m < 60) { return m + ' min'; } var h = Math.floor(m / 60); return h + ' h ' + (m % 60) + ' min'; }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3200);
  }
  function deviceId() {
    var d = localStorage.getItem('comicsplus_device');
    if (!d) { d = 'cp-' + Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('comicsplus_device', d); }
    return d;
  }

  // ------------------------------------------------------------------ auth + api
  function loadAuth() {
    try {
      var c = JSON.parse(localStorage.getItem('jellyfin_credentials') || 'null');
      if (c && c.Servers) {
        var here = location.origin.replace(/\/$/, '') + PREFIX;
        var best = null;
        c.Servers.forEach(function (s) {
          if (!s.AccessToken || !s.UserId) { return; }
          var addr = String(s.ManualAddress || s.LocalAddress || '').replace(/\/$/, '');
          if (!best || addr === here) { best = { token: s.AccessToken, userId: s.UserId }; }
        });
        if (best) { return best; }
      }
    } catch (e) { /* fall through */ }
    try {
      var o = JSON.parse(localStorage.getItem('comicsplus_auth') || 'null');
      if (o && o.token && o.userId) { return o; }
    } catch (e2) { /* none */ }
    return null;
  }
  function hdr(extra) {
    var h = { 'Authorization': 'MediaBrowser Client="Comics Plus", Device="Browser", DeviceId="' + deviceId() + '", Version="' + VERSION + '", Token="' + S.auth.token + '"' };
    if (extra) { for (var k in extra) { h[k] = extra[k]; } }
    return h;
  }
  function api(method, path, body, keepalive) {
    var opts = { method: method, headers: hdr(body ? { 'Content-Type': 'application/json' } : null), keepalive: !!keepalive };
    if (body) { opts.body = JSON.stringify(body); }
    return fetch(PREFIX + path, opts).then(function (r) {
      if (r.status === 401) { signedOut(); throw new Error('Signed out'); }
      return r.text().then(function (t) {
        var d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = null; }
        if (!r.ok) { throw new Error((d && d.error) || ('Error ' + r.status)); }
        return d;
      });
    });
  }
  function signedOut() {
    localStorage.removeItem('comicsplus_auth');
    S.auth = null;
    closeReader(true);
    showSignIn('Please sign in again.');
  }

  function showSignIn(msg) {
    root.innerHTML = '<form class="signin"><h1>Comics</h1><div class="cp-sub">Sign in with your Jellyfin account.</div>' +
      '<input class="input" name="u" placeholder="Username" autocomplete="username" autocapitalize="none">' +
      '<input class="input" name="p" type="password" placeholder="Password" autocomplete="current-password">' +
      '<div class="err">' + esc(msg || '') + '</div><button class="btn primary" style="width:100%">Sign in</button></form>';
    $('form.signin').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target; var err = $('.err', f); err.textContent = '';
      fetch(PREFIX + '/Users/AuthenticateByName', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'MediaBrowser Client="Comics Plus", Device="Browser", DeviceId="' + deviceId() + '", Version="' + VERSION + '"' },
        body: JSON.stringify({ Username: f.u.value, Pw: f.p.value })
      }).then(function (r) { if (!r.ok) { throw new Error('Wrong username or password.'); } return r.json(); })
        .then(function (d) { localStorage.setItem('comicsplus_auth', JSON.stringify({ token: d.AccessToken, userId: d.User.Id })); boot(); })
        .catch(function (x) { err.textContent = x.message; });
    });
  }

  // ------------------------------------------------------------------ data
  function loadBooks() {
    var q = '/Items?userId=' + S.auth.userId + '&Recursive=true&IncludeItemTypes=Book&Fields=Path,DateCreated&SortBy=SortName&SortOrder=Ascending&EnableTotalRecordCount=false';
    return api('GET', q).then(function (d) {
      var by = {}; S.bookIndex = {};
      (d.Items || []).forEach(function (b) {
        if (!EXT.test(b.Path || '')) { return; }
        var dir = String(b.Path).replace(/\\/g, '/').replace(/\/[^/]*$/, '');
        var name = dir.split('/').pop() || 'Comics';
        var s = by[dir] || (by[dir] = { key: dir, name: name, books: [], newest: '' });
        s.books.push(b);
        if ((b.DateCreated || '') > s.newest) { s.newest = b.DateCreated; }
      });
      S.series = Object.keys(by).map(function (k) {
        var s = by[k]; s.books.sort(function (a, b) { return natural(a.Name, b.Name); });
        s.books.forEach(function (b, i) { S.bookIndex[b.Id] = { book: b, series: s, idx: i }; });
        return s;
      }).sort(function (a, b) { return natural(a.name, b.name); });
    });
  }
  function refreshMe() { return api('GET', '/ComicsPlus/Me').then(function (m) { S.me = m; return m; }); }
  function progressOf(id) { return S.me && S.me.progress ? S.me.progress[String(id).replace(/-/g, '')] : null; }

  // ------------------------------------------------------------------ covers
  var coverCache = {}; var coverQueue = []; var coverBusy = 0;
  function coverUrl(book) {
    if (coverCache[book.Id]) { return coverCache[book.Id]; }
    if (book.ImageTags && book.ImageTags.Primary) {
      return (coverCache[book.Id] = Promise.resolve(PREFIX + '/Items/' + book.Id + '/Images/Primary?maxWidth=360&tag=' + book.ImageTags.Primary));
    }
    coverCache[book.Id] = new Promise(function (resolve, reject) { coverQueue.push({ book: book, resolve: resolve, reject: reject }); pumpCovers(); });
    return coverCache[book.Id];
  }
  function pumpCovers() {
    while (coverBusy < 3 && coverQueue.length) {
      (function (job) {
        coverBusy++;
        makeThumb(job.book).then(job.resolve, job.reject).then(function () { coverBusy--; pumpCovers(); });
      })(coverQueue.shift());
    }
  }
  function makeThumb(book) {
    var key = PREFIX + '/ComicsPlus/cover/' + book.Id;
    var cachesOk = 'caches' in window;
    return (cachesOk ? caches.open('comicsplus-covers-v1') : Promise.reject()).then(function (c) {
      return c.match(key).then(function (hit) { return hit ? hit.blob() : null; }).then(function (blob) {
        if (blob) { return URL.createObjectURL(blob); }
        return fetchThumb(book).then(function (b) { return c.put(key, new Response(b)).catch(function () { }).then(function () { return URL.createObjectURL(b); }); });
      });
    }).catch(function () { return fetchThumb(book).then(function (b) { return URL.createObjectURL(b); }); });
  }
  function fetchThumb(book) {
    return fetch(PREFIX + '/ComicsPlus/Books/' + book.Id + '/Pages/0', { headers: hdr() }).then(function (r) { if (!r.ok) { throw new Error('no cover'); } return r.blob(); }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var img = new Image(); var u = URL.createObjectURL(blob);
        img.onload = function () {
          var w = 320, h = Math.round(img.naturalHeight * w / img.naturalWidth);
          var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          cv.getContext('2d').drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(u);
          cv.toBlob(function (b) { b ? resolve(b) : reject(new Error('thumb')); }, 'image/jpeg', 0.82);
        };
        img.onerror = function () { URL.revokeObjectURL(u); reject(new Error('decode')); };
        img.src = u;
      });
    });
  }
  var covObs = 'IntersectionObserver' in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) { return; }
      var el = en.target; covObs.unobserve(el);
      var b = S.bookIndex[el.getAttribute('data-cover')];
      if (b) { coverUrl(b.book).then(function (u) { el.style.backgroundImage = 'url("' + u + '")'; el.classList.remove('ph'); }, function () { }); }
    });
  }, { rootMargin: '300px' }) : null;
  function wireCovers(ctx) {
    $$('[data-cover]', ctx).forEach(function (el) {
      if (covObs) { covObs.observe(el); } else { var b = S.bookIndex[el.getAttribute('data-cover')]; if (b) { coverUrl(b.book).then(function (u) { el.style.backgroundImage = 'url("' + u + '")'; }); } }
    });
  }

  // ------------------------------------------------------------------ views
  function shell(active, inner) {
    var nav = [['home', 'Home'], ['library', 'Library'], ['discover', 'Discover'], ['requests', 'Find &amp; request'], ['bookmarks', 'Bookmarks'], ['stats', 'Stats']];
    var links = '';
    if (S.cfg && S.cfg.komgaUrl) { links += '<a class="btn small" href="' + esc(S.cfg.komgaUrl) + '" target="_blank" rel="noopener">Komga</a>'; }
    if (S.cfg && S.cfg.enhanced) { links += '<a class="btn small" href="' + PREFIX + '/web/#/configurationpage?name=Jellyfin%20Enhanced" target="_top" title="Jellyfin Enhanced settings">Jellyfin Enhanced</a>'; }
    root.innerHTML = '<div class="cp-top">' + (EMBED ? '' : '<div class="cp-logo">&#128214; <b>Comics</b></div>') +
      '<nav class="cp-nav">' + nav.map(function (n) { return '<a href="#/' + n[0] + '" class="' + (active === n[0] ? 'on' : '') + '">' + n[1] + '</a>'; }).join('') + '</nav>' +
      '<div class="cp-grow"></div>' + links + (EMBED ? '' : '<a class="btn small" href="' + PREFIX + '/web/" target="_top">Back to Jellyfin</a>') + '</div><main class="cp-main">' + inner + '</main>';
  }

  function bookCard(b, opts) {
    opts = opts || {};
    var p = progressOf(b.Id); var pct = p && p.total ? Math.round(100 * (p.page + 1) / p.total) : 0;
    var badge = p && p.finished ? '<span class="badge done">&#10003;</span>' : (opts.badge ? '<span class="badge">' + esc(opts.badge) + '</span>' : '');
    return '<div class="card" data-go="#/read/' + b.Id + '"><div class="cover ph" data-cover="' + b.Id + '">' + badge +
      (pct && !(p && p.finished) ? '<div class="prog"><i style="width:' + pct + '%"></i></div>' : '') + '</div>' +
      '<div class="meta"><div class="t">' + esc(b.Name) + '</div><div class="s">' + esc(opts.sub || (S.bookIndex[b.Id] ? S.bookIndex[b.Id].series.name : '')) + (p && !p.finished && p.total ? ' &middot; p.' + (p.page + 1) + '/' + p.total : '') + '</div></div></div>';
  }
  function seriesCard(s) {
    var read = s.books.filter(function (b) { var p = progressOf(b.Id); return p && p.finished; }).length;
    return '<div class="card" data-go="#/series/' + encodeURIComponent(s.key) + '"><div class="cover ph" data-cover="' + s.books[0].Id + '"><span class="badge' + (read === s.books.length ? ' done' : '') + '">' + (read ? read + '/' : '') + s.books.length + '</span></div>' +
      '<div class="meta"><div class="t">' + esc(s.name) + '</div><div class="s">' + s.books.length + ' issue' + (s.books.length === 1 ? '' : 's') + '</div></div></div>';
  }

  function viewHome() {
    var prog = Object.keys(S.me.progress || {}).map(function (k) { var e = S.me.progress[k]; var idx = indexById(k); return idx ? { b: idx.book, p: e } : null; })
      .filter(function (x) { return x && !x.p.finished; })
      .sort(function (a, b) { return String(b.p.updatedUtc).localeCompare(String(a.p.updatedUtc)); }).slice(0, 14);
    var fresh = []; S.series.forEach(function (s) { s.books.forEach(function (b) { fresh.push(b); }); });
    fresh.sort(function (a, b) { return String(b.DateCreated).localeCompare(String(a.DateCreated)); });
    var html = '';
    if (!S.series.length) {
      html = '<div class="empty">No comics in your Jellyfin library yet.<br>' + (S.cfg.requests ? 'Try <a href="#/requests">Find &amp; request</a> to add one.' : '') + '</div>';
    } else {
      if (prog.length) { html += '<h2>Continue reading</h2><div class="hrow">' + prog.map(function (x) { return bookCard(x.b); }).join('') + '</div>'; }
      html += '<h2>New issues</h2><div class="hrow">' + fresh.slice(0, 18).map(function (b) { return bookCard(b); }).join('') + '</div>';
      html += '<h2>Your series</h2><div class="grid">' + S.series.slice(0, 12).map(seriesCard).join('') + '</div>' + (S.series.length > 12 ? '<p><a href="#/library">All ' + S.series.length + ' series &rarr;</a></p>' : '');
    }
    shell('home', html); wireCovers(root);
  }
  function indexById(k) {
    var id = String(k).replace(/-/g, '');
    for (var key in S.bookIndex) { if (key.replace(/-/g, '') === id) { return S.bookIndex[key]; } }
    return null;
  }

  function viewLibrary() {
    var html = '<div class="row" style="margin-bottom:14px"><input class="input" id="lib-q" placeholder="Filter series..."><select class="input" id="lib-sort"><option value="az">A to Z</option><option value="new">Recently added</option></select><span class="cp-sub">' + S.series.length + ' series</span></div><div class="grid" id="lib-grid"></div>';
    shell('library', html);
    function draw() {
      var q = $('#lib-q').value.trim().toLowerCase(); var sort = $('#lib-sort').value;
      var list = S.series.filter(function (s) { return !q || s.name.toLowerCase().indexOf(q) >= 0; });
      if (sort === 'new') { list = list.slice().sort(function (a, b) { return String(b.newest).localeCompare(String(a.newest)); }); }
      $('#lib-grid').innerHTML = list.length ? list.map(seriesCard).join('') : '<div class="empty">Nothing matches.</div>';
      wireCovers($('#lib-grid'));
    }
    $('#lib-q').addEventListener('input', draw); $('#lib-sort').addEventListener('change', draw); draw();
  }

  function viewSeries(key) {
    var s = S.series.filter(function (x) { return x.key === key; })[0];
    if (!s) { shell('library', '<div class="empty">That series is not in your library.</div>'); return; }
    var next = s.books.filter(function (b) { var p = progressOf(b.Id); return !(p && p.finished); })[0] || s.books[0];
    var rows = s.books.map(function (b) {
      var p = progressOf(b.Id); var pct = p && p.total ? Math.round(100 * (p.page + 1) / p.total) : 0;
      return '<div class="li" data-go="#/read/' + b.Id + '"><div class="cover ph" style="width:46px;border-radius:6px;flex:none" data-cover="' + b.Id + '"></div><div class="grow"><div class="t">' + esc(b.Name) + '</div>' +
        (p && !p.finished && p.total ? '<div class="bar" style="margin-top:6px;max-width:260px"><i style="width:' + pct + '%"></i></div>' : '') + '</div>' +
        (p && p.finished ? '<span class="chip ok">Read</span>' : p && p.total ? '<span class="chip">p.' + (p.page + 1) + '/' + p.total + '</span>' : '<span class="chip">New</span>') + '</div>';
    }).join('');
    shell('library', '<div class="row" style="margin-bottom:6px"><a href="#/library">&larr; Library</a></div><h2>' + esc(s.name) + '</h2><div class="row" style="margin-bottom:16px"><span class="cp-sub">' + s.books.length + ' issues</span>' +
      '<button class="btn primary" data-go="#/read/' + next.Id + '">' + (progressOf(next.Id) && !progressOf(next.Id).finished ? 'Continue' : 'Start') + ' reading</button></div><div class="list">' + rows + '</div>');
    wireCovers(root);
  }

  function viewBookmarks() {
    var bm = S.me.bookmarks || [];
    var html = '<h2>Bookmarks</h2>' + (bm.length ? '<div class="list">' + bm.map(function (b) {
      var idx = indexById(b.itemId);
      return '<div class="li" data-go="#/read/' + b.itemId + '?p=' + b.page + '"><div class="cover ph" style="width:46px;border-radius:6px;flex:none" ' + (idx ? 'data-cover="' + idx.book.Id + '"' : '') + '></div><div class="grow"><div class="t">' + esc(b.title || (idx ? idx.book.Name : 'Comic')) + '</div><div class="cp-sub">Page ' + (b.page + 1) + (b.note ? ' &middot; ' + esc(b.note) : '') + '</div></div>' +
        '<button class="btn small" data-act="delbm" data-id="' + esc(b.id) + '">Remove</button></div>';
    }).join('') + '</div>' : '<div class="empty">No bookmarks yet. Press <b>B</b> or the bookmark button while reading.</div>');
    shell('bookmarks', html); wireCovers(root);
  }

  function viewStats() {
    var st = S.me.stats || {};
    var days = {}; (st.days || []).forEach(function (d) { days[d] = 1; });
    var cells = ''; var now = new Date();
    for (var i = 59; i >= 0; i--) { var d = new Date(now.getTime() - i * 86400000); var k = d.toISOString().slice(0, 10); cells += '<i class="' + (days[k] ? 'on' : '') + '" title="' + k + '"></i>'; }
    shell('stats', '<h2>Your reading</h2><div class="tiles"><div class="tile"><b>' + (st.pagesRead || 0).toLocaleString() + '</b><span>pages read</span></div><div class="tile"><b>' + (st.booksFinished || 0) + '</b><span>issues finished</span></div>' +
      '<div class="tile"><b>' + fmtTime(st.seconds || 0) + '</b><span>reading time</span></div><div class="tile"><b>' + (st.streak || 0) + '</b><span>day streak</span></div></div>' +
      '<h2>Last 60 days</h2><div class="days">' + cells + '</div><p class="cp-sub">Stats are private to your account.</p>');
  }

  // ----- requests

  // ------------------------------------------------------------------ shared search (titles and creators)
  function resultCard(r, i, extra) {
    var state = r.inLibrary ? '<span class="chip ok">In library</span>' : r.requested ? '<span class="chip">Requested</span>' : '<button class="btn small primary" data-act="req" data-i="' + i + '">Request</button>';
    return '<div class="card" style="cursor:default"><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')"></div><div class="meta"><div class="t" title="' + esc(r.description) + '">' + esc(r.name) + '</div><div class="s">' + esc(r.publisher) + ' &middot; ' + esc(r.year) + ' &middot; ' + r.issues + ' issue' + (r.issues === 1 ? '' : 's') + '</div>' + (extra || '') + '<div style="margin-top:8px">' + state + '</div></div></div>';
  }
  function runSearch(q, box) {
    box.innerHTML = '<div class="cp-sub">Searching... this can take up to 30 seconds.</div>';
    var enc = encodeURIComponent(q), none = { name: null, items: [] };
    var creatorP = S.cfg.discover ? api('GET', '/ComicsPlus/Creator?q=' + enc).catch(function () { return none; }) : Promise.resolve(none);
    var titleP = api('GET', '/ComicsPlus/Search?q=' + enc).catch(function (x) { return { error: x.message }; });
    var token = box._tok = (box._tok || 0) + 1;
    Promise.all([titleP, creatorP]).then(function (r) {
      if (box._tok !== token) { return; }
      box._q = q; box._titles = Array.isArray(r[0]) ? r[0] : []; box._err = r[0] && r[0].error; box._cr = r[1] || none; box._crPub = 'All';
      drawSearch(box);
    });
  }
  function drawSearch(box) {
    var q = box._q, cr = box._cr, flat = [], html = '';
    var hasCr = cr && cr.name && cr.items && cr.items.length;
    if (hasCr) {
      var pubs = {}; cr.items.forEach(function (r) { var k = r.publisher || 'Other'; pubs[k] = (pubs[k] || 0) + 1; });
      var names = Object.keys(pubs).sort(function (a, b) { return pubs[b] - pubs[a]; });
      if (box._crPub !== 'All' && !pubs[box._crPub]) { box._crPub = 'All'; }
      html += '<h2>' + (cr.exact ? 'Series by ' : 'Closest creator match: ') + esc(cr.name) + '</h2>' + (cr.exact ? '' : '<div class="cp-sub">Showing results for "' + esc(cr.name) + '" instead of "' + esc(q) + '".</div>');
      html += '<div class="row" style="margin:8px 0 12px;flex-wrap:wrap">' + ['All'].concat(names.slice(0, 10)).map(function (p) { return '<button class="btn small' + (box._crPub === p ? ' primary' : '') + '" data-cpub="' + esc(p) + '">' + esc(p) + '</button>'; }).join('') + '</div>';
      var shownCr = cr.items.filter(function (r) { return box._crPub === 'All' || (r.publisher || 'Other') === box._crPub; });
      html += '<div class="grid">' + shownCr.map(function (r) { flat.push(r); return resultCard(r, flat.length - 1); }).join('') + '</div>';
    }
    var ids = {}; if (hasCr) { cr.items.forEach(function (r) { ids[r.comicId] = 1; }); }
    var titles = box._titles.filter(function (r) { return !ids[r.comicId]; });
    if (titles.length) {
      html += (hasCr ? '<h2 style="margin-top:28px">Series matching "' + esc(q) + '"</h2>' : '') + '<div class="grid">' + titles.map(function (r) { flat.push(r); return resultCard(r, flat.length - 1); }).join('') + '</div>';
    }
    if (!hasCr && !titles.length) { html = '<div class="empty">' + (box._err ? esc(box._err) : 'Nothing found for "' + esc(q) + '". Try a series title or a writer or artist name.') + '</div>'; }
    box._results = flat; box.innerHTML = html;
  }

  function viewRequests() {
    var off = !S.cfg.requests;
    var html = '<h2>Find and request comics</h2>';
    if (off) { html += '<div class="empty">' + esc(S.cfg.requestsOff || 'Requests are not available.') + '</div>'; }
    else {
      html += '<form id="rq-form" class="row" style="margin-bottom:6px"><input class="input" id="rq-q" style="flex:1;max-width:520px" placeholder="Search by title, writer or artist, e.g. Jonathan Hickman" autofocus><button class="btn primary">Search</button></form>' +
        '<div class="cp-sub">Requests are accepted automatically and download in the background. ' + (S.cfg.dailyLimit ? 'Up to ' + S.cfg.dailyLimit + ' per day.' : '') + '</div><div id="rq-res" style="margin-top:16px"></div>';
    }
    html += '<h2>' + (S.cfg.isAdmin ? 'Requests <label class="cp-sub" style="font-weight:400"><input type="checkbox" id="rq-all"> show everyone\'s</label>' : 'Your requests') + '</h2><div id="rq-list"><div class="cp-sub">Loading...</div></div>';
    shell('requests', html);
    if (!off) {
      $('#rq-form').addEventListener('submit', function (e) {
        e.preventDefault(); var q = $('#rq-q').value.trim(); if (q.length < 2) { return; }
        runSearch(q, $('#rq-res'));
      });
    }
    var allBox = $('#rq-all'); if (allBox) { allBox.addEventListener('change', loadRequests); }
    loadRequests();
    clearInterval(S.reqTimer); S.reqTimer = setInterval(function () { if (location.hash.indexOf('#/requests') === 0 && !RD) { loadRequests(); } else { clearInterval(S.reqTimer); } }, 15000);
  }
  function loadRequests() {
    var all = $('#rq-all') && $('#rq-all').checked; var box = $('#rq-list'); if (!box) { return; }
    api('GET', '/ComicsPlus/Requests' + (all ? '?all=true' : '')).then(function (list) {
      if (!$('#rq-list')) { return; }
      if (!list.length) { box.innerHTML = '<div class="empty">No requests yet.</div>'; return; }
      box.innerHTML = list.map(function (r) {
        var pct = r.total ? Math.round(100 * r.have / r.total) : 0; var chip, line;
        if (r.stage === 'Failed') { chip = '<span class="chip bad">Failed</span>'; line = r.message; }
        else if (r.done) { chip = '<span class="chip ok">Ready to read</span>'; line = r.have + ' of ' + r.total + ' issues downloaded.'; }
        else if (r.stage === 'Queued') { chip = '<span class="chip warn">Downloading</span>'; line = (r.total ? r.have + ' of ' + r.total + ' issues downloaded. ' : '') + (r.message || ''); }
        else { chip = '<span class="chip warn">Adding</span>'; line = r.message; }
        return '<div class="rq"><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')"></div><div><h3>' + esc(r.name) + ' <span class="cp-sub">' + esc(r.year) + '</span></h3><div class="row">' + chip + '<span class="cp-sub">' + esc(r.publisher) + (all ? ' &middot; ' + esc(r.userName) : '') + '</span></div><p>' + esc(line) + '</p>' +
          (r.total ? '<div class="bar"><i style="width:' + pct + '%"></i></div>' : '') + '</div></div>';
      }).join('');
    }).catch(function (x) { if ($('#rq-list')) { $('#rq-list').innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }


  // ------------------------------------------------------------------ discover (new and upcoming series)
  function viewDiscover() {
    S.dc = S.dc || { mode: 'new', pub: 'Marvel', data: {} };
    var off = !S.cfg.requests ? S.cfg.requestsOff : !S.cfg.discover ? 'Discover is not set up yet. An admin needs to add a ComicVine API key in the Comics Plus settings.' : null;
    if (off) { shell('discover', '<h1>Discover</h1><div class="empty">' + esc(off) + '</div>'); return; }
    shell('discover', '<h1>Discover</h1><div class="cp-sub">Series with new or upcoming issues. Requests are accepted automatically.</div>' +
      '<form id="dc-form" class="row" style="margin:12px 0 6px"><input class="input" id="dc-q" style="flex:1;max-width:520px" placeholder="Search by title, writer or artist, e.g. Jonathan Hickman"><button class="btn primary">Search</button><button type="button" class="btn" id="dc-clear" style="display:none">Back to browsing</button></form><div class="row" id="dc-modes" style="margin:12px 0 6px"></div><div class="row" id="dc-pubs" style="margin-bottom:12px;flex-wrap:wrap"></div><div id="dc-res"><div class="cp-sub">Loading...</div></div>');
    $('#dc-form').addEventListener('submit', function (e) {
      e.preventDefault(); var q = $('#dc-q').value.trim(); if (q.length < 2) { return; }
      S.dc.q = q; $('#dc-modes').style.display = 'none'; $('#dc-pubs').style.display = 'none'; $('#dc-clear').style.display = ''; runSearch(q, $('#dc-res'));
    });
    $('#dc-clear').addEventListener('click', function () { S.dc.q = ''; $('#dc-q').value = ''; viewDiscover(); });
    S.dc.q = '';
    drawDiscover();
    var mode = S.dc.mode;
    if (S.dc.data[mode]) { return; }
    api('GET', '/ComicsPlus/Discover?mode=' + mode).then(function (list) { S.dc.data[mode] = list; if (location.hash.indexOf('#/discover') === 0) { drawDiscover(); } })
      .catch(function (x) { var b = $('#dc-res'); if (b) { b.innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }
  function drawDiscover() {
    var D = S.dc, list = D.data[D.mode];
    $('#dc-modes').innerHTML = [['new', 'New releases'], ['upcoming', 'Coming soon']].map(function (m) { return '<button class="btn small' + (D.mode === m[0] ? ' primary' : '') + '" data-dmode="' + m[0] + '">' + m[1] + '</button>'; }).join('');
    var box = $('#dc-res');
    if (!list) { $('#dc-pubs').innerHTML = ''; box.innerHTML = '<div class="cp-sub">Loading from ComicVine...</div>'; return; }
    var counts = {}; list.forEach(function (r) { var k = r.publisher || 'Other'; counts[k] = (counts[k] || 0) + 1; });
    var pubs = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    if (D.pub !== 'All' && !counts[D.pub]) { D.pub = 'All'; }
    $('#dc-pubs').innerHTML = ['All'].concat(pubs.slice(0, 12)).map(function (p) { return '<button class="btn small' + (D.pub === p ? ' primary' : '') + '" data-dpub="' + esc(p) + '">' + esc(p) + (p === 'All' ? ' (' + list.length + ')' : ' (' + counts[p] + ')') + '</button>'; }).join('');
    var shown = list.filter(function (r) { return D.pub === 'All' || (r.publisher || 'Other') === D.pub; });
    if (!shown.length) { box.innerHTML = '<div class="empty">Nothing here right now.</div>'; return; }
    box._results = shown;
    box.innerHTML = '<div class="grid">' + shown.map(function (r, i) {
      var state = r.inLibrary ? '<span class="chip ok">In library</span>' : r.requested ? '<span class="chip">Requested</span>' : '<button class="btn small primary" data-act="req" data-i="' + i + '">Request</button>';
      return '<div class="card" style="cursor:default"><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')"></div><div class="meta"><div class="t" title="' + esc(r.description) + '">' + esc(r.name) + '</div><div class="s">' + esc(r.publisher) + ' &middot; ' + esc(r.year) + ' &middot; ' + r.issues + ' issue' + (r.issues === 1 ? '' : 's') + '</div><div class="s">' + (D.mode === 'new' ? 'Out ' : 'Due ') + esc(r.date) + '</div><div style="margin-top:8px">' + state + '</div></div></div>';
    }).join('') + '</div>';
  }

  // ------------------------------------------------------------------ router
  function route() {
    var h = location.hash || '#/home'; var m;
    if ((m = /^#\/read\/([0-9a-f-]+)(?:\?p=(\d+))?/i.exec(h))) {
      if (!RD || RD.id !== m[1]) { openReader(m[1], m[2] != null ? parseInt(m[2], 10) : null); }
      return;
    }
    if (RD) { closeReader(false); }
    S.lastHash = h;
    clearInterval(S.reqTimer);
    window.scrollTo(0, 0);
    if (/^#\/library/.test(h)) { viewLibrary(); }
    else if ((m = /^#\/series\/(.+)$/.exec(h))) { viewSeries(decodeURIComponent(m[1])); }
    else if (/^#\/discover/.test(h)) { viewDiscover(); }
    else if (/^#\/requests/.test(h)) { viewRequests(); }
    else if (/^#\/bookmarks/.test(h)) { viewBookmarks(); }
    else if (/^#\/stats/.test(h)) { viewStats(); }
    else { viewHome(); }
  }
  root.addEventListener('click', function (e) {
    var go = e.target.closest('[data-go]'); var act = e.target.closest('[data-act]');
    var cp = e.target.closest('[data-cpub]');
    if (cp) { var cbox = cp.closest('#rq-res, #dc-res'); if (cbox) { cbox._crPub = cp.getAttribute('data-cpub'); drawSearch(cbox); } return; }
    var dm = e.target.closest('[data-dmode]'), dp = e.target.closest('[data-dpub]');
    if (dm || dp) { if (dm) { S.dc.mode = dm.getAttribute('data-dmode'); viewDiscover(); } else { S.dc.pub = dp.getAttribute('data-dpub'); drawDiscover(); } return; }
    if (act) {
      var a = act.getAttribute('data-act');
      if (a === 'delbm') { e.stopPropagation(); api('DELETE', '/ComicsPlus/Bookmarks/' + act.getAttribute('data-id')).then(refreshMe).then(route); return; }
      if (a === 'req') {
        e.stopPropagation(); var box = act.closest('#rq-res, #dc-res'); var r = box._results[parseInt(act.getAttribute('data-i'), 10)];
        act.disabled = true; act.textContent = 'Requesting...';
        api('POST', '/ComicsPlus/Requests', { comicId: r.comicId, name: r.name, year: r.year, publisher: r.publisher, image: r.image }).then(function (res) {
          act.outerHTML = '<span class="chip ok">Requested</span>'; toast(res.already ? 'Already requested.' : 'Requested. It is downloading now.'); loadRequests();
        }).catch(function (x) { act.disabled = false; act.textContent = 'Request'; toast(x.message); });
        return;
      }
    }
    if (go) { location.hash = go.getAttribute('data-go'); }
  });

  // ------------------------------------------------------------------ reader
  function openReader(id, startPage) {
    var entry = S.bookIndex[id] || indexById(id);
    var norm = String(id).replace(/-/g, '');
    RD = { id: id, norm: norm, entry: entry, count: 0, page: 0, spread: [0], dims: [], urls: {}, stack: [], nav: 0, ui: true, panel: false, zoom: false, saveTimer: null,
      tick: Date.now(), dirty: false, playedSent: false, ended: false, settings: JSON.parse(JSON.stringify(S.me.settings)), observers: [], keyFn: null };
    clearInterval(S.reqTimer);
    var el = document.createElement('div'); el.id = 'rd';
    el.innerHTML = '<div class="rd-stage"><div class="rd-msg">Opening...</div></div>' +
      '<div class="rd-zone l" data-z="-1"><span class="hint">&#8249;</span></div><div class="rd-zone r" data-z="1"><span class="hint">&#8250;</span></div>' +
      '<div class="rd-bar top"><button class="ib" data-r="close" title="Close (Esc)">&#10005;</button><div class="rd-title"></div>' +
      '<button class="ib" data-r="bm" title="Bookmark (B)">&#128278;</button><button class="ib" data-r="settings" title="Reader settings">&#9881;</button></div>' +
      '<div class="rd-bar bottom"><div class="rd-slider"><span class="cp-sub" data-r="l1" style="min-width:34px"></span><input type="range" min="0" max="0" value="0" data-r="slider"><span class="cp-sub" data-r="l2" style="min-width:34px;text-align:right"></span></div></div>';
    document.body.appendChild(el); RD.el = el; document.body.style.overflow = 'hidden';
    bindReader();
    $('.rd-title', el).innerHTML = esc(entry ? entry.book.Name : 'Comic') + (entry ? '<small>' + esc(entry.series.name) + '</small>' : '');
    api('GET', '/ComicsPlus/Books/' + norm + '/Info').then(function (info) {
      if (!RD || RD.id !== id) { return; }
      RD.count = info.pageCount;
      if (!RD.count) { throw new Error('This comic has no readable pages.'); }
      var sl = $('[data-r=slider]', el); sl.max = RD.count - 1;
      var p = progressOf(id); var start = startPage;
      if (start == null) { start = p && !p.finished ? p.page : 0; }
      applySettingsUi();
      if (TV) { RD.ui = false; RD.el.classList.add('ui-off'); toast('OK or right: next page. Left: back. Up: controls. Down: settings. Back: close.'); }
      return showPage(clamp(start, 0, RD.count - 1));
    }).catch(function (x) { if (RD) { $('.rd-stage', RD.el).innerHTML = '<div class="rd-msg">' + esc(x.message) + '<br><br><button class="btn" data-r="close">Close</button></div>'; } });
  }

  function closeReader(silent) {
    if (!RD) { return; }
    var r = RD; saveProgress(true);
    clearTimeout(r.saveTimer); document.removeEventListener('keydown', r.keyFn, true); document.removeEventListener('visibilitychange', r.visFn); window.removeEventListener('pagehide', r.hideFn);
    r.observers.forEach(function (o) { o.disconnect(); });
    Object.keys(r.urls).forEach(function (k) { r.urls[k].then(function (u) { URL.revokeObjectURL(u); }, function () { }); });
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () { }); }
    r.el.remove(); document.body.style.overflow = ''; RD = null;
    if (!silent) { refreshMe().then(function () { if (!RD) { route(); } }).catch(function () { }); }
    if (!silent && /^#\/read\//.test(location.hash)) { location.hash = S.lastHash || '#/home'; }
  }

  function bindReader() {
    var el = RD.el; var r = RD;
    el.addEventListener('click', function (e) {
      var z = e.target.closest('[data-z]'); var b = e.target.closest('[data-r]');
      if (b) {
        var a = b.getAttribute('data-r');
        if (a === 'close') { history.length > 1 && /^#\/read\//.test(location.hash) ? history.back() : closeReader(false); }
        else if (a === 'bm') { toggleBookmark(); }
        else if (a === 'settings') { togglePanel(); }
        else if (a === 'next-issue') { gotoIssue(1); }
        else if (a === 'again') { r.ended = false; var ed = $('.rd-end', el); ed && ed.remove(); showPage(0); }
        else if (a === 'series') { closeReader(false); if (r.entry) { location.hash = '#/series/' + encodeURIComponent(r.entry.series.key); } }
        return;
      }
      if (z) { var dir = parseInt(z.getAttribute('data-z'), 10); step(dir); return; }
      if (e.target.closest('.rd-panel') || e.target.closest('.rd-bar') || e.target.closest('.rd-end')) { return; }
      if (r.panel) { togglePanel(); return; }
      r.ui = !r.ui; el.classList.toggle('ui-off', !r.ui);
    });
    $('[data-r=slider]', el).addEventListener('input', function (e) { var v = parseInt(e.target.value, 10); showPage(v); });
    var tx = 0, ty = 0, tt = 0;
    el.addEventListener('touchstart', function (e) { if (e.touches.length === 1) { tx = e.touches[0].clientX; ty = e.touches[0].clientY; tt = Date.now(); } }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (r.zoom || r.settings.mode === 'scroll' || !e.changedTouches.length) { return; }
      var dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
      if (Math.abs(dx) > 55 && Math.abs(dy) < Math.abs(dx) * 0.6 && Date.now() - tt < 700) { step(dx < 0 ? 1 : -1); }
    }, { passive: true });
    r.keyFn = function (e) {
      if (!RD || e.ctrlKey || e.metaKey || e.altKey) { return; }
      var t = e.target; if (t && (t.tagName === 'INPUT' && t.type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) { return; }
      var k = e.key; var used = true; var kc = e.keyCode;
      // TV remote (Tizen/webOS): D-pad turns pages, OK = next, Back = close, Up = controls, Down = settings.
      if (RD.panel && /^Arrow/.test(k) || (RD.ended && (k === 'Enter' || /^Arrow/.test(k)))) { return; }
      if (kc === 10009 || k === 'XF86Back' || (TV && k === 'Backspace')) { if (RD.panel) { togglePanel(); } else { history.length > 1 && /^#\/read\//.test(location.hash) ? history.back() : closeReader(false); } e.preventDefault(); e.stopPropagation(); return; }
      if (kc === 415 || kc === 417 || kc === 427 || k === 'MediaPlay' || k === 'MediaTrackNext' || (TV && k === 'Enter')) { advance(1); e.preventDefault(); e.stopPropagation(); return; }
      if (kc === 412 || kc === 428 || k === 'MediaTrackPrevious' || k === 'MediaRewind') { advance(-1); e.preventDefault(); e.stopPropagation(); return; }
      if (TV && k === 'ArrowUp') { RD.ui = !RD.ui; RD.el.classList.toggle('ui-off', !RD.ui); e.preventDefault(); e.stopPropagation(); return; }
      if (TV && k === 'ArrowDown') { togglePanel(); var f = $('.rd-panel button', RD.el); if (f) { f.focus(); } e.preventDefault(); e.stopPropagation(); return; }
      if (k === 'ArrowRight') { step(1); } else if (k === 'ArrowLeft') { step(-1); }
      else if (k === ' ' || k === 'PageDown') { advance(e.shiftKey ? -1 : 1); } else if (k === 'PageUp') { advance(-1); }
      else if (k === 'Home') { showPage(0); } else if (k === 'End') { showPage(RD.count - 1); }
      else if (k === 'Escape') { if (RD.panel) { togglePanel(); } else { history.length > 1 && /^#\/read\//.test(location.hash) ? history.back() : closeReader(false); } }
      else if (k === 'f' || k === 'F') { toggleFullscreen(); } else if (k === 'b' || k === 'B') { toggleBookmark(); }
      else if (k === 'd' || k === 'D') { setSetting('mode', RD.settings.mode === 'double' ? 'single' : 'double'); }
      else if (k === 'r' || k === 'R') { setSetting('rtl', !RD.settings.rtl); } else if (k === 'n' || k === 'N') { setSetting('night', !RD.settings.night); }
      else if (k === 'z' || k === 'Z') { toggleZoom(); } else if (k === 's' || k === 'S') { togglePanel(); } else if (k === 'h' || k === 'H') { r.ui = !r.ui; r.el.classList.toggle('ui-off', !r.ui); }
      else { used = false; }
      if (used) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener('keydown', r.keyFn, true);
    r.visFn = function () { if (document.hidden) { saveProgress(true); } else { r.tick = Date.now(); } };
    r.hideFn = function () { saveProgress(true); };
    document.addEventListener('visibilitychange', r.visFn); window.addEventListener('pagehide', r.hideFn);
  }

  // dir: +1 = visually right, -1 = visually left
  function step(dir) {
    if (!RD || RD.settings.mode === 'scroll' || RD.zoom) { return; }
    advance(RD.settings.rtl ? -dir : dir);
  }
  // forward = +1 (next page), -1 (previous)
  function advance(fwd) {
    if (!RD || RD.ended) { return; }
    if (RD.settings.mode === 'scroll') { var sc = $('.rd-scroll', RD.el); if (sc) { sc.scrollBy({ top: fwd * sc.clientHeight * 0.85, behavior: 'smooth' }); } return; }
    if (fwd > 0) {
      var last = RD.spread[RD.spread.length - 1];
      if (last + 1 >= RD.count) { showEnd(); return; }
      RD.stack.push(RD.page); showPage(last + 1, true);
    } else {
      if (RD.page === 0) { return; }
      if (RD.stack.length) { showPage(RD.stack.pop(), true); return; }
      var t = RD.page - 1;
      if (RD.settings.mode === 'double' && RD.page - 2 >= 0) {
        Promise.all([ensureDim(RD.page - 2), ensureDim(RD.page - 1)]).then(function () { var sp = spreadAt(RD.page - 2); showPage(sp.length === 2 ? RD.page - 2 : RD.page - 1, true); });
      } else { showPage(t, true); }
    }
  }

  function pageUrl(i) {
    if (!RD || i < 0 || i >= RD.count) { return Promise.reject(new Error('range')); }
    var m = RD.urls; var id = RD.norm;
    if (!m[i]) {
      m[i] = fetch(PREFIX + '/ComicsPlus/Books/' + id + '/Pages/' + i, { headers: hdr() }).then(function (r) { if (!r.ok) { throw new Error('page ' + r.status); } return r.blob(); }).then(function (b) { return URL.createObjectURL(b); });
      m[i].catch(function () { delete m[i]; });
    }
    return m[i];
  }
  function ensureDim(i) {
    if (!RD || i < 0 || i >= RD.count || RD.dims[i]) { return Promise.resolve(); }
    var r = RD;
    return pageUrl(i).then(function (u) {
      return new Promise(function (res) { var im = new Image(); im.onload = function () { r.dims[i] = { w: im.naturalWidth, h: im.naturalHeight }; res(); }; im.onerror = function () { r.dims[i] = { w: 1, h: 1.4 }; res(); }; im.src = u; });
    }).catch(function () { r.dims[i] = { w: 1, h: 1.4 }; });
  }
  function isWide(i) { var d = RD.dims[i]; return !!d && d.w > d.h * 1.05; }
  function spreadAt(p) {
    var s = RD.settings;
    if (s.mode !== 'double') { return [p]; }
    if (p === 0 && s.coverAlone) { return [p]; }
    if (isWide(p)) { return [p]; }
    if (p + 1 < RD.count && !isWide(p + 1)) { return [p, p + 1]; }
    return [p];
  }

  function showPage(p, fromStep) {
    if (!RD) { return Promise.resolve(); }
    var r = RD; var token = ++r.nav; p = clamp(p, 0, r.count - 1);
    if (!fromStep) { r.stack = []; }
    r.ended = false; var ed = $('.rd-end', r.el); if (ed) { ed.remove(); }
    if (r.settings.mode === 'scroll') { renderScroll(p); return Promise.resolve(); }
    var oldScroll = $('.rd-scroll', r.el); if (oldScroll) { oldScroll.remove(); r.observers.forEach(function (o) { o.disconnect(); }); r.observers = []; }
    var need = [ensureDim(p)]; if (r.settings.mode === 'double' && p + 1 < r.count) { need.push(ensureDim(p + 1)); }
    return Promise.all(need).then(function () {
      if (!RD || token !== r.nav) { return; }
      var sp = spreadAt(p); r.page = p; r.spread = sp;
      return Promise.all(sp.map(pageUrl)).then(function (urls) {
        if (!RD || token !== r.nav) { return; }
        var stage = $('.rd-stage', r.el); stage.className = 'rd-stage' + (r.zoom ? ' zoom' : '');
        var order = urls.map(function (u, i) { return { u: u, i: sp[i] }; }); if (r.settings.rtl) { order.reverse(); }
        var fit = r.settings.fit === 'width' ? ' fit-width' : r.settings.fit === 'height' ? ' fit-height' : '';
        stage.innerHTML = '<div class="rd-pages' + (sp.length > 1 ? ' two' : '') + fit + '">' + order.map(function (o) { return '<img alt="Page ' + (o.i + 1) + '" draggable="false" src="' + o.u + '">'; }).join('') + '</div>';
        updateChrome(); prefetch(); markDirty();
      });
    }).catch(function () { if (RD && token === r.nav) { $('.rd-stage', r.el).innerHTML = '<div class="rd-msg">Could not load this page. <button class="btn" onclick="location.reload()">Reload</button></div>'; } });
  }
  function prefetch() {
    var p = RD.page; var hi = p + (RD.spread.length) + 4;
    for (var i = p + RD.spread.length; i <= hi && i < RD.count; i++) { (function (k) { ensureDim(k); })(i); }
    if (p > 0) { ensureDim(p - 1); }
    Object.keys(RD.urls).forEach(function (k) {
      var n = parseInt(k, 10);
      if (n < p - 4 || n > hi + 4) { var pr = RD.urls[k]; delete RD.urls[k]; pr.then(function (u) { URL.revokeObjectURL(u); }, function () { }); }
    });
  }
  function updateChrome() {
    var r = RD; var sp = r.spread; var shown = sp.length > 1 ? (sp[0] + 1) + '-' + (sp[1] + 1) : String(sp[0] + 1);
    var title = $('.rd-title small', r.el); if (title) { title.textContent = (r.entry ? r.entry.series.name + ' \u00b7 ' : '') + 'page ' + shown + ' of ' + r.count; }
    var sl = $('[data-r=slider]', r.el); sl.value = r.page; sl.parentNode.classList.toggle('rtl', !!r.settings.rtl);
    $('[data-r=l1]', r.el).textContent = r.settings.rtl ? r.count : 1; $('[data-r=l2]', r.el).textContent = r.settings.rtl ? 1 : r.count;
    var bm = (S.me.bookmarks || []).some(function (b) { return b.itemId === r.norm && sp.indexOf(b.page) >= 0; });
    $('[data-r=bm]', r.el).classList.toggle('on', bm);
    applyNight();
  }
  function applyNight() {
    var s = RD.settings; var st = $('.rd-stage', RD.el) || RD.el; var sc = $('.rd-scroll', RD.el);
    var f = s.night ? 'brightness(' + (1 - s.dim / 100) + ') sepia(' + (s.warm / 100 * 0.65) + ')' : '';
    [st, sc].forEach(function (x) { if (x) { x.style.filter = f; } });
  }

  // continuous vertical mode
  function renderScroll(p) {
    var r = RD; r.page = p; r.spread = [p]; r.observers.forEach(function (o) { o.disconnect(); }); r.observers = [];
    var stage = $('.rd-stage', r.el); stage.innerHTML = '';
    var old = $('.rd-scroll', r.el); if (old) { old.remove(); }
    var sc = document.createElement('div'); sc.className = 'rd-scroll'; var html = '';
    for (var i = 0; i < r.count; i++) { html += '<div class="wp" data-i="' + i + '"></div>'; }
    sc.innerHTML = html; r.el.insertBefore(sc, stage.nextSibling);
    var load = new IntersectionObserver(function (es) {
      es.forEach(function (en) {
        if (!en.isIntersecting) { return; } var w = en.target; load.unobserve(w); var i = parseInt(w.getAttribute('data-i'), 10);
        pageUrl(i).then(function (u) { w.style.minHeight = '0'; w.innerHTML = '<img alt="Page ' + (i + 1) + '" src="' + u + '">'; });
      });
    }, { root: sc, rootMargin: '1800px 0px' });
    var seen = new IntersectionObserver(function (es) {
      es.forEach(function (en) { if (en.isIntersecting) { r.page = parseInt(en.target.getAttribute('data-i'), 10); r.spread = [r.page]; updateChrome(); markDirty(); } });
    }, { root: sc, rootMargin: '-45% 0px -45% 0px' });
    r.observers.push(load, seen);
    $$('.wp', sc).forEach(function (w) { load.observe(w); seen.observe(w); });
    var target = $('.wp[data-i="' + p + '"]', sc); if (target) { target.scrollIntoView(); }
    updateChrome(); markDirty();
  }

  // ----- end of issue
  function showEnd() {
    var r = RD; r.ended = true; saveProgress(true, true);
    var nxt = nextIssue(1);
    var d = document.createElement('div'); d.className = 'rd-end';
    d.innerHTML = '<div><h3>End of issue</h3><div class="cp-sub" style="margin-bottom:16px">' + esc(r.entry ? r.entry.book.Name : '') + '</div>' +
      (nxt ? '<button class="btn primary" data-r="next-issue" style="margin:4px">Next: ' + esc(nxt.Name) + '</button>' : '') +
      '<button class="btn" data-r="again" style="margin:4px">Read again</button><button class="btn" data-r="series" style="margin:4px">Back to series</button></div>';
    r.el.appendChild(d);
  }
  function nextIssue(d) { var e = RD && RD.entry; if (!e) { return null; } return e.series.books[e.idx + d] || null; }
  function gotoIssue(d) { var n = nextIssue(d); if (!n) { return; } saveProgress(true); var h = '#/read/' + n.Id; closeReaderQuiet(); location.hash = h; }
  function closeReaderQuiet() { var h = S.lastHash; closeReader(true); S.lastHash = h; }

  // ----- save progress
  function markDirty() { if (!RD) { return; } RD.dirty = true; clearTimeout(RD.saveTimer); RD.saveTimer = setTimeout(function () { saveProgress(false); }, 1500); }
  function saveProgress(final, finished) {
    var r = RD; if (!r || !r.count || (!r.dirty && !finished)) { return; }
    var now = Date.now(); var secs = Math.min(120, Math.round((now - r.tick) / 1000)); r.tick = now; r.dirty = false;
    var lastShown = r.spread[r.spread.length - 1]; var page = finished || lastShown >= r.count - 1 ? r.count - 1 : r.page;
    var prev = progressOf(r.id) || {};
    S.me.progress[r.norm] = { page: page, total: r.count, finished: page >= r.count - 1 || !!prev.finished, updatedUtc: new Date().toISOString() };
    api('PUT', '/ComicsPlus/Progress/' + r.norm, { page: page, total: r.count, seconds: secs }, final).catch(function () { });
    if (page >= r.count - 1 && !r.playedSent && S.auth) {
      r.playedSent = true;
      fetch(PREFIX + '/Users/' + S.auth.userId + '/PlayedItems/' + r.id, { method: 'POST', headers: hdr(), keepalive: true }).catch(function () { });
    }
  }

  // ----- bookmarks / settings / panel
  function toggleBookmark() {
    var r = RD; var here = (S.me.bookmarks || []).filter(function (b) { return b.itemId === r.norm && r.spread.indexOf(b.page) >= 0; });
    var p = here.length ? api('DELETE', '/ComicsPlus/Bookmarks/' + here[0].id) : api('POST', '/ComicsPlus/Bookmarks', { itemId: r.norm, title: r.entry ? r.entry.book.Name : '', page: r.spread[0], note: '' });
    p.then(refreshMe).then(function () { if (RD) { updateChrome(); toast(here.length ? 'Bookmark removed' : 'Bookmarked page ' + (r.spread[0] + 1)); } }).catch(function (x) { toast(x.message); });
  }
  var settingsTimer = null;
  function setSetting(k, v) {
    var r = RD; r.settings[k] = v; applySettingsUi();
    clearTimeout(settingsTimer); settingsTimer = setTimeout(function () { api('PUT', '/ComicsPlus/Settings', r.settings).then(function (s) { S.me.settings = s; }).catch(function () { }); }, 700);
    if (k === 'night' || k === 'dim' || k === 'warm') { applyNight(); return; }
    r.stack = []; showPage(r.page);
  }
  function toggleZoom() { var r = RD; if (r.settings.mode === 'scroll') { return; } r.zoom = !r.zoom; var st = $('.rd-stage', r.el); st.classList.toggle('zoom', r.zoom); toast(r.zoom ? 'Zoom on: drag to look around. Press Z to leave.' : 'Zoom off'); }
  function toggleFullscreen() { if (document.fullscreenElement) { document.exitFullscreen(); } else if (RD.el.requestFullscreen) { RD.el.requestFullscreen().catch(function () { toast('Full screen is not allowed here.'); }); } }
  function togglePanel() {
    var r = RD; r.panel = !r.panel; var old = $('.rd-panel', r.el); if (old) { old.remove(); }
    $('[data-r=settings]', r.el).classList.toggle('on', r.panel);
    if (!r.panel) { return; }
    var s = r.settings; var p = document.createElement('div'); p.className = 'rd-panel';
    function seg(key, opts) { return '<div class="seg">' + opts.map(function (o) { return '<button data-k="' + key + '" data-v="' + o[0] + '" class="' + (String(s[key]) === String(o[0]) ? 'on' : '') + '">' + o[1] + '</button>'; }).join('') + '</div>'; }
    p.innerHTML = '<h4>Layout</h4>' + seg('mode', [['single', 'One page'], ['double', 'Two pages'], ['scroll', 'Scroll']]) +
      '<h4>Reading direction</h4>' + seg('rtl', [[false, 'Left to right'], [true, 'Right to left (manga)']]) +
      '<h4>Fit</h4>' + seg('fit', [['fit', 'Whole page'], ['width', 'Width'], ['height', 'Height']]) +
      '<label><input type="checkbox" data-k="coverAlone" ' + (s.coverAlone ? 'checked' : '') + '> Show the cover on its own</label>' +
      '<h4>Night mode</h4><label><input type="checkbox" data-k="night" ' + (s.night ? 'checked' : '') + '> Dim and warm the page</label>' +
      '<label>Dim <input type="range" min="0" max="60" data-k="dim" value="' + s.dim + '"></label><label>Warmth <input type="range" min="0" max="100" data-k="warm" value="' + s.warm + '"></label>' +
      '<h4>More</h4><div class="row"><button class="btn small" data-x="zoom">Zoom (Z)</button><button class="btn small" data-x="full">Full screen (F)</button>' +
      (nextIssue(-1) ? '<button class="btn small" data-x="prev">Previous issue</button>' : '') + (nextIssue(1) ? '<button class="btn small" data-x="next">Next issue</button>' : '') + '</div>' +
      '<p class="cp-sub" style="margin-bottom:0">Keys: arrows turn pages, Space next, B bookmark, D two pages, R direction, N night, S settings, H hide controls.</p>';
    p.addEventListener('click', function (e) {
      var b = e.target.closest('[data-k]'); var x = e.target.closest('[data-x]');
      if (b && b.tagName === 'BUTTON') { var v = b.getAttribute('data-v'); setSetting(b.getAttribute('data-k'), v === 'true' ? true : v === 'false' ? false : v); refreshPanel(); }
      if (x) { var a = x.getAttribute('data-x'); if (a === 'zoom') { toggleZoom(); } else if (a === 'full') { toggleFullscreen(); } else if (a === 'prev') { gotoIssue(-1); } else if (a === 'next') { gotoIssue(1); } }
    });
    p.addEventListener('input', function (e) {
      var t = e.target; if (t.getAttribute('data-k') && t.type === 'range') { setSetting(t.getAttribute('data-k'), parseInt(t.value, 10)); }
    });
    p.addEventListener('change', function (e) { var t = e.target; if (t.type === 'checkbox') { setSetting(t.getAttribute('data-k'), t.checked); } });
    r.el.appendChild(p);
  }
  function refreshPanel() { if (RD && RD.panel) { RD.panel = false; togglePanel(); } }
  function applySettingsUi() { if (RD) { applyNight(); } }

  // Make cards and rows reachable with a TV remote / keyboard (Tab or D-pad), activated with Enter.
  function focusable() { $$('[data-go]:not([tabindex])', root).forEach(function (n) { n.setAttribute('tabindex', '0'); }); }
  new MutationObserver(focusable).observe(root, { childList: true, subtree: true });
  root.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.matches && e.target.matches('[data-go]')) { e.target.click(); } });

  // ------------------------------------------------------------------ boot
  function boot() {
    S.auth = loadAuth();
    if (!S.auth) { showSignIn(); return; }
    root.innerHTML = '<div class="empty">Loading your comics...</div>';
    api('GET', '/ComicsPlus/Config').then(function (c) { S.cfg = c; return refreshMe(); }).then(loadBooks).then(function () {
      window.removeEventListener('hashchange', route); window.addEventListener('hashchange', route); route();
    }).catch(function (x) { if (x.message !== 'Signed out') { root.innerHTML = '<div class="empty">Could not load Comics Plus: ' + esc(x.message) + '<br><br><button class="btn" onclick="location.reload()">Try again</button></div>'; } });
  }
  boot();
})();
