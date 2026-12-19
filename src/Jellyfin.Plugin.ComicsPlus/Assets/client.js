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

    var timer = null;
    function schedule() { clearTimeout(timer); timer = setTimeout(addButton, 250); }
    window.addEventListener('hashchange', schedule);
    new MutationObserver(function () { if (itemId()) { schedule(); } }).observe(document.body, { childList: true, subtree: true });
    var wait = setInterval(function () {
      if (api() && api().getCurrentUserId && api().getCurrentUserId()) {
        clearInterval(wait);
        config().then(function (c) { window.__comicsPlusCfg = c; if (c && !c.killSwitch) { schedule(); } });
      }
    }, 1500);
    setTimeout(function () { clearInterval(wait); }, 120000);
  } catch (e) { /* never break the page */ }
})();
