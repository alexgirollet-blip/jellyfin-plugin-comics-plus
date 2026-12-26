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
  // Remembers answers (search, creator, discover lists) in this browser so pages open instantly.
  // An old answer is shown at once and refreshed quietly in the background when it is past its time.
  function cacheKey(path) { return 'cp-c:' + (S.auth ? S.auth.userId : '') + ':' + path; }
  function clearCache() { try { Object.keys(localStorage).filter(function (k) { return k.indexOf('cp-c:') === 0; }).forEach(function (k) { localStorage.removeItem(k); }); } catch (e) { /* ignore */ } }
  function cachedApi(path, ttl, onFresh) {
    var key = cacheKey(path), hit = null;
    try { hit = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { hit = null; }
    function load() {
      return api('GET', path).then(function (d) {
        try {
          var keys = Object.keys(localStorage).filter(function (k) { return k.indexOf('cp-c:') === 0; });
          if (keys.length > 60) { keys.slice(0, keys.length - 40).forEach(function (k) { localStorage.removeItem(k); }); }
          localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: d }));
        } catch (e) { /* storage full: carry on without it */ }
        return d;
      });
    }
    if (hit && hit.d !== undefined) {
      if (Date.now() - hit.t > ttl) {
        load().then(function (d) { if (onFresh && JSON.stringify(d) !== JSON.stringify(hit.d)) { onFresh(d); } }).catch(function () { /* keep showing the old answer */ });
      }
      return Promise.resolve(hit.d);
    }
    return load();
  }
  function api(method, path, body, keepalive) {
    var opts = { method: method, headers: hdr(body ? { 'Content-Type': 'application/json' } : null), keepalive: !!keepalive };
    if (body) { opts.body = JSON.stringify(body); }
    if (method === 'POST' && path.indexOf('/ComicsPlus/Requests') === 0) { clearCache(); }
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
    var nav = [['home', 'Home'], ['library', 'Library'], ['discover', 'Discover'], ['motion', 'Motion comics'], ['requests', 'Find &amp; request'], ['bookmarks', 'Bookmarks'], ['stats', 'Stats']];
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

  var COLLECTION_RX = /\[(tpb|hc|gn)\]|compendium|omnibus|collection|library|deluxe|complete|hardcover|trade|treasury|masterworks|archives|absolute|epic/i;
  function isCollection(s) { return COLLECTION_RX.test(s.name); }
  function publisherOf(s) { var parts = String(s.key).replace(/\\/g, '/').split('/').filter(Boolean); return parts.length >= 2 ? parts[parts.length - 2] : 'Other'; }
  function viewLibrary() {
    var html = '<div class="row" style="margin-bottom:14px"><input class="input" id="lib-q" placeholder="Filter series..."><select class="input" id="lib-sort"><option value="pub">By publisher</option><option value="az">A to Z</option><option value="new">Recently added</option></select><span class="cp-sub">' + S.series.length + ' series</span></div><div id="lib-grid"></div>';
    shell('library', html);
    var saved = localStorage.getItem('cp-libsort'); if (saved) { $('#lib-sort').value = saved; }
    function cards(list) { return '<div class="grid">' + list.map(seriesCard).join('') + '</div>'; }
    function draw() {
      var q = $('#lib-q').value.trim().toLowerCase(); var sort = $('#lib-sort').value;
      localStorage.setItem('cp-libsort', sort);
      var list = S.series.filter(function (s) { return !q || s.name.toLowerCase().indexOf(q) >= 0; });
      var out;
      if (!list.length) { out = '<div class="empty">Nothing matches.</div>'; }
      else if (sort === 'pub') {
        var by = {}; list.forEach(function (s) { (by[publisherOf(s)] = by[publisherOf(s)] || []).push(s); });
        out = Object.keys(by).sort(natural).map(function (pub) {
          var all = by[pub].slice().sort(function (a, b) { return natural(a.name, b.name); });
          var series = all.filter(function (s) { return !isCollection(s); }), cols = all.filter(isCollection);
          return '<h2>' + esc(pub) + ' <span class="cp-sub" style="font-weight:400">' + all.length + '</span></h2>' + (series.length ? cards(series) : '') +
            (cols.length ? '<h3 style="margin:18px 0 8px;font-size:15px;opacity:.8">Collections</h3>' + cards(cols) : '');
        }).join('');
      } else {
        if (sort === 'new') { list = list.slice().sort(function (a, b) { return String(b.newest).localeCompare(String(a.newest)); }); }
        out = cards(list);
      }
      $('#lib-grid').innerHTML = out;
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
    var state = r.inLibrary ? '<span class="chip ok">In library</span>' : r.requested ? '<span class="chip">Requested</span>' : '<button class="btn small primary" data-act="req" data-i="' + i + '">' + (r.available === false ? 'Request anyway' : 'Request') + '</button>';
    if (r.collection && r.available !== undefined && r.available !== null) { extra = (extra || '') + '<div class="s" style="margin-top:4px;' + (r.available ? 'color:#6cc070' : 'color:#e0a040') + '">' + (r.available ? 'Available to download' : 'Not found on GetComics yet, may not download') + '</div>'; }
    return '<div class="card"' + (r.collection ? ' data-go="#/collection/' + esc(r.comicId) + '" style="cursor:pointer" title="Open this collection"' : ' style="cursor:default"') + '><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')">' + (r.collection ? '<span class="badge">Collection</span>' : '') + '</div><div class="meta"><div class="t" title="' + esc(r.description) + '">' + esc(r.name) + '</div><div class="s">' + esc(r.publisher) + ' &middot; ' + esc(r.year) + ' &middot; ' + r.issues + (r.collection ? ' book' : ' issue') + (r.issues === 1 ? '' : 's') + '</div>' + (extra || '') + '<div style="margin-top:8px">' + state + '</div></div></div>';
  }
  function runSearch(q, box) {
    box.innerHTML = '<div class="cp-sub">Searching... this can take up to 30 seconds.</div>';
    var enc = encodeURIComponent(q), none = { name: null, items: [] };
    var token = box._tok = (box._tok || 0) + 1;
    var SEARCH_TTL = 30 * 60 * 1000;
    var creatorP = S.cfg.discover ? cachedApi('/ComicsPlus/Creator?q=' + enc, SEARCH_TTL, function (d) { if (box._tok === token && d) { box._cr = d; drawSearch(box); } }).catch(function () { return none; }) : Promise.resolve(none);
    var titleP = cachedApi('/ComicsPlus/Search?q=' + enc, SEARCH_TTL, function (d) { if (box._tok === token && Array.isArray(d)) { box._titles = d; drawSearch(box); } }).catch(function (x) { return { error: x.message }; });
    Promise.all([titleP, creatorP]).then(function (r) {
      if (box._tok !== token) { return; }
      box._q = q; box._titles = Array.isArray(r[0]) ? r[0] : []; box._err = r[0] && r[0].error; box._cr = r[1] || none; box._crPub = 'All'; box._col = []; box._colBusy = !!S.cfg.discover;
      drawSearch(box);
      if (S.cfg.discover) {
        cachedApi('/ComicsPlus/Collections?q=' + enc, 6 * 3600 * 1000, function (d) { if (box._tok === token && Array.isArray(d)) { box._col = d; drawSearch(box); } })
          .then(function (d) { if (box._tok === token) { box._col = Array.isArray(d) ? d : []; box._colBusy = false; drawSearch(box); } })
          .catch(function () { if (box._tok === token) { box._colBusy = false; drawSearch(box); } });
      }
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
    var seenAll = {}; flat.forEach(function (r) { seenAll[r.comicId] = 1; });
    var cols = (box._col || []).filter(function (r) { return !seenAll[r.comicId]; });
    if (cols.length) {
      html += '<h2 style="margin-top:28px">Collected editions</h2><div class="cp-sub">Trade volumes, compendiums and omnibuses of "' + esc(q) + '". One request gets the whole collection.</div><div class="grid" style="margin-top:12px">' + cols.map(function (r) { r.collection = true; flat.push(r); return resultCard(r, flat.length - 1); }).join('') + '</div>';
    } else if (box._colBusy && (titles.length || hasCr)) {
      html += '<div class="cp-sub" style="margin-top:22px">Looking for collected editions...</div>';
    }
    if (!hasCr && !titles.length && !cols.length && !box._colBusy) { html = '<div class="empty">' + (box._err ? esc(box._err) : 'Nothing found for "' + esc(q) + '". Try a series title or a writer or artist name.') + '</div>'; }
    else if (!hasCr && !titles.length && !cols.length && box._colBusy) { html = '<div class="cp-sub">Looking for collected editions...</div>'; }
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
        else if (r.stage === 'NotFound') { chip = '<span class="chip bad">Not found by Mylar</span>'; line = r.message; }
        else if (r.done) { chip = '<span class="chip ok">Ready to read</span>'; line = r.have + ' of ' + r.total + ' issues downloaded.'; }
        else if (r.stage === 'Queued') { chip = '<span class="chip warn">Downloading</span>'; line = (r.total ? r.have + ' of ' + r.total + ' issues downloaded. ' : '') + (r.message || ''); }
        else { chip = '<span class="chip warn">Adding</span>'; line = r.message; }
        return '<div class="rq"><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')"></div><div><h3>' + esc(r.name) + ' <span class="cp-sub">' + esc(r.year) + '</span></h3><div class="row">' + chip + '<span class="cp-sub">' + esc(r.publisher) + (all ? ' &middot; ' + esc(r.userName) : '') + '</span></div><p>' + esc(line) + '</p>' +
          (r.total ? '<div class="bar"><i style="width:' + pct + '%"></i></div>' : '') + (r.done ? '' : '<div style="margin-top:6px"><a href="javascript:void(0)" data-gctoggle="' + esc(r.comicId) + '">' + (r.stage === 'NotFound' ? 'Hide GetComics' : 'Not downloading? Get it from GetComics') + '</a>' + (r.stage === 'NotFound' || r.stage === 'Failed' || r.stage === 'Queued' ? ' &nbsp;&middot;&nbsp; <a href="javascript:void(0)" data-rqretry="' + esc(r.id) + '">Search Mylar again</a>' : '') + '</div><div class="gc-card"' + (r.stage === 'NotFound' ? ' data-auto="1"' : '') + ' data-gcname="' + esc(r.name) + '" data-gcpub="' + esc(r.publisher || '') + '" data-gcyear="' + esc(r.year || '') + '" style="margin-top:8px"></div>') + '</div></div>';
      }).join('');
      box.querySelectorAll('.gc-card[data-auto]').forEach(function (h) { gcPanel(h, { query: h.getAttribute('data-gcname').replace(/[:\u2013-]/g, ' ').replace(/\s+/g, ' ').trim(), name: h.getAttribute('data-gcname'), publisher: h.getAttribute('data-gcpub'), year: h.getAttribute('data-gcyear') }); });
    }).catch(function (x) { if ($('#rq-list')) { $('#rq-list').innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }


  // ------------------------------------------------------------------ discover (new and upcoming series)
  function viewDiscover() {
    S.dc = S.dc || { mode: 'popular', pub: 'Marvel', data: {} };
    if (!S.cfg.requests) { shell('discover', '<h1>Discover</h1><div class="empty">' + esc(S.cfg.requestsOff) + '</div>'); return; }
    shell('discover', '<h1>Discover</h1><div class="cp-sub">Popular picks, reading orders, and new or upcoming series. Requests are accepted automatically.</div>' +
      '<form id="dc-form" class="row" style="margin:12px 0 6px"><input class="input" id="dc-q" style="flex:1;max-width:520px" placeholder="Search by title, writer or artist, e.g. Jonathan Hickman"><button class="btn primary">Search</button><button type="button" class="btn" id="dc-clear" style="display:none">Back to browsing</button></form>' +
      '<div class="row" id="dc-modes" style="margin:12px 0 6px;flex-wrap:wrap"></div><div class="row" id="dc-pubs" style="margin-bottom:12px;flex-wrap:wrap"></div><div id="dc-res"><div class="cp-sub">Loading...</div></div>');
    $('#dc-form').addEventListener('submit', function (e) {
      e.preventDefault(); var q = $('#dc-q').value.trim(); if (q.length < 2) { return; }
      S.dc.q = q; $('#dc-modes').style.display = 'none'; $('#dc-pubs').style.display = 'none'; $('#dc-clear').style.display = ''; runSearch(q, $('#dc-res'));
    });
    $('#dc-clear').addEventListener('click', function () { S.dc.q = ''; $('#dc-q').value = ''; viewDiscover(); });
    S.dc.q = '';
    drawDiscover();
    if (EMBED) { try { $('#dc-q').focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    var mode = S.dc.mode, live = mode === 'new' || mode === 'upcoming';
    if (live ? S.dc.data[mode] : S.dc.cur) { return; }
    var path = live ? '/ComicsPlus/Discover?mode=' + mode : '/ComicsPlus/Curated';
    function put(d) { if (live) { S.dc.data[mode] = d; } else { S.dc.cur = d; } if (location.hash.indexOf('#/discover') === 0 && !S.dc.q) { drawDiscover(); } }
    cachedApi(path, live ? 3 * 3600 * 1000 : 20 * 60 * 1000, put).then(put)
      .catch(function (x) { var b = $('#dc-res'); if (b) { b.innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }
  function curatedList(mode) {
    var c = S.dc.cur; if (!c) { return null; }
    var list = c.popular.map(function (id) { return c.items[id]; }).filter(Boolean);
    if (mode === 'chrono') { list = list.slice().sort(function (a, b) { return (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0) || natural(a.name, b.name); }); }
    return list;
  }
  function drawDiscover() {
    var D = S.dc, live = D.mode === 'new' || D.mode === 'upcoming';
    $('#dc-modes').innerHTML = [['popular', 'Popular'], ['chrono', 'Popular by year'], ['orders', 'Reading orders'], ['new', 'New releases'], ['upcoming', 'Coming soon']].map(function (m) { return '<button class="btn small' + (D.mode === m[0] ? ' primary' : '') + '" data-dmode="' + m[0] + '">' + m[1] + '</button>'; }).join('');
    var box = $('#dc-res');
    if (live && !S.cfg.discover) { $('#dc-pubs').innerHTML = ''; box.innerHTML = '<div class="empty">New and upcoming series need a ComicVine API key. An admin can add one in the Comics Plus settings.</div>'; return; }
    if (D.mode === 'orders') {
      $('#dc-pubs').innerHTML = '';
      if (!D.cur) { box.innerHTML = '<div class="cp-sub">Loading...</div>'; return; }
      var flat = [];
      box.innerHTML = D.cur.orders.map(function (o, oi) {
        var missing = 0;
        var cards = o.ids.map(function (id, n) {
          var r = D.cur.items[id]; if (!r) { return ''; } flat.push(r);
          if (!r.inLibrary && !r.requested) { missing++; }
          var state = r.inLibrary ? '<span class="chip ok">In library</span>' : r.requested ? '<span class="chip">Requested</span>' : '<button class="btn small primary" data-act="req" data-i="' + (flat.length - 1) + '">Request</button>';
          return '<div class="card" style="cursor:default"><div class="cover" style="background-image:url(\'' + esc(r.image) + '\')"><span class="badge">' + (n + 1) + '</span></div><div class="meta"><div class="t" title="' + esc(r.description) + '">' + esc(r.name) + '</div><div class="s">' + esc(r.year) + ' &middot; ' + r.issues + ' issue' + (r.issues === 1 ? '' : 's') + '</div><div style="margin-top:8px">' + state + '</div></div></div>';
        }).join('');
        return '<section class="ord"><h2>' + esc(o.title) + '</h2><div class="cp-sub">' + esc(o.blurb) + '</div><div class="ord-row">' + cards + '</div>' +
          (missing ? '<div style="margin:8px 0 22px"><button class="btn small" data-oreq="' + oi + '">Request all missing (' + missing + ')</button></div>' : '<div class="cp-sub" style="margin:8px 0 22px">You have or have requested all of these.</div>') + '</section>';
      }).join('');
      box._results = flat; return;
    }
    var list = live ? D.data[D.mode] : curatedList(D.mode);
    if (!list) { $('#dc-pubs').innerHTML = ''; box.innerHTML = '<div class="cp-sub">Loading...</div>'; return; }
    var counts = {}; list.forEach(function (r) { var k = r.publisher || 'Other'; counts[k] = (counts[k] || 0) + 1; });
    var pubs = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    if (D.pub !== 'All' && !counts[D.pub]) { D.pub = 'All'; }
    $('#dc-pubs').innerHTML = ['All'].concat(pubs.slice(0, 12)).map(function (p) { return '<button class="btn small' + (D.pub === p ? ' primary' : '') + '" data-dpub="' + esc(p) + '">' + esc(p) + (p === 'All' ? ' (' + list.length + ')' : ' (' + counts[p] + ')') + '</button>'; }).join('');
    var shown = list.filter(function (r) { return D.pub === 'All' || (r.publisher || 'Other') === D.pub; });
    if (!shown.length) { box.innerHTML = '<div class="empty">Nothing here right now.</div>'; return; }
    box._results = shown;
    box.innerHTML = '<div class="grid">' + shown.map(function (r, i) {
      return resultCard(r, i, r.date ? '<div class="s">' + (D.mode === 'new' ? 'Out ' : 'Due ') + esc(r.date) + '</div>' : '');
    }).join('') + '</div>';
  }
  function requestAllInOrder(oi) {
    var o = S.dc.cur.orders[oi], todo = o.ids.map(function (id) { return S.dc.cur.items[id]; }).filter(function (r) { return r && !r.inLibrary && !r.requested; }), done = 0;
    (function next() {
      var r = todo.shift(); if (!r) { toast('Requested ' + done + ' series.'); drawDiscover(); return; }
      api('POST', '/ComicsPlus/Requests', { comicId: r.comicId, name: r.name, year: r.year, publisher: r.publisher, image: r.image }).then(function () {
        r.requested = true; done++; drawDiscover(); next();
      }).catch(function (x) { toast((done ? 'Requested ' + done + ', then stopped: ' : '') + x.message); drawDiscover(); });
    })();
  }


  // ------------------------------------------------------------------ motion comics (a Jellyfin video library; plays in Jellyfin's own player)
  function motionLink(id) { return PREFIX + '/web/#/details?id=' + id; }
  function motionImg(it) { return it.ImageTags && it.ImageTags.Primary ? PREFIX + '/Items/' + it.Id + '/Images/Primary?maxWidth=360&tag=' + it.ImageTags.Primary : ''; }
  function motionLib() {
    if (S.motionLib !== undefined) { return Promise.resolve(S.motionLib); }
    return api('GET', '/Users/' + S.auth.userId + '/Views').then(function (v) {
      var hit = (v.Items || []).filter(function (x) { return /motion\s*comics?/i.test(x.Name || ''); })[0];
      return (S.motionLib = hit || null);
    }).catch(function () { return (S.motionLib = null); });
  }
  function viewMotion(seriesId) {
    shell('motion', '<h1>Motion comics</h1><div id="mo-body"><div class="cp-sub">Loading...</div></div>');
    motionLib().then(function (lib) {
      var box = $('#mo-body'); if (!box) { return; }
      if (!lib) { box.innerHTML = '<div class="empty">There is no Motion Comics library you can see yet.</div>'; return; }
      var base = '/Items?userId=' + S.auth.userId + '&Fields=Overview,ProductionYear,RunTimeTicks&EnableTotalRecordCount=false';
      if (!seriesId) {
        return api('GET', base + '&ParentId=' + lib.Id + '&Recursive=true&IncludeItemTypes=Series,Movie,Video&SortBy=SortName&SortOrder=Ascending').then(function (d) {
          var list = d.Items || [];
          if (!list.length) { box.innerHTML = '<div class="empty">Nothing in Motion Comics yet. New series appear here as they download.</div>'; return; }
          box.innerHTML = '<div class="cp-sub">' + list.length + ' title' + (list.length === 1 ? '' : 's') + '. These play in the normal Jellyfin video player.</div><div class="grid" style="margin-top:14px">' + list.map(function (it) {
            var img = motionImg(it), href = it.Type === 'Series' ? '#/motion/' + it.Id : motionLink(it.Id);
            return '<a class="card" style="text-decoration:none;color:inherit" href="' + href + '"' + (it.Type === 'Series' ? '' : ' target="_top"') + '><div class="cover ph"' + (img ? ' style="background-image:url(\'' + img + '\')"' : '') + '></div><div class="meta"><div class="t">' + esc(it.Name) + '</div><div class="s">' + (it.ProductionYear || '') + '</div></div></a>';
          }).join('') + '</div>';
        });
      }
      return Promise.all([
        api('GET', '/Items/' + seriesId + '?userId=' + S.auth.userId),
        api('GET', base + '&ParentId=' + seriesId + '&Recursive=true&IncludeItemTypes=Episode&SortBy=ParentIndexNumber,IndexNumber,SortName&SortOrder=Ascending')
      ]).then(function (r) {
        var ser = r[0], eps = r[1].Items || [];
        box.innerHTML = '<div class="row" style="margin-bottom:6px"><a href="#/motion">&larr; Motion comics</a></div><h2>' + esc(ser.Name) + '</h2>' +
          (ser.Overview ? '<div class="cp-sub" style="max-width:760px;margin-bottom:12px">' + esc(ser.Overview) + '</div>' : '') +
          (eps.length ? '<div style="margin-bottom:14px"><a class="btn primary" target="_top" href="' + motionLink(eps[0].Id) + '">&#9654; Play from the start</a></div>' : '') +
          (eps.length ? '<div class="grid">' + eps.map(function (e) {
            var img = motionImg(e), mins = e.RunTimeTicks ? Math.round(e.RunTimeTicks / 600000000) + ' min' : '', done = e.UserData && e.UserData.Played;
            return '<a class="card" style="text-decoration:none;color:inherit" target="_top" href="' + motionLink(e.Id) + '"><div class="cover ph"' + (img ? ' style="background-image:url(\'' + img + '\')"' : '') + '>' + (done ? '<span class="badge done">&#10003;</span>' : '') + '</div><div class="meta"><div class="t">' + esc(e.Name) + '</div><div class="s">' + esc(mins) + '</div></div></a>';
          }).join('') + '</div>' : '<div class="empty">No episodes downloaded yet.</div>');
      });
    }).catch(function (x) { var b = $('#mo-body'); if (b) { b.innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }



  // ------------------------------------------------------------------ direct GetComics downloads (for collected editions Mylar cannot match)
  function mb(n) { return n > 1048576 ? (n / 1048576).toFixed(0) + ' MB' : Math.round(n / 1024) + ' KB'; }
  function gcPanel(host, o) {
    host._gc = o;
    host.classList.add('gcp');
    host.innerHTML = '<div class="cp-sub" style="margin:0 0 8px"><b>Download from GetComics.</b> Mylar only finds single issues. Pick a volume here to download it straight into your library.</div>' +
      '<form class="row gcp-form" style="margin-bottom:8px"><input class="input" style="flex:1;max-width:420px" value="' + esc(o.query) + '"><button class="btn small" type="submit">Search</button></form><div class="gcp-list"><div class="cp-sub">Looking on GetComics...</div></div><div class="gcp-jobs"></div>';
    var run = function (q) {
      var list = host.querySelector('.gcp-list'); list.innerHTML = '<div class="cp-sub">Looking on GetComics...</div>';
      api('GET', '/ComicsPlus/GetComics?q=' + encodeURIComponent(q)).then(function (posts) {
        host._posts = posts;
        list.innerHTML = posts.length ? posts.map(function (p, i) {
          return '<div class="row" style="justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid rgba(255,255,255,.08)"><span style="flex:1">' + esc(p.title) + '</span><button class="btn small primary" data-gcdl="' + i + '">Download</button></div>';
        }).join('') : '<div class="cp-sub">GetComics has nothing under that name. Try fewer words.</div>';
      }).catch(function (x) { list.innerHTML = '<div class="cp-sub">' + esc(x.message) + '</div>'; });
    };
    host.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); var q = host.querySelector('input').value.trim(); if (q.length >= 3) { run(q); } });
    run(o.query);
    gcPoll(host);
  }
  function gcPoll(host) {
    if (host._gcTimer) { return; }
    var tick = function () {
      if (!document.body.contains(host)) { host._gcTimer = 0; return; }
      api('GET', '/ComicsPlus/GetComics/Jobs').then(function (jobs) {
        var box = host.querySelector('.gcp-jobs'); if (!box) { return; }
        box.innerHTML = jobs.length ? '<div class="cp-sub" style="margin-top:10px">Downloads</div>' + jobs.slice(0, 8).map(function (j) {
          var st = j.status === 'Downloading' ? 'Downloading ' + (j.total ? Math.round(100 * j.bytes / j.total) + '% of ' + mb(j.total) : mb(j.bytes)) : j.status === 'Done' ? (j.error || 'In your library. It appears after the next library scan, usually within a minute.') : j.status === 'Failed' ? 'Failed: ' + j.error : 'Starting...';
          return '<div class="row" style="padding:3px 0"><span style="flex:1">' + esc(j.file || j.title) + '</span><span class="chip ' + (j.status === 'Done' ? 'ok' : j.status === 'Failed' ? 'bad' : 'warn') + '">' + esc(st) + '</span></div>';
        }).join('') : '';
        var busy = jobs.some(function (j) { return j.status === 'Downloading' || j.status === 'Starting'; });
        host._gcTimer = busy ? setTimeout(tick, 2500) : 0;
      }).catch(function () { host._gcTimer = 0; });
    };
    host._gcTimer = setTimeout(tick, 300);
  }

  // ------------------------------------------------------------------ collection page (like a Jellyseerr movie collection)
  function viewCollection(id) {
    shell('discover', '<div class="row" style="margin-bottom:10px"><a href="javascript:history.back()">&larr; Back</a></div><div id="col-body"><div class="cp-sub">Loading collection...</div></div>');
    cachedApi('/ComicsPlus/Collection?id=' + encodeURIComponent(id), 6 * 3600 * 1000, function (d) { if (d && S.colId === id) { drawCollection(d); } }).then(function (d) { S.colId = id; drawCollection(d); })
      .catch(function (x) { var b = $('#col-body'); if (b) { b.innerHTML = '<div class="empty">' + esc(x.message) + '</div>'; } });
  }
  function drawCollection(d) {
    var b = $('#col-body'); if (!b || !d) { return; }
    S.col = d;
    var state = d.inLibrary ? '<span class="chip ok">In library</span>' : d.requested ? '<span class="chip">Requested</span>' : '<button class="btn primary" data-act="reqcol">' + (d.available === false ? 'Request anyway' : 'Request the whole collection') + '</button>';
    var avail = d.available === true ? '<div class="s" style="color:#6cc070;margin-top:8px">Available to download</div>' : d.available === false ? '<div class="s" style="color:#e0a040;margin-top:8px">Not found on GetComics yet, so it may not download.</div>' : '';
    var books = (d.books || []).map(function (k) {
      return '<div class="card" style="cursor:default"><div class="cover" style="background-image:url(\'' + esc(k.image) + '\')"><span class="badge">' + esc(k.number) + '</span></div><div class="meta"><div class="t">' + esc(k.name || ('Book ' + k.number)) + '</div><div class="s">' + esc((k.date || '').slice(0, 7)) + '</div></div></div>';
    }).join('');
    b.innerHTML = '<div style="display:flex;gap:22px;flex-wrap:wrap;align-items:flex-start"><div class="card" style="width:190px;flex:none;cursor:default"><div class="cover" style="background-image:url(\'' + esc(d.image) + '\')"><span class="badge">Collection</span></div></div>' +
      '<div style="flex:1;min-width:260px;max-width:760px"><h1 style="margin:0 0 4px">' + esc(d.name) + '</h1><div class="cp-sub">' + esc(d.publisher) + ' &middot; ' + esc(d.year) + ' &middot; ' + d.issues + ' book' + (d.issues === 1 ? '' : 's') + ' in this collection</div>' +
      (d.description ? '<p style="line-height:1.55;margin:14px 0">' + esc(d.description) + '</p>' : '') + '<div style="margin-top:14px">' + state + '</div>' + avail +
      '<div class="cp-sub" style="margin-top:12px">Requesting asks Mylar for every book below. Mylar only finds single issues, so for bound volumes use the GetComics box.</div><div id="gc-host" style="margin-top:16px;max-width:760px"></div></div></div>' +
      (books ? '<h2 style="margin-top:30px">In this collection</h2><div class="grid">' + books + '</div>' : '');
    var gh = $('#gc-host'); if (gh) { gcPanel(gh, { query: d.name.replace(/[:\u2013-]/g, ' ').replace(/\s+/g, ' ').trim(), name: d.name, publisher: d.publisher, year: d.year }); }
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
    else if ((m = /^#\/motion\/?([\w-]*)$/i.exec(h))) { viewMotion(m[1]); }
    else if ((m = /^#\/collection\/(\d+)/.exec(h))) { viewCollection(m[1]); }
    else if (/^#\/discover/.test(h)) { viewDiscover(); }
    else if (/^#\/requests/.test(h)) { viewRequests(); }
    else if (/^#\/bookmarks/.test(h)) { viewBookmarks(); }
    else if (/^#\/stats/.test(h)) { viewStats(); }
    else { viewHome(); }
  }
  root.addEventListener('click', function (e) {
    var go = e.target.closest('[data-go]'); var act = e.target.closest('[data-act]');
    var oreq = e.target.closest('[data-oreq]');
    if (oreq) { oreq.disabled = true; oreq.textContent = 'Requesting...'; requestAllInOrder(parseInt(oreq.getAttribute('data-oreq'), 10)); return; }
    var rr = e.target.closest('[data-rqretry]');
    if (rr) { rr.textContent = 'Searching again...'; api('POST', '/ComicsPlus/Requests/' + encodeURIComponent(rr.getAttribute('data-rqretry')) + '/Retry').then(function () { toast('Mylar will search again.'); loadRequests(); }).catch(function (x) { toast(x.message); }); return; }
    var gt = e.target.closest('[data-gctoggle]');
    if (gt) { var gh2 = gt.parentNode.nextElementSibling; if (gh2) { if (gh2.firstChild) { gh2.innerHTML = ''; gh2._gc = null; } else { gcPanel(gh2, { query: gh2.getAttribute('data-gcname').replace(/[:\u2013-]/g, ' ').replace(/\s+/g, ' ').trim(), name: gh2.getAttribute('data-gcname'), publisher: gh2.getAttribute('data-gcpub'), year: gh2.getAttribute('data-gcyear') }); } } return; }
    var gd = e.target.closest('[data-gcdl]');
    if (gd) {
      var gh3 = gd.closest('.gcp'); var o = gh3._gc, post = gh3._posts[parseInt(gd.getAttribute('data-gcdl'), 10)];
      gd.disabled = true; gd.textContent = 'Starting...';
      api('POST', '/ComicsPlus/GetComics/Download', { url: post.url, title: post.title, publisher: o.publisher, series: o.name, year: o.year }).then(function () {
        gd.textContent = 'Started'; gh3._gcTimer = 0; gcPoll(gh3);
      }).catch(function (x) { gd.disabled = false; gd.textContent = 'Download'; toast(x.message); });
      return;
    }
    var cp = e.target.closest('[data-cpub]');
    if (cp) { var cbox = cp.closest('#rq-res, #dc-res'); if (cbox) { cbox._crPub = cp.getAttribute('data-cpub'); drawSearch(cbox); } return; }
    var dm = e.target.closest('[data-dmode]'), dp = e.target.closest('[data-dpub]');
    if (dm || dp) { if (dm) { S.dc.mode = dm.getAttribute('data-dmode'); viewDiscover(); } else { S.dc.pub = dp.getAttribute('data-dpub'); drawDiscover(); } return; }
    if (act) {
      var a = act.getAttribute('data-act');
      if (a === 'delbm') { e.stopPropagation(); api('DELETE', '/ComicsPlus/Bookmarks/' + act.getAttribute('data-id')).then(refreshMe).then(route); return; }
      if (a === 'reqcol') {
        e.stopPropagation(); var d = S.col; act.disabled = true; act.textContent = 'Requesting...';
        api('POST', '/ComicsPlus/Requests', { comicId: d.comicId, name: d.name, year: d.year, publisher: d.publisher, image: d.image }).then(function (res) {
          d.requested = true; drawCollection(d); toast(res.already ? 'Already requested.' : 'Requested. It is downloading now.');
        }).catch(function (x) { act.disabled = false; act.textContent = 'Request the whole collection'; toast(x.message); });
        return;
      }
      if (a === 'req') {
        e.stopPropagation(); var box = act.closest('#rq-res, #dc-res'); var r = box._results[parseInt(act.getAttribute('data-i'), 10)];
        act.disabled = true; act.textContent = 'Requesting...';
        api('POST', '/ComicsPlus/Requests', { comicId: r.comicId, name: r.name, year: r.year, publisher: r.publisher, image: r.image }).then(function (res) {
          r.requested = true; act.outerHTML = '<span class="chip ok">Requested</span>'; toast(res.already ? 'Already requested.' : 'Requested. It is downloading now.'); loadRequests();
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
      '<button class="ib" data-r="cine" title="Watch like a movie (W)">&#9654;</button><button class="ib" data-r="bm" title="Bookmark (B)">&#128278;</button><button class="ib" data-r="settings" title="Reader settings">&#9881;</button></div>' +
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
        else if (a === 'cine') { startCinema(); }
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
      if (RD.cine) { cineKey(e); return; }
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
      else if (k === 'w' || k === 'W') { startCinema(); } else if (k === 'z' || k === 'Z') { toggleZoom(); } else if (k === 's' || k === 'S') { togglePanel(); } else if (k === 'h' || k === 'H') { r.ui = !r.ui; r.el.classList.toggle('ui-off', !r.ui); }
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

  // Page size from the file header, without decoding the picture (decoding five 2000x3000 pages at once is what chokes a TV).
  function imageSize(blob) {
    return blob.slice(0, 131072).arrayBuffer().then(function (buf) {
      var v = new DataView(buf), n = buf.byteLength, o;
      if (n > 24 && v.getUint32(0) === 0x89504e47) { return { w: v.getUint32(16), h: v.getUint32(20) }; }
      if (n > 4 && v.getUint16(0) === 0xffd8) {
        o = 2;
        while (o + 9 < n) {
          if (v.getUint8(o) !== 0xff) { o++; continue; }
          var mk = v.getUint8(o + 1);
          if (mk === 0xff) { o++; continue; }
          if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) { return { w: v.getUint16(o + 7), h: v.getUint16(o + 5) }; }
          o += 2 + v.getUint16(o + 2);
        }
      }
      if (n > 30 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250) {
        var t = v.getUint32(12);
        if (t === 0x56503820) { return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff }; }
        if (t === 0x5650384c) { var b = v.getUint32(21, true); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
        if (t === 0x56503858) { return { w: (v.getUint8(24) | v.getUint8(25) << 8 | v.getUint8(26) << 16) + 1, h: (v.getUint8(27) | v.getUint8(28) << 8 | v.getUint8(29) << 16) + 1 }; }
      }
      return null;
    }).catch(function () { return null; });
  }
  // TVs have little memory: re-encode each page at screen size, one at a time.
  var tvQueue = Promise.resolve();
  function shrinkForTv(blob) {
    var job = tvQueue.then(function () {
      return new Promise(function (res) {
        var u = URL.createObjectURL(blob), im = new Image();
        im.onload = function () {
          try {
            var L = Math.max(im.naturalWidth, im.naturalHeight), MAX = 1800;
            if (L <= MAX) { URL.revokeObjectURL(u); res(blob); return; }
            var k = MAX / L, cv = document.createElement('canvas'); cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k);
            cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
            im.onerror = null; URL.revokeObjectURL(u);
            cv.toBlob(function (out) { cv.width = cv.height = 1; res(out || blob); }, 'image/jpeg', 0.86);
          } catch (e) { URL.revokeObjectURL(u); res(blob); }
        };
        im.onerror = function () { URL.revokeObjectURL(u); res(blob); };
        im.src = u;
      });
    });
    tvQueue = job.then(function () { }, function () { });
    return job;
  }
  function pageUrl(i) {
    if (!RD || i < 0 || i >= RD.count) { return Promise.reject(new Error('range')); }
    var m = RD.urls; var id = RD.norm;
    if (!m[i]) {
      var rd = RD;
      m[i] = fetch(PREFIX + '/ComicsPlus/Books/' + id + '/Pages/' + i, { headers: hdr() }).then(function (r) { if (!r.ok) { throw new Error('page ' + r.status); } return r.blob(); })
        .then(function (b) { return imageSize(b).then(function (d) { if (d && rd.dims) { rd.dims[i] = d; } return TV ? shrinkForTv(b) : b; }); })
        .then(function (b) { return URL.createObjectURL(b); });
      m[i].catch(function () { delete m[i]; });
    }
    return m[i];
  }
  function ensureDim(i) {
    if (!RD || i < 0 || i >= RD.count || RD.dims[i]) { return Promise.resolve(); }
    var r = RD;
    return pageUrl(i).then(function (u) {
      if (r.dims[i]) { return; }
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
    var p = RD.page; var hi = p + (RD.spread.length) + (TV ? 1 : 3);
    for (var i = p + RD.spread.length; i <= hi && i < RD.count; i++) { (function (k) { ensureDim(k); })(i); }
    if (p > 0) { ensureDim(p - 1); }
    Object.keys(RD.urls).forEach(function (k) {
      var n = parseInt(k, 10);
      if (n < p - (TV ? 1 : 3) || n > hi + (TV ? 1 : 3)) { var pr = RD.urls[k]; delete RD.urls[k]; pr.then(function (u) { URL.revokeObjectURL(u); }, function () { }); }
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


  // ------------------------------------------------------------------ cinema: watch a comic like a movie
  // The camera glides over each page, panel by panel, at a readable pace. Nothing to press once it starts.
  var CINE_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  var CINE_TRANS = ['fade', 'book', 'flow'], CINE_TRANS_ICON = { fade: '&#9680;', book: '&#128214;', flow: '&#127744;' }, CINE_TRANS_NAME = { fade: 'Fade', book: 'Page turn', flow: 'Immersive flow' };
  function cineTrans() { var v = localStorage.getItem('cp-cine-trans'); return CINE_TRANS.indexOf(v) >= 0 ? v : 'fade'; }
  function cineSavedSpeed() { var v = parseFloat(localStorage.getItem('cp-cine-speed')); return CINE_SPEEDS.indexOf(v) >= 0 ? v : 1; }

  // Finds the panels on a page by looking for the gutters between them (a recursive cut, rows then columns).
  // Returns rectangles as fractions of the page, in reading order, or [] when the page has no clear panels.
  function detectPanels(img, rtl) {
    var iw = img.naturalWidth, ih = img.naturalHeight; if (!iw || !ih) { return []; }
    var sc = Math.min(1, 480 / Math.max(iw, ih)), w = Math.max(8, Math.round(iw * sc)), h = Math.max(8, Math.round(ih * sc));
    var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    var cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, w, h);
    var px; try { px = cx.getImageData(0, 0, w, h).data; } catch (e) { return []; }
    var lum = new Uint8Array(w * h), i;
    for (i = 0; i < w * h; i++) { lum[i] = (px[i * 4] * 30 + px[i * 4 + 1] * 59 + px[i * 4 + 2] * 11) / 100; }
    var edge = [], mx = Math.max(2, Math.round(w * 0.02)), my = Math.max(2, Math.round(h * 0.02)), x, y;
    for (y = 0; y < h; y += 2) { for (x = 0; x < w; x++) { if (y < my || y >= h - my || x < mx || x >= w - mx) { edge.push(lum[y * w + x]); } } }
    edge.sort(function (a, b) { return a - b; }); var bg = edge[edge.length >> 1], tol = 40;
    var isBg = new Uint8Array(w * h); for (i = 0; i < w * h; i++) { isBg[i] = Math.abs(lum[i] - bg) <= tol ? 1 : 0; }
    var minGap = Math.max(2, Math.round(Math.min(w, h) * 0.006)), minBand = Math.round(Math.min(w, h) * 0.05), out = [];
    function lineBg(axis, k, a0, a1, b0, b1) { // axis 0: row k over x a0..a1; axis 1: column k over y b0..b1
      var n = 0, tot = 0, j;
      if (axis === 0) { for (j = a0; j < a1; j++) { n += isBg[k * w + j]; } tot = a1 - a0; } else { for (j = b0; j < b1; j++) { n += isBg[j * w + k]; } tot = b1 - b0; }
      return tot > 0 && n / tot >= 0.93;
    }
    function bands(x0, y0, x1, y1, axis) { // axis 0: split into rows (cuts along y); axis 1: columns
      var s0 = axis === 0 ? y0 : x0, s1 = axis === 0 ? y1 : x1, res = [], start = null, gap = 0, k;
      for (k = s0; k <= s1; k++) {
        var g = k < s1 ? lineBg(axis === 0 ? 0 : 1, k, x0, x1, y0, y1) : true;
        if (!g) { if (start === null) { start = k; } gap = 0; } else if (start !== null) { gap++; if (gap >= minGap || k === s1) { var end = k - gap + 1; if (end - start >= minBand) { res.push([start, end]); } start = null; gap = 0; } }
      }
      return res;
    }
    function trim(x0, y0, x1, y1) {
      var a = x1, b = y1, c = x0, d = y0, yy, xx;
      for (yy = y0; yy < y1; yy++) { for (xx = x0; xx < x1; xx++) { if (!isBg[yy * w + xx]) { if (xx < a) { a = xx; } if (xx > c) { c = xx; } if (yy < b) { b = yy; } if (yy > d) { d = yy; } } } }
      return c > a && d > b ? [a, b, c + 1, d + 1] : null;
    }
    function cut(x0, y0, x1, y1, axis, depth, other) {
      var bs = bands(x0, y0, x1, y1, axis);
      if (bs.length <= 1 || depth >= 6) {
        if (bs.length === 1) { if (axis === 0) { y0 = bs[0][0]; y1 = bs[0][1]; } else { x0 = bs[0][0]; x1 = bs[0][1]; } }
        if (!other && depth < 6) { return cut(x0, y0, x1, y1, 1 - axis, depth, true); }
        var t = trim(x0, y0, x1, y1); if (t) { out.push(t); } return;
      }
      if (rtl && axis === 1) { bs = bs.slice().reverse(); }
      bs.forEach(function (b) { if (axis === 0) { cut(x0, b[0], x1, b[1], 1, depth + 1, false); } else { cut(b[0], y0, b[1], y1, 0, depth + 1, false); } });
    }
    cut(0, 0, w, h, 0, 0, false);
    var total = w * h, list = out.filter(function (r) { return (r[2] - r[0]) * (r[3] - r[1]) >= total * 0.02; });
    var cover = list.reduce(function (a, r) { return a + (r[2] - r[0]) * (r[3] - r[1]); }, 0);
    var none = list.length < 2 || list.length > 16 || cover < total * 0.35;
    var res = list.map(function (r) { return { x: r[0] / w, y: r[1] / h, w: (r[2] - r[0]) / w, h: (r[3] - r[1]) / h }; });
    if (none) { res = []; }
    res.px = px; res.pw = w; res.ph = h; return res;
  }

  // Smart watch mode: how long should the camera stay on this panel? Everything is measured from the pixels, no network.
  // words: speech and caption text (bright balloons with dark marks inside); detail: edge density; boom: an explosion-like burst.
  function panelMetrics(px, w, h, p) {
    var x0 = Math.max(0, Math.round(p.x * w)), y0 = Math.max(0, Math.round(p.y * h)), x1 = Math.min(w, Math.round((p.x + p.w) * w)), y1 = Math.min(h, Math.round((p.y + p.h) * h));
    var pw = x1 - x0, ph = y1 - y0, area = pw * ph; if (area < 64) { return { words: 0, detail: 0, boom: 0 }; }
    var cell = 8, textCells = 0, cx, cy, x, y, i, edges = 0, warm = 0, hot = 0, n = 0, prev;
    for (cy = y0; cy + cell <= y1; cy += cell) {
      for (cx = x0; cx + cell <= x1; cx += cell) {
        var bright = 0, dark = 0, flips = 0;
        for (y = cy; y < cy + cell; y++) {
          prev = -1;
          for (x = cx; x < cx + cell; x++) {
            i = (y * w + x) * 4; var l = (px[i] * 30 + px[i + 1] * 59 + px[i + 2] * 11) / 100;
            if (l > 205) { bright++; } else if (l < 95) { dark++; }
            var st = l > 150 ? 1 : 0; if (prev >= 0 && st !== prev) { flips++; } prev = st;
          }
        }
        // a balloon cell is mostly paper white, with a few dark strokes that cross it
        if (bright >= 26 && dark >= 4 && dark <= 26 && flips >= 6) { textCells++; }
      }
    }
    for (y = y0 + 1; y < y1 - 1; y += 2) {
      for (x = x0 + 1; x < x1 - 1; x += 2) {
        i = (y * w + x) * 4; var r0 = px[i], g0 = px[i + 1], b0 = px[i + 2], l0 = (r0 * 30 + g0 * 59 + b0 * 11) / 100;
        var j = i + 4, k = i + w * 4, lr = (px[j] * 30 + px[j + 1] * 59 + px[j + 2] * 11) / 100, ld = (px[k] * 30 + px[k + 1] * 59 + px[k + 2] * 11) / 100;
        if (Math.abs(l0 - lr) + Math.abs(l0 - ld) > 38) { edges++; }
        if (r0 > 190 && g0 > 110 && b0 < 130 && r0 - b0 > 90) { warm++; if (g0 > 170) { hot++; } }
        n++;
      }
    }
    var words = textCells * 0.6, detail = n ? clamp((edges / n - 0.2) / 0.4, 0, 1) : 0, warmF = n ? warm / n : 0, hotF = n ? hot / n : 0;
    var boom = clamp((warmF - 0.10) / 0.18, 0, 1) * clamp(hotF / 0.04, 0.4, 1);
    return { words: words, detail: detail, boom: boom };
  }
  // dwell in "movie seconds" at 1x: reading time + a look at the art + a beat for big moments
  function smartDwell(m, areaFrac) {
    var read = m.words * 0.25, look = 0.7 + m.detail * 2.4, big = clamp((areaFrac - 0.28) * 4, 0, 1.6) + m.boom * 1.4;
    return clamp(0.9 + read + look + big, 3, 13);
  }

  // Camera stops for one page: a wide shot, then a close shot of each panel.
  function cineStops(img, first, rtl, vw, vh, smart) {
    var iw = img.naturalWidth, ih = img.naturalHeight, fit = Math.min(vw / iw, vh / ih), maxS = fit * 3.4;
    var stops = [{ s: fit, cx: iw / 2, cy: ih / 2, dwell: first ? 2.6 : 1.6, slow: false }];
    if (first) { return stops; }
    var panels = detectPanels(img, rtl);
    if (smart) { window.__cpLast = panels; }
    if (panels.length >= 2) {
      panels.forEach(function (p) {
        var pw = p.w * iw, ph = p.h * ih, s = clamp(Math.min(vw / (pw * 1.06), vh / (ph * 1.06)), fit, maxS), frac = p.w * p.h;
        var stop = { s: s, cx: (p.x + p.w / 2) * iw, cy: (p.y + p.h / 2) * ih, dwell: 1.7 + 3.4 * Math.sqrt(frac), slow: false };
        if (smart && panels.px) { var m = panelMetrics(panels.px, panels.pw, panels.ph, p); stop.dwell = smartDwell(m, frac); stop.boom = m.boom > 0.55; stop.words = Math.round(m.words); }
        stops.push(stop);
      });
    } else {
      var sBand = clamp(Math.min(vw / iw, vh / (ih * 0.42)), fit, maxS);
      if (ih / iw > 1.15 && sBand > fit * 1.25) {
        [0.22, 0.5, 0.78].forEach(function (f) {
          var stop = { s: sBand, cx: iw / 2, cy: ih * f, dwell: 2.8, slow: false };
          if (smart && panels.px) { var m = panelMetrics(panels.px, panels.pw, panels.ph, { x: 0, y: Math.max(0, f - 0.21), w: 1, h: 0.42 }); stop.dwell = smartDwell(m, 0.3); stop.boom = m.boom > 0.55; stop.words = Math.round(m.words); stop.m = m; }
          stops.push(stop);
        });
      }
      else { stops.push({ s: Math.min(fit * 1.18, maxS), cx: iw / 2, cy: ih / 2, dwell: 3.6, slow: true }); }
    }
    stops.forEach(function (st, n) { if (n > 0) { st.dwell = Math.max(st.dwell, 3); } }); // never flash past a panel
    return stops;
  }
  function cineTransform(st, iw, ih, vw, vh) {
    var tx = vw / 2 - st.cx * st.s, ty = vh / 2 - st.cy * st.s, W = iw * st.s, H = ih * st.s;
    tx = W <= vw ? (vw - W) / 2 : clamp(tx, vw - W, 0); ty = H <= vh ? (vh - H) / 2 : clamp(ty, vh - H, 0);
    return 'translate(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px) scale(' + st.s.toFixed(4) + ')';
  }
  function cineWait(c, gen, sec) { // seconds of "movie time"; honours pause and speed; resolves false if cancelled
    return new Promise(function (res) {
      var el = 0, t = setInterval(function () {
        if (c.gen !== gen) { clearInterval(t); res(false); return; }
        if (c.jump) { clearInterval(t); res('j'); return; }
        if (!c.paused) { el += 0.08 * c.speed; if (el >= sec) { clearInterval(t); res(true); } }
      }, 80);
    });
  }
  function cineLoad(url) { return new Promise(function (res, rej) { var im = new Image(); im.onload = function () { res(im); }; im.onerror = function () { rej(new Error('image')); }; im.src = url; }); }

  function startCinema() {
    var r = RD; if (!r || r.cine || r.ended || !r.count) { return; }
    if (r.panel) { togglePanel(); }
    var ov = document.createElement('div'); ov.className = 'rd-cine';
    ov.innerHTML = '<div class="cine-view"><img class="cine-img" alt=""></div><div class="cine-hud"><button class="ib" data-c="prev" title="Previous page">&#9198;</button><button class="ib" data-c="pause" title="Pause (Space)">&#10074;&#10074;</button><button class="ib" data-c="next" title="Next page">&#9197;</button>' +
      '<span class="cine-sep"></span><button class="ib cine-smart" data-c="smart" title="Smart pacing: lingers on text and detail, subtle shake on explosions">&#10024;</button><button class="ib cine-trans" data-c="trans" title="Page transition"></button><button class="ib" data-c="full" title="Full screen (F)">&#9974;</button><button class="ib" data-c="slow" title="Slower (Down)">&minus;</button><span class="cine-speed"></span><button class="ib" data-c="fast" title="Faster (Up)">+</button>' +
      '<span class="cine-sep"></span><span class="cine-pg"></span><button class="ib" data-c="exit" title="Stop watching (Esc)">&#10005;</button></div>';
    r.el.appendChild(ov);
    var c = r.cine = { el: ov, speed: cineSavedSpeed(), smart: localStorage.getItem('cp-cine-smart') !== '0', trans: cineTrans(), paused: false, gen: 0, page: r.page, idleT: null };
    var speedEl = $('.cine-speed', ov);
    function showTrans() { var b = $('.cine-trans', ov); b.innerHTML = CINE_TRANS_ICON[c.trans]; b.title = 'Page transition: ' + CINE_TRANS_NAME[c.trans] + ' (click to change)'; }
    c.showTrans = showTrans;
    function showSpeed() { speedEl.textContent = c.speed + '\u00d7'; }
    function wake() { ov.classList.remove('idle'); clearTimeout(c.idleT); c.idleT = setTimeout(function () { ov.classList.add('idle'); }, 3000); }
    showSpeed(); wake(); ov.querySelector('.cine-smart').classList.toggle('off', !c.smart); showTrans();
    ov.addEventListener('mousemove', wake); ov.addEventListener('touchstart', wake, { passive: true });
    ov.addEventListener('click', function (e) {
      var b = e.target.closest('[data-c]'); wake();
      if (!b) { cineCmd('pause'); return; }
      cineCmd(b.getAttribute('data-c'));
    });
    if (localStorage.getItem('cp-cine-full') !== '0') { c.fsAuto = !fsElement(); enterFullscreen(true); }
    toast('Watching like a movie (v' + (document.body.getAttribute('data-cp-version') || '?') + '). Space pauses, Left and Right skip panels, Up and Down change speed, Esc stops.');
    cineRun(c, ++c.gen);
  }
  function cineCmd(cmd) {
    var r = RD, c = r && r.cine; if (!c) { return; }
    var ov = c.el;
    if (cmd === 'pause') { c.paused = !c.paused; $('[data-c=pause]', ov).innerHTML = c.paused ? '&#9654;' : '&#10074;&#10074;'; }
    else if (cmd === 'fast' || cmd === 'slow') {
      var i = CINE_SPEEDS.indexOf(c.speed); i = clamp(i + (cmd === 'fast' ? 1 : -1), 0, CINE_SPEEDS.length - 1); c.speed = CINE_SPEEDS[i]; localStorage.setItem('cp-cine-speed', String(c.speed));
      $('.cine-speed', ov).textContent = c.speed + '\u00d7';
    }
    else if (cmd === 'next' || cmd === 'prev') {
      var np = c.page + (cmd === 'next' ? 1 : -1);
      if (np >= r.count) { stopCinema(); showEnd(); return; }
      c.page = Math.max(0, np); cineRun(c, ++c.gen);
    }
    else if (cmd === 'smart') { c.smart = !c.smart; localStorage.setItem('cp-cine-smart', c.smart ? '1' : '0'); $('.cine-smart', ov).classList.toggle('off', !c.smart); toast(c.smart ? 'Smart pacing on' : 'Smart pacing off (even pacing)'); c.gen++; cineRun(c, c.gen); }
    else if (cmd === 'full') { toggleFullscreen(); }
    else if (cmd === 'trans') { c.trans = CINE_TRANS[(CINE_TRANS.indexOf(c.trans) + 1) % CINE_TRANS.length]; localStorage.setItem('cp-cine-trans', c.trans); c.showTrans(); toast('Page transition: ' + CINE_TRANS_NAME[c.trans]); }
    else if (cmd === 'skip' || cmd === 'back') { c.jump = cmd === 'skip' ? 1 : -1; return; } // stays paused if paused // arrows never raise the toolbar
    else if (cmd === 'exit') { stopCinema(); }
    ov.classList.remove('idle'); clearTimeout(c.idleT); c.idleT = setTimeout(function () { ov.classList.add('idle'); }, 3000);
  }
  function stopCinema() {
    var r = RD, c = r && r.cine; if (!c) { return; }
    c.gen++; clearTimeout(c.idleT); c.el.remove(); r.cine = null; if (c.fsAuto) { exitFullscreen(); }
    showPage(clamp(c.page, 0, r.count - 1), true);
  }
  function cineKey(e) {
    var k = e.key, kc = e.keyCode, used = true;
    if (k === 'Escape' || kc === 10009 || k === 'XF86Back' || k === 'w' || k === 'W') { cineCmd('exit'); }
    else if (k === ' ' || k === 'k' || k === 'K' || k === 'Enter' || kc === 415 || kc === 19) { cineCmd('pause'); }
    else if (k === 'ArrowUp' || k === '+' || k === '=') { cineCmd('fast'); } else if (k === 'ArrowDown' || k === '-') { cineCmd('slow'); }
    else if (k === 'ArrowRight' || kc === 417) { cineCmd(RD.settings.rtl ? 'back' : 'skip'); } else if (k === 'ArrowLeft' || kc === 412) { cineCmd(RD.settings.rtl ? 'skip' : 'back'); }
    else if (k === 'f' || k === 'F') { toggleFullscreen(); }
    else { used = false; }
    if (used) { e.preventDefault(); e.stopPropagation(); }
  }
  function cineRun(c, gen) {
    var r = RD, view = $('.cine-view', c.el), img = $('.cine-img', c.el), live = function () { return RD === r && r.cine === c && c.gen === gen; };
    var i = c.page;
    $('.cine-pg', c.el).textContent = 'Page ' + (i + 1) + ' / ' + r.count;
    r.page = i; r.spread = [i]; r.stack = []; markDirty();
    try { var sl = $('[data-r=slider]', r.el); if (sl) { sl.value = i; } } catch (x) { /* ignore */ }
    view.style.opacity = '0';
    pageUrl(i).then(cineLoad).then(function (im) {
      if (!live()) { return; }
      pageUrl(i + 1).catch(function () { });
      var vw = view.clientWidth, vh = view.clientHeight, iw = im.naturalWidth, ih = im.naturalHeight;
      var st = r.settings; img.style.filter = st.night ? 'brightness(' + (1 - st.dim / 100) + ') sepia(' + (st.warm / 160).toFixed(2) + ')' : '';
      img.src = im.src; img.style.width = iw + 'px'; img.style.height = ih + 'px';
      var stops = cineStops(im, i === 0, !!st.rtl, vw, vh, c.smart);
      var startN = c.startLast ? stops.length - 1 : 0; c.startLast = false; c.jump = 0;
      var carry = c.carry; c.carry = null; var flowIn = carry === 'flow' && stops.length > 1 && startN === 0; if (flowIn) { startN = 1; }
      var s0 = stops[startN];
      img.style.transition = 'none';
      img.style.transform = flowIn ? cineTransform({ s: s0.s * 1.12, cx: s0.cx, cy: s0.cy - 0.08 * vh / s0.s }, iw, ih, vw, vh) : cineTransform(s0, iw, ih, vw, vh);
      void img.offsetWidth;
      if (carry === 'book') {
        view.style.transition = 'none'; view.style.transformOrigin = 'left center'; view.style.transform = 'perspective(1600px) rotateY(14deg)'; view.style.opacity = '0'; void view.offsetWidth;
        view.style.transition = 'transform .45s ease-out, opacity .35s'; view.style.transform = 'perspective(1600px) rotateY(0deg)'; view.style.opacity = '1';
        setTimeout(function () { view.style.transition = ''; view.style.transform = ''; view.style.transformOrigin = ''; }, 520);
      } else if (carry === 'flow') { view.style.transition = 'opacity .4s ease-out'; view.style.opacity = '1'; setTimeout(function () { view.style.transition = ''; }, 460); }
      else { view.style.transition = ''; view.style.transform = ''; view.style.opacity = '1'; }
      function nextPage() {
        var done = function (ok2) {
          if (!ok2 || !live()) { return; }
          if (i + 1 >= r.count) { stopCinema(); showEnd(); return; }
          c.page = i + 1; cineRun(c, ++c.gen);
        };
        if (c.trans === 'book' && !TV && i + 1 < r.count) {
          c.carry = 'book'; view.style.transformOrigin = 'left center'; view.style.transition = 'transform .45s ease-in, opacity .45s ease-in';
          view.style.transform = 'perspective(1600px) rotateY(-86deg)'; view.style.opacity = '0.15';
          return cineWait(c, gen, 0.5).then(done);
        }
        if (c.trans === 'flow' && i + 1 < r.count) {
          var ls = stops[stops.length - 1]; c.carry = 'flow';
          img.style.transition = 'transform .6s cubic-bezier(.5,0,1,1)';
          img.style.transform = cineTransform({ s: ls.s * 1.12, cx: ls.cx, cy: ls.cy + 0.08 * vh / ls.s }, iw, ih, vw, vh);
          view.style.transition = 'opacity .45s ease-in .12s'; view.style.opacity = '0';
          return cineWait(c, gen, 0.6).then(done);
        }
        view.style.opacity = '0';
        return cineWait(c, gen, 0.5).then(done);
      }
      function at(n, first) { // show stop n, wait out its dwell; arrow keys set c.jump to move by whole stops
        if (!live()) { return; }
        if (n < 0) { if (i <= 0) { n = 0; } else { c.page = i - 1; c.startLast = true; cineRun(c, ++c.gen); return; } }
        if (n >= stops.length) { return nextPage(); }
        var stop = stops[n], move = first === 2 ? 0 : (first === 3 ? 0.55 : (first === 4 ? 0.8 : (stop.slow ? stop.dwell : 0.95))), arrive = move, fixed = first === 3 || first === 4;
        img.style.transition = move === 0 ? 'none' : 'transform ' + (move / (fixed ? 1 : c.speed)).toFixed(2) + 's ' + (stop.slow && !fixed ? 'linear' : (first === 4 ? 'cubic-bezier(.15,.7,.2,1)' : 'cubic-bezier(.45,0,.2,1)'));
        img.style.transform = cineTransform(stop, iw, ih, vw, vh);
        if (c.smart && stop.boom) { setTimeout(function () { if (live() && !c.paused) { view.classList.remove('shake'); void view.offsetWidth; view.classList.add('shake'); } }, Math.max(0, (arrive * 0.8 / c.speed) * 1000)); }
        return cineWait(c, gen, (first === 3 ? 0.4 : (first === 4 ? 0.7 : move * (stop.slow ? 1 : 0.9))) + (stop.slow ? 0.2 : stop.dwell)).then(function (ok) {
          if (!ok || !live()) { return; }
          if (ok === 'j') { var j = c.jump; c.jump = 0; return at(n + j, 3); }
          return at(n + 1, 0);
        });
      }
      if (flowIn) { return at(startN, 4); }
      return cineWait(c, gen, 0.45).then(function (ok) {
        if (!ok || !live()) { return; }
        if (ok === 'j') { var j = c.jump; c.jump = 0; return at(startN + j, 3); }
        return at(startN, 2);
      });
    }).catch(function () { if (live()) { if (i + 1 >= r.count) { stopCinema(); showEnd(); } else { c.page = i + 1; cineRun(c, ++c.gen); } } });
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
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function enterFullscreen(quiet) {
    var el = RD && RD.el; if (!el || fsElement()) { return; }
    var f = el.requestFullscreen || el.webkitRequestFullscreen; if (!f) { if (!quiet) { toast('Full screen is not available here.'); } return; }
    try { var p = f.call(el); if (p && p.catch) { p.catch(function () { if (!quiet) { toast('Full screen is not allowed here.'); } }); } } catch (e) { if (!quiet) { toast('Full screen is not allowed here.'); } }
  }
  function exitFullscreen() { var f = document.exitFullscreen || document.webkitExitFullscreen; if (fsElement() && f) { try { var p = f.call(document); if (p && p.catch) { p.catch(function () { }); } } catch (e) { /* ignore */ } } }
  function toggleFullscreen() { if (fsElement()) { exitFullscreen(); } else { enterFullscreen(false); } }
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
      '<h4>More</h4><div class="row"><button class="btn small" data-x="cine">Watch like a movie (W)</button><button class="btn small" data-x="zoom">Zoom (Z)</button><button class="btn small" data-x="full">Full screen (F)</button>' +
      (nextIssue(-1) ? '<button class="btn small" data-x="prev">Previous issue</button>' : '') + (nextIssue(1) ? '<button class="btn small" data-x="next">Next issue</button>' : '') + '</div>' +
      '<p class="cp-sub" style="margin-bottom:0">Keys: arrows turn pages, Space next, W watch like a movie, B bookmark, D two pages, R direction, N night, S settings, H hide controls.</p>';
    p.addEventListener('click', function (e) {
      var b = e.target.closest('[data-k]'); var x = e.target.closest('[data-x]');
      if (b && b.tagName === 'BUTTON') { var v = b.getAttribute('data-v'); setSetting(b.getAttribute('data-k'), v === 'true' ? true : v === 'false' ? false : v); refreshPanel(); }
      if (x) { var a = x.getAttribute('data-x'); if (a === 'cine') { startCinema(); } else if (a === 'zoom') { toggleZoom(); } else if (a === 'full') { toggleFullscreen(); } else if (a === 'prev') { gotoIssue(-1); } else if (a === 'next') { gotoIssue(1); } }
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
