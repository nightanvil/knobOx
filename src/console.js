/*
 * Lua console: shows what the scripts on the E16 print (the OXI App's "Lua Debug" page).
 * A panel docked at the bottom of the window, opened from the header; it stays open across
 * the library and the editor. While it is open, the E16 is told to send its Lua output
 * (E16Sysex.LUA_ON) and every debug message from the E16's first input port is shown.
 * Listening does not block transfers: the transfer session ignores debug messages.
 * Browser: window.E16Console, set up by app.js with E16Console.init({ connect }).
 */
(function (root) {
  'use strict';

  const MAX_LINES = 5000;
  const KEY_HEIGHT = 'e16ed.consoleHeight';
  const X = () => root.E16Sysex;

  const C = {
    connect: null,     // app.js: async () => { access, input, output }, throws if no E16
    open: false,
    input: null,       // MIDI input the listener is attached to
    output: null,
    buf: null,         // SysEx reassembly
    lines: 0,
    status: '',
  };
  let ui = null;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null) e.append(k);
    return e;
  }

  function build() {
    const out = h('div', { class: 'conout', role: 'log', 'aria-live': 'polite', tabindex: '0' });
    const status = h('span', { class: 'muted constatus' });
    const panel = h('section', { id: 'luaConsole', class: 'console', hidden: true, 'aria-label': 'Lua console' },
      h('div', { class: 'congrip', title: 'Drag to resize', onmousedown: startResize }),
      h('div', { class: 'conbar' },
        h('strong', null, 'Lua console'), status,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn small', type: 'button', title: 'Remove all lines', onclick: clear }, 'Clear'),
        h('button', { class: 'btn small', type: 'button', title: 'Copy all lines to the clipboard', onclick: copy }, 'Copy'),
        h('button', { class: 'btn small', type: 'button', title: 'Save all lines as a text file', onclick: save }, 'Save'),
        h('button', { class: 'btn small icon', type: 'button', title: 'Close the console (the E16 stops sending)', 'aria-label': 'Close the console', onclick: () => toggle(false) }, '×')),
      out);
    document.body.append(panel);
    ui = { panel, out, status };
    let hgt = 0;
    try { hgt = Number(localStorage.getItem(KEY_HEIGHT)); } catch (e) { /* storage unavailable */ }
    if (hgt >= 80) panel.style.height = hgt + 'px';   // CSS max-height keeps it below the top bar
  }

  function startResize(ev) {
    ev.preventDefault();
    const y0 = ev.clientY, h0 = ui.panel.getBoundingClientRect().height;
    const move = e => {
      const v = Math.max(80, Math.min(window.innerHeight - 80, h0 + y0 - e.clientY));
      ui.panel.style.height = v + 'px';
      syncPadding();
    };
    const up = () => {
      document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
      try { localStorage.setItem(KEY_HEIGHT, String(Math.round(ui.panel.getBoundingClientRect().height))); } catch (e) { /* ignore */ }
    };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
  }
  /* Keep the page content scrollable above the panel, and toasts visible above it. */
  function syncPadding() {
    const h = C.open ? ui.panel.getBoundingClientRect().height + 'px' : '';
    document.body.style.paddingBottom = h;
    if (h) document.documentElement.style.setProperty('--console-h', h);
    else document.documentElement.style.removeProperty('--console-h');
  }

  function setStatus(text, warn) {
    C.status = text;
    if (!ui) return;
    ui.status.textContent = text;
    ui.status.classList.toggle('warn', !!warn);
  }

  function pad(n, w) { return String(n).padStart(w, '0'); }
  function clock(d) { return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2) + '.' + pad(d.getMilliseconds(), 3); }
  function uptime(ms) {
    const s = Math.floor(ms / 1000);
    return Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60, 2) + ':' + pad(s % 60, 2) + '.' + pad(ms % 1000, 3);
  }

  function append(msg, kind, title) {
    const out = ui.out;
    const atEnd = out.scrollHeight - out.scrollTop - out.clientHeight < 24;
    const line = h('div', { class: 'conline ' + kind, title },
      h('span', { class: 'contime' }, clock(new Date())), ' ', msg);
    out.append(line);
    if (++C.lines > MAX_LINES) { out.firstChild.remove(); C.lines--; }
    if (atEnd) out.scrollTop = out.scrollHeight;
  }
  function note(text, warn) { if (ui) append(text, warn ? 'note warn' : 'note', null); }

  function onMidi(ev) {
    const d = ev.data || [];
    for (let i = 0; i < d.length; i++) {
      const b = d[i];
      if (b === 0xF0) C.buf = [b];
      else if (C.buf) {
        C.buf.push(b);
        if (b === 0xF7) { handle(Uint8Array.from(C.buf)); C.buf = null; }
        else if (b > 0x7F) C.buf = null;   // broken message
      }
    }
  }
  function handle(m) {
    const p = X().parseLuaDebug(m);
    if (!p) return;
    const kind = p.type === 2 ? 'print' : p.type === 4 ? 'system' : 'other';
    append((kind === 'other' ? '[' + p.kind + '] ' : '') + p.text, kind, 'E16 time since power-on: ' + uptime(p.ms) + ' (' + p.kind + ')');
  }

  // Some Web MIDI bridges have no addEventListener on ports; there onmidimessage is used, as in sysex.js.
  function listen(input) {
    if (typeof input.addEventListener === 'function') input.addEventListener('midimessage', onMidi);
    else input.onmidimessage = onMidi;
  }
  function detach() {
    if (C.input) {
      if (typeof C.input.removeEventListener === 'function') C.input.removeEventListener('midimessage', onMidi);
      else if (C.input.onmidimessage === onMidi) C.input.onmidimessage = null;
      C.input = null;
    }
    C.buf = null;
  }
  function sendSafe(msg) {
    try { if (C.output) C.output.send(Array.from(msg)); } catch (e) { /* port gone */ }
  }

  /* Attach to the E16 (again) and switch its Lua output on. Called on open and when ports change. */
  async function attach() {
    if (!C.open) return;
    let midi;
    try { midi = await C.connect(); }
    catch (e) { detach(); C.output = null; setStatus('E16 not connected', true); return; }
    if (!C.open) return;
    if (midi.input !== C.input) {
      detach();
      C.input = midi.input;
      if (C.input) {
        try { listen(C.input); }
        catch (e) { C.input = null; setStatus('Cannot listen to the E16: ' + e.message, true); return; }
        if (typeof C.input.open === 'function') Promise.resolve().then(() => C.input && C.input.open()).catch(() => {});
      }
    }
    const fresh = midi.output !== C.output || C.status !== 'listening';
    C.output = midi.output;
    if (!C.input) { setStatus('E16 input not found', true); return; }
    // Sent again on every port change: after a replug the E16 starts with its output off. It is not answered.
    sendSafe(X().LUA_ON);
    if (fresh) note('Listening to "' + C.input.name + '". Output appears when a script calls print().');
    setStatus('listening');
  }

  async function toggle(want) {
    if (!ui) build();
    const open = want === undefined ? !C.open : !!want;
    if (open === C.open) return;
    C.open = open;
    ui.panel.hidden = !open;
    const btn = document.getElementById('btnConsole');
    if (btn) btn.classList.toggle('on', open);
    syncPadding();
    if (open) {
      setStatus('connecting …');
      await attach();
      ui.out.focus({ preventScroll: true });
    } else {
      sendSafe(X().LUA_OFF);
      detach();
      C.output = null;
    }
  }

  function text() {
    return Array.from(ui ? ui.out.children : []).map(l => l.textContent).join('\n') + '\n';
  }
  function clear() { ui.out.replaceChildren(); C.lines = 0; }
  async function copy() {
    try { await navigator.clipboard.writeText(text()); note('Copied ' + C.lines + ' lines.'); }
    catch (e) { note('Copying failed: ' + e.message, true); }
  }
  function save() {
    const d = new Date();
    const name = 'e16-lua-' + d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + '-' + pad(d.getHours(), 2) + pad(d.getMinutes(), 2) + '.txt';
    const a = h('a', { href: URL.createObjectURL(new Blob([text()], { type: 'text/plain' })), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function init(opts) {
    C.connect = opts.connect;
    window.addEventListener('pagehide', () => { if (C.open) sendSafe(X().LUA_OFF); });
    // Back from the back/forward cache: the E16 was told to stop at pagehide, so switch it on again.
    window.addEventListener('pageshow', e => { if (e.persisted && C.open) attach(); });
    window.addEventListener('resize', () => { if (C.open) syncPadding(); });
  }

  root.E16Console = { init, toggle, portsChanged: () => { if (C.open) attach(); }, isOpen: () => C.open };
})(window);
