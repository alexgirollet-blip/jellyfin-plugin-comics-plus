/* Comics Plus: small script injected into Jellyfin's web client (through File Transformation).
 * It only (1) adds a "Read with Comics Plus" button on comic detail pages and (2) optionally sends Play on a
 * comic to the Comics Plus reader. Every step is wrapped so a problem here can never break the web client. */
(function () {
  'use strict';
  try {
    if (window.__comicsPlusClient) { return; }
    window.__comicsPlusClient = true;
    var EXT = /\.(cbz|zip|cbr|rar|cb7|7z|cbt|tar)$/i;
    var cfgPromise = null, cur = { id: null, ok: false }, cache = {};

    function api() { return window.ApiClient || null; }
    function appUrl(id) { return api().getUrl('ComicsPlus/app') + '#/read/' + id; }
    function config() {
      if (!cfgPromise) { cfgPromise = api().fetch({ url: api().getUrl('ComicsPlus/Config'), type: 'GET', dataType: 'json' }).catch(function () { return null; }); }
      return cfgPromise;
    }
    function itemId() { var m = /[?&]id=([0-9a-f-]{32,36})/i.exec(location.hash); return /#\/details/.test(location.hash) && m ? m[1] : null; }
    function isComic(id) {
      if (cache[id] !== undefined) { return Promise.resolve(cache[id]); }
      var a = api(); if (!a || !a.getCurrentUserId()) { return Promise.resolve(false); }
      return a.getItem(a.getCurrentUserId(), id).then(function (it) { return (cache[id] = it && it.Type === 'Book' && EXT.test(it.Path || '')); }, function () { return false; });
    }
    function visible() { var pages = document.querySelectorAll('.libraryPage:not(.hide)'); return pages[pages.length - 1] || document; }

    function addButton() {
      var id = itemId(); if (!id || !api()) { return; }
      isComic(id).then(function (ok) {
        cur = { id: id, ok: ok };
        if (!ok) { return; }
        var host = visible().querySelector('.mainDetailButtons');
        if (!host || host.querySelector('.comicsplus-read')) { return; }
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'button-flat detailButton emby-button comicsplus-read'; b.title = 'Read with Comics Plus';
        b.innerHTML = '<div class="detailButton-content"><span class="material-icons detailButton-icon auto_stories" aria-hidden="true"></span><span class="detailButton-text">Read with Comics Plus</span></div>';
        b.addEventListener('click', function (e) { e.preventDefault(); location.href = appUrl(id); });
        host.insertBefore(b, host.firstChild);
      });
    }

    // Send Play on a comic to Comics Plus (capture phase, so it runs before Jellyfin's own handler).
    document.addEventListener('click', function (e) {
      try {
        var c = window.__comicsPlusCfg; if (!c || !c.replaceReader) { return; }
        var btn = e.target.closest && e.target.closest('.btnPlay, .btnResume, [data-action="play"], [data-action="resume"]');
        if (!btn) { return; }
        var card = btn.closest('[data-type="Book"][data-id]');
        var id = card ? card.getAttribute('data-id') : (cur.ok && itemId() === cur.id && btn.closest('.mainDetailButtons') ? cur.id : null);
        if (!id) { return; }
        e.preventDefault(); e.stopImmediatePropagation();
        location.href = appUrl(id);
      } catch (x) { /* never break the page */ }
    }, true);


    // ---- "Comics you can request" row on Jellyfin's own search page ----------------------------------
    var sq = { shown: '', token: 0, cache: {}, timer: null, css: false };
    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function searchQuery() {
      if (!/#\/search/.test(location.hash)) { return ''; }
      var m = /[?&]query=([^&]*)/.exec(location.hash);
      try { return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')).trim() : ''; } catch (e) { return ''; }
    }
    function searchCss() {
      if (sq.css) { return; } sq.css = true;
      var st = document.createElement('style');
      st.textContent = '.comicsplus-search{padding:0 3.3% 2em;margin-top:1.2em}.comicsplus-search h2{margin:0 0 .6em;display:flex;align-items:center;gap:.5em}' +
        '.comicsplus-search .cp-note{opacity:.7;font-size:.9em;margin:0 0 .8em}.comicsplus-search .cp-row{display:flex;gap:14px;overflow-x:auto;padding-bottom:10px}' +
        '.comicsplus-search .cp-card{flex:0 0 150px;width:150px}.comicsplus-search .cp-cover{width:150px;height:225px;border-radius:6px;background:#222 center/cover no-repeat}' +
        '.comicsplus-search .cp-t{margin-top:6px;font-size:.95em;line-height:1.25;max-height:2.5em;overflow:hidden}.comicsplus-search .cp-s{opacity:.65;font-size:.8em;margin:2px 0 6px}' +
        '.comicsplus-search .cp-b{font:inherit;padding:.45em .9em;border-radius:4px;border:0;cursor:pointer;background:var(--theme-primary-color,#00a4dc);color:#fff}' +
        '.comicsplus-search .cp-b[disabled]{opacity:.6;cursor:default}.comicsplus-search .cp-chip{display:inline-block;padding:.3em .7em;border-radius:4px;background:rgba(255,255,255,.14);font-size:.85em}' +
        '.comicsplus-search a{color:inherit}';
      document.head.appendChild(st);
    }
    function renderSearch(box, q, list) {
      var head = '<h2><span class="material-icons auto_stories" aria-hidden="true"></span>Comics you can request</h2>';
      if (!list.length) { box.innerHTML = head + '<p class="cp-note">Nothing found for "' + esc(q) + '" in the comic catalogue. You can also search by writer or artist name.</p>'; return; }
      var by = list[0] && list[0].by ? '<p class="cp-note">' + (list[0].exact ? 'Series by ' : 'Closest creator match: ') + esc(list[0].by) + ' first, then series matching "' + esc(q) + '".</p>' : '';
      box.innerHTML = head + '<p class="cp-note">Requests are accepted automatically and download in the background. <a href="' + appUrl('').replace('#/read/', '#/discover') + '">Discover new comics</a></p>' + by + '<div class="cp-row">' +
        list.slice(0, 24).map(function (r, i) {
          var st = r.inLibrary ? '<span class="cp-chip">In your library</span>' : r.requested ? '<span class="cp-chip">Requested</span>' : '<button type="button" class="cp-b" data-i="' + i + '">Request</button>';
          return '<div class="cp-card"><div class="cp-cover" style="background-image:url(\'' + esc(r.image) + '\')"></div><div class="cp-t" title="' + esc(r.description) + '">' + esc(r.name) + '</div><div class="cp-s">' + esc(r.publisher) + ' &middot; ' + esc(r.year) + ' &middot; ' + r.issues + ' issues</div>' + st + '</div>';
        }).join('') + '</div>';
      box._list = list;
    }
    function updateSearch() {
      try {
        var c = window.__comicsPlusCfg; if (!c || !c.searchRequests || !api()) { return; }
        var q = searchQuery(), host = document.querySelector('#searchPage:not(.hide)');
        var box = host && host.querySelector('.comicsplus-search');
        if (!host || q.length < 3) { if (box) { box.remove(); } sq.shown = ''; sq.token++; return; }
        searchCss();
        if (!box) {
          box = document.createElement('div'); box.className = 'comicsplus-search';
          box.addEventListener('click', onSearchClick); host.appendChild(box); sq.shown = '';
        }
        if (sq.shown === q) { return; }
        sq.shown = q; var t = ++sq.token;
        if (sq.cache[q]) { renderSearch(box, q, sq.cache[q]); return; }
        box.innerHTML = '<h2><span class="material-icons auto_stories" aria-hidden="true"></span>Comics you can request</h2><p class="cp-note">Searching the comic catalogue... this can take a few seconds.</p>';
        var get = function (path) {
          var key = 'cp-c:jf:' + path + q, hit = null;
          try { hit = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { hit = null; }
          if (hit && Date.now() - hit.t < 30 * 60 * 1000) { return Promise.resolve(hit.d); }
          return api().fetch({ url: api().getUrl(path + encodeURIComponent(q)), type: 'GET', dataType: 'json' }).then(function (d) {
            try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d: d })); } catch (e) { /* ignore */ }
            return d;
          });
        };
        var titles = get('ComicsPlus/Search?q=').catch(function () { return null; });
        var creator = c.discover ? get('ComicsPlus/Creator?q=').catch(function () { return null; }) : Promise.resolve(null);
        Promise.all([titles, creator]).then(function (r) {
          if (t !== sq.token) { return; }
          var list = (r[1] && r[1].name && r[1].items ? r[1].items.slice(0, 12).map(function (x) { x.by = r[1].name; x.exact = r[1].exact; return x; }) : []);
          var seen = {}; list.forEach(function (x) { seen[x.comicId] = 1; });
          (r[0] || []).forEach(function (x) { if (!seen[x.comicId]) { list.push(x); } });
          if (!r[0] && !list.length) { box.innerHTML = ''; sq.shown = ''; return; }
          sq.cache[q] = list; renderSearch(box, q, list);
        });
      } catch (e) { /* never break the page */ }
    }
    function onSearchClick(e) {
      try {
        var b = e.target.closest && e.target.closest('.cp-b'); if (!b) { return; }
        var box = e.currentTarget, r = box._list && box._list[parseInt(b.getAttribute('data-i'), 10)]; if (!r) { return; }
        b.disabled = true; b.textContent = 'Requesting...';
        api().fetch({ url: api().getUrl('ComicsPlus/Requests'), type: 'POST', data: JSON.stringify({ comicId: r.comicId, name: r.name, year: r.year, publisher: r.publisher, image: r.image }), contentType: 'application/json', dataType: 'json' }).then(function () {
          try { Object.keys(localStorage).filter(function (k) { return k.indexOf('cp-c:') === 0; }).forEach(function (k) { localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
          r.requested = true; b.outerHTML = '<span class="cp-chip">Requested, downloading soon</span>';
        }, function (resp) {
          b.disabled = false; b.textContent = 'Request';
          var show = function (m) { if (window.Dashboard && Dashboard.alert) { Dashboard.alert({ title: 'Comics Plus', message: m }); } else { alert(m); } };
          if (resp && resp.json) { resp.json().then(function (j) { show((j && j.error) || 'The request failed.'); }, function () { show('The request failed.'); }); } else { show('The request failed.'); }
        });
      } catch (x) { /* never break the page */ }
    }
    function scheduleSearch() { clearTimeout(sq.timer); sq.timer = setTimeout(updateSearch, 900); }


    // ---- "Open in Komga" button on comic (books) library pages ---------------------------------------
    var kg = { id: null, ok: false, cache: {} };
    function libraryParam() { var m = /[?&](?:topParentId|parentId)=([0-9a-f]{32})/i.exec(location.hash); return m ? m[1] : null; }
    function updateKomga() {
      try {
        var c = window.__comicsPlusCfg, old = document.querySelector('.comicsplus-komga');
        var id = c && c.komgaUrl && api() && api().getCurrentUserId() ? libraryParam() : null;
        if (!id) { if (old) { old.remove(); } return; }
        var show = function (ok) {
          var o2 = document.querySelector('.comicsplus-komga');
          if (!ok) { if (o2) { o2.remove(); } return; }
          if (o2) { return; }
          var a = document.createElement('a');
          a.className = 'comicsplus-komga'; a.href = c.komgaUrl; a.target = '_blank'; a.rel = 'noopener';
          a.innerHTML = '<span class="material-icons" aria-hidden="true" style="font-size:1.2em;vertical-align:-.2em">open_in_new</span> Open in Komga';
          a.style.cssText = 'position:fixed;top:4.6em;right:1.2em;z-index:1000;padding:.55em 1em;border-radius:6px;background:var(--theme-primary-color,#00a4dc);color:#fff;text-decoration:none;font-size:.95em;box-shadow:0 2px 8px rgba(0,0,0,.4)';
          document.body.appendChild(a);
        };
        if (kg.cache[id] !== undefined) { show(kg.cache[id]); return; }
        api().getItem(api().getCurrentUserId(), id).then(function (it) { kg.cache[id] = !!it && it.CollectionType === 'books'; if (libraryParam() === id) { show(kg.cache[id]); } }, function () { kg.cache[id] = false; });
      } catch (e) { /* never break the page */ }
    }
    var kgTimer = null;
    function scheduleKomga() { clearTimeout(kgTimer); kgTimer = setTimeout(updateKomga, 400); }

    var timer = null;
    function schedule() { clearTimeout(timer); timer = setTimeout(addButton, 250); }
    window.addEventListener('hashchange', function () { schedule(); scheduleSearch(); scheduleKomga(); });
    new MutationObserver(function () { if (itemId()) { schedule(); } else if (/#\/search/.test(location.hash)) { scheduleSearch(); } else if (libraryParam()) { scheduleKomga(); } }).observe(document.body, { childList: true, subtree: true });
    var wait = setInterval(function () {
      if (api() && api().getCurrentUserId && api().getCurrentUserId()) {
        clearInterval(wait);
        config().then(function (c) { window.__comicsPlusCfg = c; if (c && !c.killSwitch) { schedule(); scheduleSearch(); scheduleKomga(); } });
      }
    }, 1500);
    setTimeout(function () { clearInterval(wait); }, 120000);
  } catch (e) { /* never break the page */ }
})();
