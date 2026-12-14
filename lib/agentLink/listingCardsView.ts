// 个人 agent 的连接 · the listing cards as a view inside the agent's own product (MCP Apps,
// lib/mcp/apps.ts). One self-contained HTML document: no script, style, font or frame is loaded
// from anywhere; the only thing it fetches is each card's photo, from our own card-photo address.
//
// It is the second layout of the listing card. The first — and the one that decides how a card
// looks — is components/listings/ListingCardView.tsx, which is React and cannot run in another
// product's sandbox. This one copies its measurements (16:9 photo, 12px body, the price and the
// size row on one line, the bed · bath · area icons, the note bar) and places the words that
// lib/agentLink/listingCards.ts computed with the site's own helpers; it composes no sentence of
// its own. tests/agentCards20261213 keeps the two layouts' numbers and icons in step: change the
// card on the site and that test says what to change here.
//
// The cards stand in ONE row that slides sideways. Every host's design rules ask for that (an inline
// view's height is capped, on a phone with no scrolling inside it — a grid of ten cards would be cut
// off), and it is how a phone shows a set of cards anyway. Two round buttons move the row for
// someone with a mouse; they appear only when there is more than fits.
//
// What the document does:
//   · speaks the view side of MCP Apps over postMessage: ui/initialize → ui/notifications/initialized,
//     then draws on ui/notifications/tool-result, follows ui/notifications/host-context-changed
//     (language, theme, the host's CSS variables), reports its height with
//     ui/notifications/size-changed, and asks the host to open a card's link with ui/open-link;
//   · reads one thing from the result: _meta["stayloop/cards"]. A result without it (the cards are
//     switched off, or the tool refused) draws one link to Stayloop — the only words this document
//     has of its own — because the text answer the model received is complete without the view;
//   · puts every string on the page with textContent. A listing's address and a client's name
//     are typed by people; nothing they typed is ever parsed as markup;
//   · opens only links that start with https://www.stayloop.ai/ and loads only photos that start
//     with our card-photo address — whatever the payload says.
import { MCP_APP_PROTOCOL_VERSION, type McpUiResource } from '@/lib/mcp/apps'
import { CARD_PHOTO_PATH, cardPhotoOrigin } from './cardPhoto'
import { CARDS_META_KEY } from './listingCards'

/** The view's address. The number is part of it: a host may keep a document it has read, so a changed layout is a new address. */
export const LISTING_CARDS_URI = 'ui://stayloop/listing-cards-v1.html'

