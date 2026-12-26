/*!
 * Cortex feedback widget: a small "Feedback" tab for any static site or PWA.
 * One file, no dependencies, no build. It sends anonymous feedback to your CloudLink
 * Worker, and your Cortex takes it into its Inbox (tagged type/feedback, project/<app>).
 *
 *   <script src="feedback.js" defer
 *           data-app="mapme" data-version="1.4.0"
 *           data-endpoint="https://cortex-cloudlink.you.workers.dev/api/feedback/<key>"></script>
 *
 * Optional: data-slot="#selector" (put the tab inside that element instead of floating; styled by the page's
 * --fb-* custom properties), data-position="left" (default right), data-accent="#d46a8a", data-label="Feedback".
 * In code: CortexFeedback.open(), .close(), .setScreen('Settings') for apps whose screens
 * aren't in the address.
 *
 * What it sends: the text, the category, the app name and version, the screen (the page's
 * path and #hash, never the ?query) and the device type (phone / tablet / desktop).
 * No cookies, no IDs, no screenshots, no user agent. Unsent feedback waits in localStorage
 * and is retried when the device is back online. See INTEGRATION.md.
 */
(function () {
    'use strict';
    var G = typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : {};
    if (G.CortexFeedback && G.CortexFeedback.loaded) return;

    var CATEGORIES = [['', 'Something else'], ['bug', 'Bug'], ['idea', 'Idea'], ['confusing', 'Confusing'], ['wrong-recommendation', 'Wrong recommendation']];
    var MAX_TEXT = 2000, MIN_TEXT = 3;
    /* the client-side limit (the Worker has its own): this many sends in 10 minutes */
    var LIMIT = 5, WINDOW = 10 * 60 * 1000;
    /* the offline queue: at most this many, kept this long, tried this often */
    var MAX_QUEUE = 20, MAX_AGE = 7 * 24 * 3600 * 1000, MAX_TRIES = 12, RETRY_MS = 60 * 1000;

    function slug(s) {
        return String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    }

    /** phone / tablet / desktop, from the screen and the pointer only. */
    function deviceType(win) {
        try {
            var w = Math.min(win.screen && win.screen.width || win.innerWidth || 1024, win.screen && win.screen.height || win.innerHeight || 1024);
            var coarse = !!(win.matchMedia && win.matchMedia('(pointer: coarse)').matches);
            if (coarse && w < 600) return 'phone';
            if (coarse) return 'tablet';
            return 'desktop';
        } catch (e) { return ''; }
    }

    /** The page's path and #hash (no ?query: it can hold personal data). */
    function screenOf(win) {
        try { var l = win.location; return (l.pathname + (l.hash || '')).replace(/[?].*$/, '').slice(0, 120); } catch (e) { return ''; }
    }

    function read(storage, key, fallback) {
        try { var v = storage && storage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
    }
    function write(storage, key, v) {
        try { if (storage) storage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode, full: fine */ }
    }

    /**
     * The part without a page: payloads, the rate limit, sending and the offline queue.
     * opts: { endpoint, app, version, storage, fetch, now, online, win }
     */
    function core(opts) {
        var app = slug(opts.app);
        var storage = opts.storage;
        var now = opts.now || function () { return Date.now(); };
        var doFetch = opts.fetch;
        var online = opts.online || function () { return true; };
        var win = opts.win || G;
        var qKey = 'cortex-feedback:' + app + ':queue', sKey = 'cortex-feedback:' + app + ':sent';
        var screenOverride = '';

        function payload(text, category, extra) {
            extra = extra || {};
            return {
                app: app,
                version: String(opts.version || '').slice(0, 40),
                text: String(text || '').trim().slice(0, MAX_TEXT),
                category: CATEGORIES.some(function (c) { return c[0] === category; }) ? category : '',
                screen: (screenOverride || screenOf(win)).slice(0, 120),
                device: deviceType(win),
                elapsed: typeof extra.elapsed === 'number' ? Math.round(extra.elapsed) : undefined,
                website: extra.website || '',
            };
        }

        function recent() { var t = now(); return read(storage, sKey, []).filter(function (x) { return typeof x === 'number' && t - x < WINDOW; }); }
        function canSend() { return recent().length < LIMIT; }
        function queue() { return read(storage, qKey, []); }
        function enqueue(p) {
            var q = queue().concat([{ p: p, at: now(), tries: 0 }]);
            write(storage, qKey, q.slice(-MAX_QUEUE));
        }

        /** → 'ok' | 'retry' (offline, server busy) | { error } (the Worker said no: don't retry) */
        function post(p) {
            if (!doFetch || !opts.endpoint) return Promise.resolve({ error: 'feedback isn\'t set up (data-endpoint is missing)' });
            return doFetch(opts.endpoint, {
                method: 'POST',
                // text/plain keeps it a "simple" request: no CORS preflight
                headers: { 'content-type': 'text/plain;charset=UTF-8' },
                body: JSON.stringify(p),
                credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', keepalive: true,
            }).then(function (r) {
                if (r.ok) return 'ok';
                if (r.status === 429 || r.status >= 500) return 'retry';
                return Promise.resolve(r.json ? r.json().catch(function () { return {}; }) : {}).then(function (v) { return { error: (v && v.error) || ('feedback failed (HTTP ' + r.status + ')') }; });
            }, function () { return 'retry'; });
        }

        /** Send one: { status: 'sent' | 'queued' | 'limited' | 'invalid' | 'error', message? } */
        function submit(p) {
            if (p.website) return Promise.resolve({ status: 'sent' }); // a bot filled the hidden field: pretend
            if (p.text.length < MIN_TEXT) return Promise.resolve({ status: 'invalid', message: 'Write a few words first.' });
            if (!p.app) return Promise.resolve({ status: 'error', message: 'feedback isn\'t set up (data-app is missing)' });
            if (!canSend()) return Promise.resolve({ status: 'limited', message: 'That\'s a lot of feedback for now. Try again in a few minutes.' });
            write(storage, sKey, recent().concat([now()]));
            if (!online()) { enqueue(p); return Promise.resolve({ status: 'queued' }); }
            return post(p).then(function (r) {
                if (r === 'ok') return { status: 'sent' };
                if (r === 'retry') { enqueue(p); return { status: 'queued' }; }
                return { status: 'error', message: r.error };
            });
        }

        var flushing = null;
        /** Try the queue again; resolves to how many went. */
        function flush() {
            if (flushing) return flushing;
            if (!online() || !queue().length) return Promise.resolve(0);
            var sent = 0;
            var items = queue();
            var keep = [];
            var i = 0;
            function next() {
                if (i >= items.length) {
                    // anything queued meanwhile stays too
                    var added = queue().slice(items.length);
                    write(storage, qKey, keep.concat(added).slice(-MAX_QUEUE));
                    flushing = null;
                    return Promise.resolve(sent);
                }
                var it = items[i++];
                if (now() - it.at > MAX_AGE || it.tries >= MAX_TRIES) return next();
                return post(it.p).then(function (r) {
                    if (r === 'ok') sent++;
                    else if (r === 'retry') keep.push({ p: it.p, at: it.at, tries: it.tries + 1 });
                    // a { error } (bad address, too long): retrying won't help, drop it
                    return next();
                });
            }
            flushing = next();
            return flushing;
        }

        return {
            app: app, payload: payload, submit: submit, flush: flush, queue: queue, canSend: canSend,
            setScreen: function (s) { screenOverride = String(s || '').replace(/[?].*$/, '').slice(0, 120); },
        };
    }

    /* ---------------- the tab and the panel ---------------- */

    var CSS = [
        ':host{all:initial}',
        '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
        '.tab{position:fixed;bottom:calc(16px + env(safe-area-inset-bottom,0px));right:16px;z-index:2147483000;border:0;border-radius:999px;padding:9px 14px;font-size:14px;font-weight:600;color:#fff;background:var(--acc,#3b6fd8);box-shadow:0 2px 10px rgba(0,0,0,.25);cursor:pointer;opacity:.92}',
        '.tab:hover,.tab:focus-visible{opacity:1}',
        '.left .tab{right:auto;left:16px}',
        '.panel{position:fixed;bottom:calc(64px + env(safe-area-inset-bottom,0px));right:16px;z-index:2147483001;width:min(340px,calc(100vw - 32px));background:#fff;color:#1b1f24;border-radius:14px;box-shadow:0 8px 32px rgba(0,0,0,.28);padding:14px;display:flex;flex-direction:column;gap:10px;font-size:14px;line-height:1.4}',
        '.left .panel{right:auto;left:16px}',
        '.panel[hidden],.tab[hidden],.form[hidden],.done[hidden]{display:none}',
        '.head{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:15px}',
        '.x{border:0;background:none;font-size:20px;line-height:1;cursor:pointer;color:inherit;padding:2px 6px;border-radius:6px}',
        '.form{display:flex;flex-direction:column;gap:10px}',
        'select,textarea{width:100%;font:inherit;color:inherit;background:#f4f6f8;border:1px solid #cfd6de;border-radius:8px;padding:8px}',
        'textarea{min-height:96px;resize:vertical}',
        'select:focus,textarea:focus,button:focus-visible{outline:2px solid var(--acc,#3b6fd8);outline-offset:1px}',
        '.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}',
        '.fine{font-size:12px;color:#5d6773}',
        '.row{display:flex;gap:8px;align-items:center;justify-content:space-between}',
        '.send{border:0;border-radius:8px;padding:8px 16px;font:inherit;font-weight:600;color:#fff;background:var(--acc,#3b6fd8);cursor:pointer}',
        '.send[disabled]{opacity:.6;cursor:default}',
        '.msg{font-size:13px;color:#b3261e;min-height:1em}',
        '.done{font-size:15px;font-weight:600;padding:14px 0;text-align:center}',
        '@media (prefers-color-scheme:dark){.panel{background:#1f242b;color:#e8ecf1}select,textarea{background:#14181d;border-color:#3a434e}.fine{color:#9aa5b1}.msg{color:#ff8a80}}',
        // slotted: the page gives the tab a place (data-slot) so it never floats over content, and its look
        // comes from the page's --fb-* custom properties (they inherit through the shadow root)
        '.slot{position:relative;display:inline-block;font:var(--fb-font,14px/1.45 system-ui,sans-serif)}',
        '.slot *{font-family:inherit}',
        '.slot .tab{position:static;opacity:1;font:inherit;font-weight:400;padding:4px 8px;border-radius:var(--fb-radius,6px);color:var(--fb-ink,#efefef);background:var(--fb-surface-2,#222);border:1px solid var(--fb-line,#474747);box-shadow:none}',
        '.slot .tab:hover,.slot .tab[aria-expanded="true"]{background:var(--fb-surface-3,#2a2a2a)}',
        '.slot .panel{position:absolute;top:calc(100% + 6px);bottom:auto;right:0;left:auto;z-index:40;width:min(340px,calc(100vw - 24px));background:var(--fb-surface,#191919);color:var(--fb-ink,#efefef);border:1px solid var(--fb-ring,rgba(255,255,255,.1));border-radius:var(--fb-radius-lg,12px);box-shadow:var(--fb-shadow,0 10px 28px rgba(0,0,0,.55));font:inherit}',
        '.slot select,.slot textarea{background:var(--fb-surface-2,#222);border-color:var(--fb-line,#474747);border-radius:var(--fb-radius,6px);color:inherit}',
        '.slot .fine{color:var(--fb-ink-2,#9c9c9c)}',
        '.slot .msg{color:var(--fb-crit,#dc3c3d)}',
        '.slot .send{border-radius:var(--fb-radius,6px);background:var(--fb-accent,var(--acc,#338ced));padding:4px 14px}',
        '.slot .x{border-radius:var(--fb-radius,6px)}',
        '.slot select:focus,.slot textarea:focus,.slot button:focus-visible{outline-color:var(--fb-accent,#338ced)}',
    ].join('\n');

    function el(doc, tag, attrs, text) {
        var e = doc.createElement(tag);
        for (var k in attrs || {}) if (attrs[k] !== undefined) e.setAttribute(k, attrs[k]);
        if (text !== undefined) e.textContent = text;
        return e;
    }

    /**
     * Put the tab on the page. opts: { endpoint, app, version, position, accent, label,
     * doc, win, storage, fetch, now } (doc/win/storage/fetch default to the page's own).
     */
    function mount(opts) {
        var win = opts.win || G;
        var doc = opts.doc || win.document;
        var storage = opts.storage !== undefined ? opts.storage : (function () { try { return win.localStorage; } catch (e) { return null; } })();
        var c = core({
            endpoint: opts.endpoint, app: opts.app, version: opts.version, storage: storage, win: win, now: opts.now,
            fetch: opts.fetch || (win.fetch ? win.fetch.bind(win) : null),
            online: function () { return !win.navigator || win.navigator.onLine !== false; },
        });
        var clock = opts.now || function () { return Date.now(); };

        var host = el(doc, 'div', { 'data-cortex-feedback': c.app });
        // the shadow root keeps its styles and the page's apart; browsers without it (pre-2020) get no tab
        if (!host.attachShadow) return null;
        var root = host.attachShadow({ mode: 'open' });
        var slotEl = null;
        try { slotEl = opts.slot ? (typeof opts.slot === 'string' ? doc.querySelector(opts.slot) : opts.slot) : null; } catch (e) { slotEl = null; }
        var wrap = el(doc, 'div', { class: slotEl ? 'slot' : (opts.position === 'left' ? 'left' : 'right') });
        // CSSOM, not a style attribute: a strict CSP (no 'unsafe-inline') allows it
        if (opts.accent && /^#[0-9a-f]{3,8}$/i.test(opts.accent) && wrap.style && wrap.style.setProperty) wrap.style.setProperty('--acc', opts.accent);
        // a constructed stylesheet passes style-src 'self'; a <style> element is the fallback for old browsers
        var sheet = null;
        try { if (root.adoptedStyleSheets !== undefined && typeof win.CSSStyleSheet === 'function') { sheet = new win.CSSStyleSheet(); sheet.replaceSync(CSS); root.adoptedStyleSheets = [sheet]; } } catch (e) { sheet = null; }
        if (!sheet) root.appendChild(el(doc, 'style', {}, CSS));
        root.appendChild(wrap);

        var tab = el(doc, 'button', { type: 'button', class: 'tab', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, opts.label || 'Feedback');
        var panel = el(doc, 'div', { class: 'panel', role: 'dialog', 'aria-label': 'Send feedback' });
        panel.hidden = true;
        var head = el(doc, 'div', { class: 'head' });
        head.appendChild(el(doc, 'span', {}, 'Send feedback'));
        var x = el(doc, 'button', { type: 'button', class: 'x', 'aria-label': 'Close' }, '×');
        head.appendChild(x);

        var form = el(doc, 'div', { class: 'form' });
        var cat = el(doc, 'select', { 'aria-label': 'What kind of feedback' });
        CATEGORIES.forEach(function (k) { var o = el(doc, 'option', { value: k[0] }, k[1]); cat.appendChild(o); });
        var text = el(doc, 'textarea', { 'aria-label': 'Your feedback', maxlength: String(MAX_TEXT), placeholder: 'What happened, or what would make it better?' });
        // the honeypot: people never see it, bots fill it in
        var hpWrap = el(doc, 'div', { class: 'hp', 'aria-hidden': 'true' });
        var hp = el(doc, 'input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' });
        hpWrap.appendChild(hp);
        var fine = el(doc, 'p', { class: 'fine' }, 'Anonymous. Sends your words, the app version, this screen and the device type. Nothing else.');
        var msg = el(doc, 'div', { class: 'msg', role: 'status', 'aria-live': 'polite' });
        var row = el(doc, 'div', { class: 'row' });
        var send = el(doc, 'button', { type: 'button', class: 'send' }, 'Send');
        row.appendChild(msg);
        row.appendChild(send);
        [cat, text, hpWrap, fine, row].forEach(function (n) { form.appendChild(n); });

        var done = el(doc, 'div', { class: 'done', role: 'status', 'aria-live': 'polite' });
        done.hidden = true;

        panel.appendChild(head);
        panel.appendChild(form);
        panel.appendChild(done);
        wrap.appendChild(tab);
        wrap.appendChild(panel);

        var openedAt = 0, closeTimer = null;
        function open() {
            if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
            panel.hidden = false; form.hidden = false; done.hidden = true; msg.textContent = '';
            tab.setAttribute('aria-expanded', 'true');
            openedAt = clock();
            try { text.focus(); } catch (e) { /* fine */ }
        }
        function close() {
            panel.hidden = true;
            tab.setAttribute('aria-expanded', 'false');
            try { tab.focus(); } catch (e) { /* fine */ }
        }
        function thanks(words) {
            form.hidden = true; done.hidden = false; done.textContent = words;
            text.value = ''; cat.value = '';
            closeTimer = setTimeout(close, 2500);
        }
        function submit() {
            if (send.disabled) return Promise.resolve();
            send.disabled = true; msg.textContent = '';
            var p = c.payload(text.value, cat.value, { elapsed: clock() - openedAt, website: hp.value });
            return c.submit(p).then(function (r) {
                send.disabled = false;
                if (r.status === 'sent') thanks('Sent, thanks!');
                else if (r.status === 'queued') thanks('Saved. It will send when you\'re back online.');
                else msg.textContent = r.message || 'Couldn\'t send.';
                return r;
            });
        }

        tab.addEventListener('click', function () { if (panel.hidden) open(); else close(); });
        x.addEventListener('click', close);
        send.addEventListener('click', submit);
        panel.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { e.preventDefault && e.preventDefault(); close(); }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault && e.preventDefault(); submit(); }
        });

        // outside clicks close the slotted panel (it drops down like a menu)
        if (slotEl) doc.addEventListener('mousedown', function (e) { if (!panel.hidden && e.target !== host && !(host.contains && host.contains(e.target))) close(); });
        (slotEl || doc.body).appendChild(host);

        // the offline queue: when the connection comes back, a while after loading, and every minute while waiting
        function retry() { if (c.queue().length) c.flush(); }
        if (win.addEventListener) win.addEventListener('online', retry);
        var t0 = setTimeout(retry, 3000);
        var tick = setInterval(retry, RETRY_MS);

        return {
            open: open, close: close, submit: submit, core: c, host: host,
            setScreen: c.setScreen, flush: c.flush,
            parts: { tab: tab, panel: panel, form: form, done: done, category: cat, text: text, honeypot: hp, send: send, msg: msg },
            destroy: function () {
                clearTimeout(t0); clearInterval(tick); if (closeTimer) clearTimeout(closeTimer);
                if (win.removeEventListener) win.removeEventListener('online', retry);
                if (host.parentNode) host.parentNode.removeChild(host);
            },
        };
    }

    var instance = null;
    var api = {
        loaded: true, core: core, mount: mount, slug: slug, deviceType: deviceType, screenOf: screenOf, CATEGORIES: CATEGORIES,
        open: function () { if (instance) instance.open(); },
        close: function () { if (instance) instance.close(); },
        setScreen: function (s) { if (instance) instance.setScreen(s); },
        get instance() { return instance; },
    };
    G.CortexFeedback = api;

    /* auto-mount from the <script data-…> attributes */
    var doc = G.document;
    var script = doc && doc.currentScript;
    if (script && script.getAttribute && script.getAttribute('data-endpoint')) {
        var opts = {
            endpoint: script.getAttribute('data-endpoint'),
            app: script.getAttribute('data-app'),
            version: script.getAttribute('data-version') || '',
            position: script.getAttribute('data-position') || 'right',
            accent: script.getAttribute('data-accent') || '',
            label: script.getAttribute('data-label') || '',
            slot: script.getAttribute('data-slot') || '',
        };
        var go = function () { if (!instance) instance = mount(opts); };
        if (doc.body) go(); else doc.addEventListener('DOMContentLoaded', go);
    }
})();