const DOCUMENT = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Stayloop</title>
<style>
html, body { margin: 0; padding: 0; background: transparent; }
body { font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter Tight", "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif); color: #171717; -webkit-font-smoothing: antialiased; }
#root { padding: 2px; }
.head { display: flex; align-items: baseline; justify-content: flex-start; gap: 8px; margin: 0 2px 8px; font-size: 13px; color: var(--color-text-secondary, #52525B); }
.head b { font-weight: 700; color: var(--color-text-primary, #1B1B3C); }
[data-theme="dark"] .head, [data-theme="dark"] .more, [data-theme="dark"] .empty { color: var(--color-text-secondary, #D4D4D8); }
[data-theme="dark"] .head b { color: var(--color-text-primary, #FAFAFA); }
.head .nav { display: none; gap: 6px; margin-left: auto; }
.head.slides .nav { display: inline-flex; }
.head .nav button { width: 26px; height: 26px; border-radius: 50%; border: 1px solid #E8E2D2; background: #fff; color: #1B1B3C; font-size: 15px; line-height: 1; padding: 0; cursor: pointer; }
.head .nav button:disabled { opacity: 0.35; cursor: default; }
.grid { display: flex; gap: 12px; align-items: stretch; overflow-x: auto; overscroll-behavior-x: contain; scroll-snap-type: x proximity; scrollbar-width: thin; padding: 2px 2px 6px; margin: -2px; }
.card { position: relative; display: flex; flex-direction: column; flex: 0 0 248px; box-sizing: border-box; scroll-snap-align: start; background: #fff; color: #171717; border: 1px solid #E8E2D2; border-radius: 12px; overflow: hidden; text-decoration: none; }
.grid.one .card { flex-basis: min(340px, 100%); }
.card:focus-visible { outline: 2px solid #00ACE4; outline-offset: 2px; }
.photo { position: relative; aspect-ratio: 16 / 9; background: #EEF2F5; flex: none; overflow: hidden; }
.photo img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.dots { position: absolute; bottom: 10px; left: 0; right: 0; display: flex; justify-content: center; gap: 4px; }
.dots i { width: 6px; height: 6px; border-radius: 50%; background: rgba(255,255,255,0.55); }
.dots i:first-child { background: #fff; }
.count { position: absolute; bottom: 10px; right: 10px; background: rgba(0,0,0,0.65); color: #fff; padding: 3px 8px; border-radius: 4px; font-family: "JetBrains Mono", ui-monospace, Menlo, monospace; font-size: 10.5px; }
.badge { position: absolute; top: 10px; left: 10px; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; color: #fff; }
.badge.ok { background: rgba(4,120,87,0.92); }
.badge.wait { background: rgba(180,83,9,0.92); }
.body { padding: 12px; flex: 1 1 auto; }
.kicker { font-size: 12px; color: #71717A; }
.title { font-size: 15px; font-weight: 700; color: #1B1B3C; margin-top: 2px; line-height: 1.3; overflow-wrap: anywhere; }
.test { display: inline-block; margin-top: 4px; border: 1px solid #FCD34D; background: #FFFBEB; color: #92400E; border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 700; }
.row { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; column-gap: 8px; row-gap: 3px; margin-top: 5px; }
.price { font-size: 20px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.25; }
.price small { font-size: 12px; font-weight: 500; color: #71717A; }
.size { font-size: 13px; color: #171717; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding-bottom: 3px; }
.size > span { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; white-space: nowrap; }
.size svg { width: 14px; height: 14px; color: #6B7280; flex: none; }
.facts { font-size: 12.5px; color: #3F3F46; margin-top: 4px; }
.source { font-size: 13px; color: #3F3F46; margin-top: 4px; overflow-wrap: anywhere; }
.source b { font-weight: 600; color: #171717; }
.note { flex: none; border-top: 1px solid #E8E2D2; padding: 7px 12px; font-size: 11.5px; line-height: 1.4; background: rgba(180,83,9,0.05); color: #92400E; }
.more { display: inline-block; margin: 10px 2px 2px; font-size: 13px; color: var(--color-text-secondary, #52525B); text-decoration: underline; text-underline-offset: 2px; }
.empty { margin: 0 2px; font-size: 14px; color: var(--color-text-secondary, #52525B); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
</head>
<body>
<div id="root"></div>
<script>
(function () {
  'use strict';
  var KEY = '__CARDS_KEY__';
  var PHOTO_PREFIX = '__PHOTO_PREFIX__';
  var LINK_PREFIX = 'https://www.stayloop.ai/';
  var UI_VERSION = '__UI_VERSION__';
  // the same three line icons as the card on Stayloop (bed, bath, area)
  var ICONS = {
    bed: ['M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7', 'M3 15h18', 'M6 9V6a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3'],
    bath: ['M4 12h16v3a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-3z', 'M6 12V6a2 2 0 0 1 4 0', 'M7 19l-1 2M17 19l1 2'],
    sqft: ['M4 4h16v16H4z', 'M4 9h5V4M15 20v-5h5']
  };
  var root = document.getElementById('root');
  var host = window.parent;
  var doc = document.documentElement;
  var lang = /^zh/i.test(navigator.language || '') ? 'zh' : 'en';
  var payload = null, plain = false, drawn = false, hostOpensLinks = false, seq = 1, waiting = {}, lastHeight = -1;

  function post(message) { try { if (host && host !== window) host.postMessage(message, '*'); } catch (e) {} }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = seq++;
      waiting[id] = { resolve: resolve, reject: reject };
      post({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
    });
  }
  function notify(method, params) { post({ jsonrpc: '2.0', method: method, params: params || {} }); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function icon(kind) {
    var paths = ICONS[kind];
    if (!paths) return null;
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < paths.length; i++) { var p = document.createElementNS(NS, 'path'); p.setAttribute('d', paths[i]); s.appendChild(p); }
    return s;
  }
  function pick(pair) { return pair && typeof pair === 'object' ? (pair[lang] || pair.en || pair.zh || '') : ''; }
  function okLink(u) { return typeof u === 'string' && u.indexOf(LINK_PREFIX) === 0; }
  function okPhoto(u) { return typeof u === 'string' && u.indexOf(PHOTO_PREFIX) === 0; }

  function link(a, url) {
    if (!okLink(url)) return;
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.addEventListener('click', function (ev) {
      // a sandboxed frame cannot open a tab itself: the host does it, when it says it can
      if (!hostOpensLinks) return;
      ev.preventDefault();
      request('ui/open-link', { url: url }).catch(function () {});
    });
  }

  function card(c, index) {
    var w = c && (c[lang] || c.en || c.zh);
    var a = el('a', 'card');
    if (!w) return a;
    link(a, c.href);
    a.setAttribute('aria-label', String(w.open || '') + ' · ' + String(w.title || ''));

    var photo = el('div', 'photo');
    if (okPhoto(c.image)) {
      var img = el('img');
      // the cards one sees at once load now; the ones further along the row, when the row gets there
      img.alt = ''; img.loading = index < 3 ? 'eager' : 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); };
      img.src = c.image;
      photo.appendChild(img);
    }
    var n = Number(c.photos) || 0;
    if (n > 1 && n <= 8) {
      var dots = el('span', 'dots');
      for (var i = 0; i < n; i++) dots.appendChild(el('i'));
      photo.appendChild(dots);
    } else if (n > 8) {
      photo.appendChild(el('span', 'count', '1 / ' + n));
    }
    if (w.badge && w.badge.text) photo.appendChild(el('span', 'badge ' + (w.badge.tone === 'ok' ? 'ok' : 'wait'), w.badge.text));
    a.appendChild(photo);

    var body = el('div', 'body');
    if (w.kicker) body.appendChild(el('div', 'kicker', w.kicker));
    body.appendChild(el('div', 'title', w.title || ''));
    if (w.test) { var t = el('div'); t.appendChild(el('span', 'test', w.test)); body.appendChild(t); }
    var row = el('div', 'row');
    if (typeof c.price === 'number' && isFinite(c.price)) {
      var price = el('div', 'price', '$' + Math.round(c.price).toLocaleString('en-CA'));
      price.appendChild(el('small', null, w.per || ''));
      row.appendChild(price);
    }
    var facts = Array.isArray(w.size) ? w.size : [];
    if (facts.length) {
      var size = el('div', 'size');
      for (var j = 0; j < facts.length; j++) {
        var f = facts[j] || {};
        var item = el('span');
        var ic = icon(f.key);
        if (ic) item.appendChild(ic);
        if (ic && f.short && f.short !== f.text) {
          var shown = el('span', null, f.short); shown.setAttribute('aria-hidden', 'true');
          item.appendChild(shown); item.appendChild(el('span', 'sr', f.text));
          item.title = String(f.text || '');
        } else {
          item.appendChild(document.createTextNode(String(f.text || '')));
        }
        size.appendChild(item);
      }
      row.appendChild(size);
    }
    if (row.childNodes.length) body.appendChild(row);
    if (Array.isArray(w.facts) && w.facts.length) body.appendChild(el('div', 'facts', w.facts.join(' · ')));
    if (w.source && (w.source.lead || w.source.strong)) {
      var src = el('div', 'source', w.source.lead || '');
      src.appendChild(el('b', null, w.source.strong || ''));
      body.appendChild(src);
    }
    a.appendChild(body);
    if (w.note) a.appendChild(el('div', 'note', w.note));
    return a;
  }

  function draw() {
    root.textContent = '';
    doc.lang = lang === 'zh' ? 'zh-CN' : 'en';
    if (!payload) {
      if (!plain) return;
      var home = el('a', 'more', lang === 'zh' ? '在 Stayloop 上查看' : 'Open on Stayloop');
      link(home, LINK_PREFIX);
      root.appendChild(home);
      drawn = true;
      size();
      return;
    }
    var cards = Array.isArray(payload.cards) ? payload.cards.slice(0, 12) : [];
    var head = el('div', 'head');
    head.appendChild(el('b', null, pick(payload.heading)));
    head.appendChild(el('span', null, pick(payload.count)));
    root.appendChild(head);
    if (cards.length) {
      var grid = el('div', 'grid' + (cards.length === 1 ? ' one' : ''));
      for (var i = 0; i < cards.length; i++) grid.appendChild(card(cards[i], i));
      root.appendChild(grid);
      slider(head, grid);
    } else {
      root.appendChild(el('div', 'empty', pick(payload.empty)));
    }
    if (payload.more && okLink(payload.more.href)) {
      var more = el('a', 'more', pick(payload.more));
      link(more, payload.more.href);
      root.appendChild(more);
    }
    drawn = true;
    size();
  }

  // the two buttons that move the row, for someone without a touch screen; shown only when the row overflows
  function slider(head, grid) {
    var nav = el('span', 'nav');
    var prev = el('button', null, '\u2039'), next = el('button', null, '\u203A');
    prev.type = 'button'; next.type = 'button';
    prev.setAttribute('aria-label', lang === 'zh' ? '往前' : 'Previous');
    next.setAttribute('aria-label', lang === 'zh' ? '往后' : 'Next');
    function step(dir) { grid.scrollBy({ left: dir * Math.max(260, grid.clientWidth - 120), behavior: 'smooth' }); }
    function state() {
      var over = grid.scrollWidth - grid.clientWidth > 4;
      head.className = over ? 'head slides' : 'head';
      prev.disabled = grid.scrollLeft <= 2;
      next.disabled = grid.scrollLeft >= grid.scrollWidth - grid.clientWidth - 2;
    }
    prev.addEventListener('click', function () { step(-1); });
    next.addEventListener('click', function () { step(1); });
    grid.addEventListener('scroll', state, { passive: true });
    window.addEventListener('resize', state);
    nav.appendChild(prev); nav.appendChild(next);
    head.appendChild(nav);
    state();
    setTimeout(state, 60);
  }

  function size() {
    if (!drawn) return;
    var box = doc.getBoundingClientRect();
    var h = Math.ceil(box.height);
    if (h === lastHeight) return;
    lastHeight = h;
    notify('ui/notifications/size-changed', { width: Math.ceil(box.width), height: h });
  }

  function context(c) {
    if (!c || typeof c !== 'object') return;
    if (typeof c.locale === 'string' && c.locale) lang = /^zh/i.test(c.locale) ? 'zh' : 'en';
    if (c.theme === 'dark' || c.theme === 'light') doc.setAttribute('data-theme', c.theme);
    var vars = c.styles && c.styles.variables;
    if (vars && typeof vars === 'object') {
      for (var k in vars) {
        var v = vars[k];
        // the host's own colours and font, as plain values only
        if (/^--[a-z0-9-]+$/i.test(k) && typeof v === 'string' && v.length < 200 && !/[;{}<>]|url\(|expression\(/i.test(v)) doc.style.setProperty(k, v);
      }
    }
    if (payload || plain) draw();
  }

  function take(result) {
    if (!result || typeof result !== 'object') return;
    var meta = result._meta;
    var p = !result.isError && meta && typeof meta === 'object' ? meta[KEY] : null;
    if (p && p.v === 1 && Array.isArray(p.cards)) payload = p;
    else { payload = null; plain = true; }
    draw();
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== host) return;
    var m = ev.data;
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return;
    if (m.method == null) {
      var w = m.id != null ? waiting[m.id] : null;
      if (!w) return;
      delete waiting[m.id];
      if (m.error) w.reject(m.error); else w.resolve(m.result);
      return;
    }
    if (m.method === 'ui/notifications/tool-result') take(m.params);
    else if (m.method === 'ui/notifications/host-context-changed') context(m.params);
    else if (m.id != null) {
      // the host tears the view down, or checks it is alive: both are answered with an empty result
      if (m.method === 'ui/resource-teardown' || m.method === 'ping') post({ jsonrpc: '2.0', id: m.id, result: {} });
      else post({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
    }
  });

  if (window.ResizeObserver) new ResizeObserver(size).observe(doc);
  window.addEventListener('load', size);

  request('ui/initialize', {
    appInfo: { name: 'stayloop-listing-cards', version: '1' },
    appCapabilities: { availableDisplayModes: ['inline'] },
    protocolVersion: UI_VERSION
  }).then(function (r) {
    hostOpensLinks = !!(r && r.hostCapabilities && r.hostCapabilities.openLinks);
    context(r && r.hostContext);
    notify('ui/notifications/initialized');
  }, function () {
    notify('ui/notifications/initialized');
  });
})();
</script>
</body>
</html>
`

/** The document, with the one origin it loads photos from written in. */
export function listingCardsHtml(photoOrigin = cardPhotoOrigin()): string {
  return DOCUMENT
    .replace('__CARDS_KEY__', CARDS_META_KEY)
    .replace('__PHOTO_PREFIX__', `${photoOrigin}${CARD_PHOTO_PATH}/`)
    .replace('__UI_VERSION__', MCP_APP_PROTOCOL_VERSION)
}

/** The view as the personal endpoint serves it: photos from our own origin, nothing else from anywhere. */
export const LISTING_CARDS_VIEW: McpUiResource = {
  uri: LISTING_CARDS_URI,
  name: 'stayloop-listing-cards',
  title: 'Stayloop listing cards',
  description: 'Draws the homes a Stayloop listing tool returned as the same cards Stayloop shows: photo, address, rent, size, who lists it.',
  html: () => listingCardsHtml(),
  csp: () => ({ resourceDomains: [cardPhotoOrigin()] }),
  prefersBorder: false,
}
