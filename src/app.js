/* knobOx - UI layer. Depends on window.E16 (model.js), E16Sysex (sysex.js) and E16Library (library.js). */
(function () {
  'use strict';
  const M = window.E16;

  // ---------- state ----------
  const S = {
    scene: null,
    original: null,
    fileName: 'scene.oxie16',
    page: 0,
    sel: new Set(),
    anchor: null,
    undo: [],
    redo: [],
    dirty: false,
    clip: null,
    navMode: 'follow',    // page swap: 'follow' = nav pushes move with their page, targets remapped; 'stay' = nav pushes keep their position
    pasteParts: { name: true, abbr: true, color: true, d1: true, d2: true, push: true },
    tab: 'pages',
    side: 'edit',
    ovChannel: null,
    ovOpts: { d1: true, d2: true, push: true, lsb: true },
    bulk: { scope: 'sel', from: 1, to: 12, order: 'row', selPos: false, pos: new Set() },  // pos: encoder positions for selPos
    pscope: { mode: 'page', from: 1, to: 12 },  // Pages tab: current Page or a Page range
    settings: loadSettings(),
    view: 'library',      // 'library' | 'editor'
    fileHandle: null,     // set when the scene was opened from the scene folder
    lib: { dir: null, pending: null, files: [], scripts: null, slots: null, busy: false, status: '' },  // scripts: null = no Scripts folder
    midi: null,           // { access, input, output }
    nav: { list: [], sel: 0, inFolder: false },  // user navigation templates; sel indexes [built-in, ...list]
    plib: { entries: [], sel: 0, at: 1, inFolder: false },  // page library: [{ file, entry }]
    nameSame: (() => { try { return localStorage.getItem('e16ed.nameSame') !== '0'; } catch (e) { return true; } })(),  // Name follows Abbr
  };
  const UNDO_MAX = 200;
  const LS_SESSION = 'e16ed.session';
  const LS_OPEN = 'e16ed.openSection';
  const LS_SETTINGS = 'e16ed.settings';
  const LS_THEME = 'e16ed.theme';
  const LS_NAV = 'e16ed.navTemplates';
  const LS_PAGES = 'e16ed.pageLibrary';
  // knobOx's own files in the scene folder: knobOx/<device>/..., no spaces in folder or file names.
  const E16_DIR = ['knobOx', 'E16'];
  const NAV_FILE = 'navigation.json';
  const NAV_PATH = 'knobOx/E16/' + NAV_FILE;
  const NAV_FILE_OLD = 'knobox-navigation.json';  // location up to v1.2.0, in the folder root
  const PAGES_DIR = ['knobOx', 'E16', 'pages'];
  const PAGES_PATH = 'knobOx/E16/pages';

  function loadSettings() {
    try { return Object.assign({}, JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}')); }
    catch (e) { return {}; }
  }
  function saveSettings() {
    try { localStorage.setItem(LS_SETTINGS, JSON.stringify(S.settings)); } catch (e) { /* storage unavailable */ }
  }
  // Theme: 'auto' follows the OS, 'dark' / 'light' are stored and set as data-theme on <html>
  function applyTheme(t) {
    const root = document.documentElement;
    if (t === 'dark' || t === 'light') root.dataset.theme = t;
    else { t = 'auto'; delete root.dataset.theme; }
    document.querySelectorAll('#themeSwitch button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeSet === t)));
    return t;
  }
  function initTheme() {
    let t = 'auto';
    try { t = localStorage.getItem(LS_THEME) || 'auto'; } catch (e) { /* storage unavailable */ }
    applyTheme(t);
    $('#themeSwitch').addEventListener('click', ev => {
      const b = ev.target.closest('button[data-theme-set]');
      if (!b) return;
      const t2 = applyTheme(b.dataset.themeSet);
      try {
        if (t2 === 'auto') localStorage.removeItem(LS_THEME);
        else localStorage.setItem(LS_THEME, t2);
      } catch (e) { /* storage unavailable */ }
    });
  }
  function saveSession() {
    try {
      localStorage.setItem(LS_SESSION, JSON.stringify({
        name: S.fileName, json: JSON.stringify(S.scene), original: JSON.stringify(S.original), dirty: S.dirty,
      }));
    } catch (e) { /* storage unavailable */ }
  }

  // ---------- dom helpers ----------
  const $ = (q, r) => (r || document).querySelector(q);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) n.style.setProperty(sk.replace(/[A-Z]/g, m => '-' + m.toLowerCase()), sv);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, v);
    }
    for (const c of kids.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }
  function toast(msg, isErr) {
    if (isErr && window.E16Diag) window.E16Diag.log('toast', msg);
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    // Long error texts (e.g. the Linux/Flatpak hint) stay up long enough to read.
    toast._t = setTimeout(() => { t.hidden = true; }, isErr ? Math.max(3200, msg.length * 70) : 3200);
  }
  function optionsFor(table, current) {
    // Entries with "pos" are listed in that order, otherwise by value.
    const entries = Object.entries(table).sort(([, a], [, b]) => (a.pos ?? 0) - (b.pos ?? 0));
    const opts = entries.map(([v, d]) =>
      el('option', { value: v, selected: Number(v) === current }, d.label + (d.sure ? '' : ' (?)')));
    if (current !== undefined && !(current in table)) opts.push(el('option', { value: current, selected: true }, current + ' (unknown)'));
    return opts;
  }
  function selectEl(table, current, onchange, attrs) {
    return el('select', Object.assign({ onchange: e => onchange(Number(e.target.value)) }, attrs || {}), optionsFor(table, current));
  }
  function numEl(value, onchange, attrs) {
    return el('input', Object.assign({
      type: 'number', value: value,
      onchange: e => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v)) onchange(v); },
    }, attrs || {}));
  }
  function textEl(value, onchange, attrs) {
    return el('input', Object.assign({ type: 'text', value: value, onchange: e => onchange(e.target.value) }, attrs || {}));
  }
  /* Color index 0..99: number input plus a swatch button that opens the 10x10 palette. */
  function colorEl(value, onchange) {
    const max = M.PALETTE.length - 1;
    const sw = el('button', { type: 'button', class: 'swatch btnswatch', title: 'Choose from palette', style: { background: M.colorCss(value) } });
    const num = el('input', { type: 'number', min: 0, max, value, class: 'w-num',
      oninput: e => { sw.style.background = M.colorCss(parseInt(e.target.value, 10)); },
      onchange: e => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v)) onchange(Math.max(0, Math.min(max, v))); } });
    const pop = el('div', { class: 'cpop', hidden: true },
      M.PALETTE.map((c, i) => el('button', { type: 'button', class: 'cpcell' + (i === value ? ' cur' : ''), title: String(i), style: { background: c },
        onclick: e => { e.preventDefault(); pop.hidden = true; onchange(i); } })));
    sw.addEventListener('click', e => {
      e.preventDefault();
      const open = pop.hidden;
      document.querySelectorAll('.cpop').forEach(x => { x.hidden = true; });
      pop.hidden = !open;
    });
    return el('span', { class: 'colorpick' }, num, sw, pop);
  }
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('.colorpick')) document.querySelectorAll('.cpop').forEach(x => { x.hidden = true; });
  });
  function row(label, control, hint) {
    // A control that holds its own labels (checkbox groups) must not sit inside another <label>.
    const tag = control && control.querySelector && control.querySelector('label') ? 'div' : 'label';
    return el(tag, { class: 'frow', title: hint || null }, el('span', { class: 'flabel' }, label), control);
  }
  /* Row whose controls sit side by side at their natural width. */
  function rowFit(label, controls, hint) {
    return el('div', { class: 'frow', title: hint || null }, el('span', { class: 'flabel' }, label),
      el('span', { class: 'inl' }, ...controls.filter(Boolean)));
  }
  function checkEl(text, checked, onchange, hint) {
    return el('label', { class: 'chk', title: hint || null },
      el('input', { type: 'checkbox', checked, onchange: e => onchange(e.target.checked) }), text);
  }
  /* Checkboxes stacked under one label. */
  function rowChecks(label, checks) {
    return el('div', { class: 'frow' }, el('span', { class: 'flabel' }, label), el('div', { class: 'chklist' }, ...checks.filter(Boolean)));
  }
  /* Action buttons at the end of a section. */
  function btnRow(...buttons) { return el('div', { class: 'btnrow' }, ...buttons.filter(Boolean)); }
  function actBtn(text, run, attrs) {
    return el('button', Object.assign({ class: 'btn', type: 'button', onclick: e => { e.preventDefault(); run(); } }, attrs || {}), text);
  }
  /* Help text under a single field, indented to the controls. */
  function fieldHint(text, warn) { return el('p', { class: 'muted fhint' + (warn ? ' warn' : '') }, text); }

  // ---------- undo / commit ----------
  function commit(fn, msg) {
    const before = JSON.stringify(S.scene);
    const res = fn();
    const after = JSON.stringify(S.scene);
    if (before !== after) {
      S.undo.push(before);
      if (S.undo.length > UNDO_MAX) S.undo.shift();
      S.redo = [];
      S.dirty = true;
      saveSession();
      if (msg) toast(msg);
    }
    render();
    return res;
  }
  function undo() {
    if (!S.undo.length) return;
    S.redo.push(JSON.stringify(S.scene));
    S.scene = JSON.parse(S.undo.pop());
    S.dirty = true; saveSession(); render();
  }
  function redo() {
    if (!S.redo.length) return;
    S.undo.push(JSON.stringify(S.scene));
    S.scene = JSON.parse(S.redo.pop());
    S.dirty = true; saveSession(); render();
  }

  // ---------- file io ----------
  /*
   * source describes where the scene came from and drives the save buttons:
   *   { kind: 'device', slot, scriptMissing } | { kind: 'folder' } | { kind: 'file' } | { kind: 'session' }
   */
  function loadText(text, name, original, dirty, handle, source) {
    let obj;
    try { obj = JSON.parse(text); } catch (e) { toast('Not a valid JSON file: ' + e.message, true); return false; }
    const err = M.validateScene(obj);
    if (err) { toast('Unknown format: ' + err, true); return false; }
    S.scene = obj;
    S.original = original ? JSON.parse(original) : M.deepClone(obj);
    S.fileName = name || 'scene.oxie16';
    S.fileHandle = handle || null;
    S.source = source || (handle ? { kind: 'folder' } : { kind: 'file' });
    S.page = Math.min(S.page, obj.pages.length - 1);
    S.sel = new Set(); S.undo = []; S.redo = []; S.dirty = !!dirty;
    saveSession();
    S.view = 'editor';
    render();
    return true;
  }
  function openFile(file) {
    const r = new FileReader();
    r.onload = () => { S.page = 0; loadText(r.result, file.name); };
    r.readAsText(file);
  }
  async function confirmDiscard() { return !S.dirty || askConfirm('Discard unsaved changes?', 'Discard'); }

  /*
   * In-page replacements for confirm() and prompt(). Some iOS apps with Web MIDI (e.g. MIDIWeb) do not
   * show the browser's own dialogs and answer them with "cancel" at once. askConfirm resolves true/false,
   * askText the entered text or null.
   */
  function askDialog(message, value, okLabel) {
    return new Promise(resolve => {
      const field = value === undefined ? null : el('input', { type: 'text', class: 'askinput', value, spellcheck: 'false' });
      const ok = el('button', { class: 'btn primary', type: 'submit' }, okLabel || 'OK');
      const dlg = el('dialog', { class: 'askdlg' });
      let result = field ? null : false;
      const done = v => { result = v; dlg.close(); };
      dlg.append(el('form', { method: 'dialog', onsubmit: e => { e.preventDefault(); done(field ? field.value : true); } },
        ...String(message).split('\n\n').map(t => el('p', null, t)),
        field,
        el('div', { class: 'dlgactions askbtns' },
          el('button', { class: 'btn', type: 'button', onclick: () => done(field ? null : false) }, 'Cancel'),
          ok)));
      dlg.addEventListener('close', () => {
        dlg.remove();
        if (window.E16Diag) window.E16Diag.log('ask', String(message).split('\n')[0].slice(0, 90) + ' -> ' + JSON.stringify(result));
        resolve(result);
      });
      document.body.append(dlg);
      dlg.showModal();
      if (field) { field.focus(); field.select(); } else ok.focus();
    });
  }
  function askConfirm(message, okLabel) { return askDialog(message, undefined, okLabel); }
  /* Like askConfirm with several answers: choices [{ label, value, primary }]; resolves the value, or null on Cancel. */
  function askChoice(message, choices) {
    return new Promise(resolve => {
      const dlg = el('dialog', { class: 'askdlg' });
      let result = null;
      const done = v => { result = v; dlg.close(); };
      const btns = choices.map(c => el('button', { class: 'btn' + (c.primary ? ' primary' : ''), type: 'button', onclick: () => done(c.value) }, c.label));
      dlg.append(el('form', { method: 'dialog', onsubmit: e => e.preventDefault() },
        ...String(message).split('\n\n').map(t => el('p', null, t)),
        el('div', { class: 'dlgactions askbtns' },
          el('button', { class: 'btn', type: 'button', onclick: () => done(null) }, 'Cancel'), ...btns)));
      dlg.addEventListener('close', () => {
        dlg.remove();
        if (window.E16Diag) window.E16Diag.log('ask', String(message).split('\n')[0].slice(0, 90) + ' -> ' + JSON.stringify(result));
        resolve(result);
      });
      document.body.append(dlg);
      dlg.showModal();
      (btns.find((b, i) => choices[i].primary) || btns[0]).focus();
    });
  }
  function askText(message, value) { return askDialog(message, value === undefined || value === null ? '' : String(value)); }
  // ---------- send to device (Web MIDI SysEx, see docs/PROTOCOL.md) ----------
  function sendDialog() {
    const X = window.E16Sysex;
    const problems = X.checkScene(S.scene);
    const slotSel = el('select');
    const slotLabel = i => 'Slot ' + (i + 1) + (S.lib.slots && S.lib.slots[i] ? ' – ' + S.lib.slots[i].title : '');
    function fillSlots() {
      const cur = slotSel.value ? Number(slotSel.value) : (S.source && S.source.kind === 'device' ? S.source.slot : (S.settings.lastSlot || 1));
      slotSel.replaceChildren(...[...Array(16).keys()].map(i => el('option', { value: i + 1, selected: i + 1 === cur }, slotLabel(i))));
    }
    fillSlots();
    const nameIn = el('input', { type: 'text', value: S.scene.title, maxlength: 7, class: 'w-name', title: 'Scene name shown on the E16 (up to 7 characters)' });
    /* Read the slot names from the E16 once per connection, so the slot list shows what gets replaced. */
    async function loadSlotNames() {
      if (S.lib.slots || !S.midi || !S.midi.output || S.lib.busy) return;
      S.lib.busy = true;
      status.textContent = 'Reading slot names …';
      try { S.lib.slots = await X.listScenes(S.midi); fillSlots(); status.textContent = 'Connected to "' + S.midi.output.name + '".'; }
      catch (e) { status.textContent = 'Could not read the slot names: ' + transferError(e); }
      finally { S.lib.busy = false; }
    }
    // The E16 answers SysEx only on its first port, which findPorts picks; there is nothing to choose.
    const portInfo = el('span', { class: 'hint' }, 'not connected yet');
    const status = el('p', { class: 'muted' }, problems.length ? problems.join(' ') : 'Ready. The OXI App must be closed.');
    const bar = el('progress', { max: 14, value: 0, class: 'sendbar' });
    const btnConnect = el('button', { class: 'btn', type: 'button' }, 'Connect');
    const btnGo = el('button', { class: 'btn primary', type: 'button', disabled: true }, 'Send');
    const btnSyx = el('button', { class: 'btn', type: 'button', disabled: problems.length > 0 }, 'Save as .syx');

    /* Show the E16 port found automatically. */
    function showPort() {
      const best = S.midi.output;
      portInfo.textContent = best ? best.name : 'no E16 found';
      btnGo.disabled = !best || problems.length > 0;
      status.textContent = best ? 'Connected to "' + best.name + '".' : notFoundMsg();
      // Once connected, the button only looks for the E16 again.
      btnConnect.textContent = 'Refresh ports';
      btnConnect.title = 'Look for the E16 again, e.g. after plugging it in.';
      if (best) loadSlotNames();
    }
    btnConnect.addEventListener('click', async () => {
      const wasConnected = !!S.midi;
      if (window.E16Diag) window.E16Diag.log('app', (wasConnected ? 'Refresh ports' : 'Connect') + ' button');
      try { await connectMidi(); } catch (e) { status.textContent = e.message; }
      if (!S.midi) return;
      showPort();
      if (wasConnected && S.midi.output) status.textContent += ' Ports refreshed.';
    });
    if (S.midi) showPort();
    btnGo.addEventListener('click', async () => {
      if (window.E16Diag) window.E16Diag.log('app', 'Send button (slot ' + slotSel.value + ')');
      if (S.lib.busy) { status.textContent = 'The E16 is busy, please wait.'; return; }
      const slot = Number(slotSel.value);
      const cur = S.lib.slots && S.lib.slots[slot - 1];
      const title = nameIn.value.trim().slice(0, 7);
      if (!title) { status.textContent = 'Enter a scene name.'; return; }
      if (!(await askConfirm('Overwrite slot ' + slot + (cur ? ' ("' + cur.title + '")' : '') + ' on the E16 with "' + title + '"?', 'Send'))) return;
      if (title !== S.scene.title) commit(() => { S.scene.title = title; }, 'Scene renamed to "' + title + '"');
      S.settings.lastSlot = slot; saveSettings();
      updatePorts();
      const { input, output } = S.midi;
      portInfo.textContent = output ? output.name : 'no E16 found';
      if (!output || !input) { status.textContent = notFoundMsg(); return; }
      if (window.E16Diag) window.E16Diag.log('app', 'Send to slot ' + slot + ' via "' + (output && output.name) + '" / "' + (input && input.name) + '"');
      bar.max = X.encodeScene(S.scene, slot).length; bar.value = 0;
      btnGo.disabled = btnConnect.disabled = true;
      status.textContent = 'Sending …';
      try {
        const res = await X.uploadScene(S.scene, slot, { input, output }, (n, total) => {
          bar.value = n;
          status.textContent = n === total - 1 ? 'Scene sent, waiting for the script block …' : 'Sending … ' + n + '/' + total;
        });
        bar.value = bar.max;
        status.textContent = 'Done: "' + S.scene.title + '" is now in slot ' + slot + '.' + (res.scriptBlockFailed ? ' ' + scriptBlockNote() : '');
        toast('Sent to E16 (slot ' + slot + ')' + (res.scriptBlockFailed ? ', checked by reading it back' : ''));
        if (S.lib.slots) { S.lib.slots[slot - 1] = { slot, title: S.scene.title, color: S.scene.color, icon: S.scene.icon, scriptName: (S.scene.code || {}).scriptName || '' }; fillSlots(); }
        if (S.source && S.source.kind === 'device' && S.source.slot === slot) markSaved();
      } catch (e) {
        if (window.E16Diag) window.E16Diag.log('error', e);
        status.textContent = 'Error: ' + transferError(e);
      } finally {
        btnGo.disabled = btnConnect.disabled = false;
      }
    });
    btnSyx.addEventListener('click', () => {
      const slot = Number(slotSel.value);
      const blob = new Blob([X.toSyx(X.encodeScene(S.scene, slot))], { type: 'application/octet-stream' });
      const a = el('a', { href: URL.createObjectURL(blob), download: S.fileName.replace(/\.[^.]+$/, '') + '_slot' + slot + '.syx' });
      document.body.append(a); a.click(); a.remove();
    });
    showDialog([
      el('h2', null, 'Send to E16'),
      el('p', null, 'Transfers the scene over USB-MIDI, like the OXI App. The selected slot is overwritten.'),
      row('Slot', slotSel),
      row('Scene name', nameIn, 'Renames the scene before sending'),
      row('MIDI port', portInfo),
      el('div', { class: 'inl' }, btnConnect, btnGo, btnSyx),
      bar, status,
      el('p', { class: 'muted' }, 'Linux without a browser: save as .syx and send it e.g. with amidi -p hw:X -s file.syx -i 100.'),
    ]);
  }

  function markSaved() { S.dirty = false; S.original = M.deepClone(S.scene); saveSession(); render(); }

  /*
   * Save to computer: write back to the folder file it came from; otherwise save it into the
   * scene folder as <title>.oxie16 (asking before overwriting); without a folder, download it.
   */
  async function saveLocal() {
    if (!S.scene) return;
    const text = JSON.stringify(S.scene);
    if (S.fileHandle) {
      // The scene was renamed since it was opened or last saved: offer to rename its file in the scene
      // folder too (asked once per name). Files whose name never matched the title (clones, "Save as",
      // OXI App files) are left alone as long as the title stays the same.
      const title = String(S.scene.title || '').trim();
      const renamed = !!title && S.original && S.original.title !== S.scene.title;
      const wanted = L().fileNameFor(S.scene.title);
      const kept = S.keepName && S.keepName.file === S.fileName && S.keepName.title === S.scene.title;
      let decided = false;
      if (renamed && wanted.toLowerCase() !== S.fileName.toLowerCase() && !kept && await inSceneFolder()) {
        // Renaming onto another existing file would replace it: then "Keep" is the default.
        const taken = await L().exists(S.lib.dir, wanted);
        const choice = await askChoice('The scene is now called "' + S.scene.title + '", its file is still ' + S.fileName + '.\n\n'
          + 'Rename the file to ' + wanted + '?'
          + (taken ? '\n\n' + wanted + ' already exists in the folder and would be replaced.' : ''), [
          { label: 'Keep ' + S.fileName, value: 'keep', primary: taken },
          { label: 'Rename to ' + wanted, value: 'rename', primary: !taken }]);
        if (!choice) return;
        if (choice === 'rename') return renameAndSave(wanted);
        S.keepName = { file: S.fileName, title: S.scene.title };
        decided = true;
      }
      if (!decided && !(await askConfirm('Overwrite ' + S.fileName + ' with the scene in the editor?\n\nUse "Save as …" to save it under a different name.', 'Overwrite'))) return;
      try {
        await L().write(S.fileHandle, text);
        markSaved(); toast('Saved ' + S.fileName); refreshFolder();
        return;
      } catch (e) { toast('Could not write ' + S.fileName + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
    }
    if (S.lib.dir) {
      const name = S.source && S.source.kind === 'device' ? L().fileNameFor(S.scene.title) : S.fileName;
      const res = await saveToFolder(S.scene, name, scriptLocked(), 'the scene in the editor');
      if (!res) return;
      S.fileHandle = res.handle; S.fileName = name;
      S.source = Object.assign({}, S.source, { kind: S.source && S.source.kind === 'device' ? 'device' : 'folder', savedTo: name });
      markSaved(); toast('Saved ' + name + res.note, !!res.warn); refreshFolder();
      return;
    }
    downloadText(S.fileName, text);
    markSaved(); toast('Downloaded ' + S.fileName);
  }

  /* Whether the open scene's file is one of the scene folder's files (only those can be renamed). */
  async function inSceneFolder() {
    if (!S.lib.dir || !S.fileHandle) return false;
    const f = S.lib.files.find(x => x.name === S.fileName);
    if (!f) return false;
    try { return typeof f.handle.isSameEntry === 'function' ? await f.handle.isSameEntry(S.fileHandle) : true; }
    catch (e) { return false; }
  }
  /* Save the open scene as `name` in the scene folder and delete its old file. */
  async function renameAndSave(name) {
    const oldName = S.fileName, oldHandle = S.fileHandle;
    let res;
    try { res = await saveToFolder(S.scene, name, scriptLocked(), 'the scene in the editor'); }
    catch (e) { toast('Could not write ' + name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
    if (!res) return;
    S.fileHandle = res.handle; S.fileName = name;
    S.source = Object.assign({}, S.source, { savedTo: name });
    markSaved();
    let note = '';
    // Some file systems treat names as equal that differ here (case, Unicode normalization):
    // then the new name is the old file, which must not be deleted.
    let same = false;
    try { same = typeof res.handle.isSameEntry === 'function' && await res.handle.isSameEntry(oldHandle); } catch (e) { same = false; }
    if (!same) {
      try { await L().remove(S.lib.dir, oldName); }
      catch (e) { note = '. The old file ' + oldName + ' could not be deleted: ' + e.message; }
    }
    toast('Renamed ' + oldName + ' to ' + name + res.note + note, !!(res.warn || note));
    refreshFolder();
  }

  /*
   * Save as: ask for a file name. With a scene folder the file goes there (asking before overwriting an
   * existing file); otherwise the browser's save dialog is used where available, else a download.
   */
  async function saveAs() {
    if (!S.scene) return;
    let name = await askText('Save as (file name):', S.fileName || L().fileNameFor(S.scene.title));
    if (name === null) return;
    name = name.trim().replace(/[\\/:*?"<>|]/g, '_');
    if (!name) return toast('No file name given', true);
    if (!/\.oxie16$/i.test(name)) name += '.oxie16';
    const text = JSON.stringify(S.scene);
    const scriptMissing = scriptLocked();
    if (S.lib.dir) {
      let res;
      try { res = await saveToFolder(S.scene, name, scriptMissing, 'the scene in the editor'); }
      catch (e) { toast('Could not write ' + name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
      if (!res) return;
      S.fileHandle = res.handle; S.fileName = name;
      S.source = Object.assign({}, S.source, { kind: 'folder', savedTo: name });
      markSaved(); toast('Saved as ' + name + res.note, !!res.warn); refreshFolder();
      return;
    }
    if (window.showSaveFilePicker) {
      try {
        // The browser's own dialog asks before replacing an existing file.
        const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'OXI E16 scene', accept: { 'application/json': ['.oxie16'] } }] });
        await L().write(handle, text);
        S.fileHandle = handle; S.fileName = handle.name;
        S.source = Object.assign({}, S.source, { kind: 'folder', savedTo: handle.name });
        markSaved(); toast('Saved as ' + handle.name);
      } catch (e) { if (e.name !== 'AbortError') toast('Could not save: ' + e.message, true); }
      return;
    }
    downloadText(name, text);
    S.fileName = name;
    markSaved(); toast('Downloaded ' + name);
  }

  /* Save to E16: choose the slot in the send dialog; a scene read from the E16 starts on its own slot. */
  function saveDevice() {
    if (!S.scene) return;
    sendDialog();
  }

  /* Close the scene and go back to the library. */
  async function closeScene() {
    if (!S.scene || !(await confirmDiscard())) return;
    S.scene = null; S.original = null; S.fileHandle = null; S.source = null;
    S.dirty = false; S.undo = []; S.redo = []; S.sel = new Set();
    S.view = 'library';
    render();
  }

  // ---------- MIDI connection (shared by library and send dialog) ----------
  /* Shown when Web MIDI works but no E16 port shows up. On Linux the usual cause is a Flatpak browser:
     Chromium needs /run/udev to list hardware MIDI ports, and the Flatpak sandbox hides it. */
  const onLinux = () => /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
  /* Folder access in a Flatpak browser: the sandbox only sees a few folders (e.g. Downloads), so other
     scene folders are missing in the picker, look empty or can't be written. */
  const FOLDER_FLATPAK = 'Linux with a Flatpak browser? If your folder is missing in the picker, looks empty or cannot be saved to, '
    + 'give the browser access to it, then fully restart the browser: flatpak override --user --filesystem=~/path/to/scenes com.brave.Browser';
  const flatpakNote = () => onLinux() ? [el('p', { class: 'muted pad' }, FOLDER_FLATPAK)] : [];
  function notFoundMsg() {
    let m = 'No E16 found. Check USB and close the OXI App.';
    if (onLinux()) {
      m += ' Linux with a Flatpak browser (e.g. Brave or Chromium from Flathub)? Allow it to see MIDI devices, then fully restart the browser: '
        + 'flatpak override --user --filesystem=/run/udev:ro com.brave.Browser (or org.chromium.Chromium).';
    }
    return m;
  }
  async function connectMidi() {
    const X = window.E16Sysex;
    if (!S.midi) {
      const access = await X.midiAccess();
      S.midi = { access };
      access.onstatechange = ev => {
        if (window.E16Diag) window.E16Diag.log('midi', 'statechange' + (ev && ev.port ? ': "' + ev.port.name + '" ' + ev.port.type + ' ' + ev.port.state + '/' + ev.port.connection : ''));
        updatePorts(); renderLibrary();
        if (window.E16Console) window.E16Console.portsChanged();
      };
    }
    updatePorts();
    if (!S.midi.output) throw new Error(notFoundMsg());
    return S.midi;
  }
  function updatePorts() {
    if (!S.midi) return;
    const p = window.E16Sysex.findPorts(S.midi.access);
    S.midi.input = p.input; S.midi.output = p.output;
    if (!p.output) S.lib.slots = null;
  }
  /* Serialize device operations; show status in the library. */
  async function deviceOp(label, fn) {
    if (S.lib.busy) { toast('The E16 is busy, please wait.', true); return; }
    S.lib.busy = true; S.lib.status = label + ' …'; renderLibrary();
    if (window.E16Diag) window.E16Diag.log('app', label);
    try {
      const midi = await connectMidi();
      return await fn(midi, (n, total) => { S.lib.status = label + ' … ' + n + '/' + total; renderLibrary(); });
    } catch (e) {
      if (window.E16Diag) window.E16Diag.log('error', e);
      toast(transferError(e), true);
    } finally {
      S.lib.busy = false; S.lib.status = ''; renderLibrary();
    }
  }
  /*
   * Error text for device transfers. On Linux, the ALSA sequencer's MIDI output buffer is 4 KB by default
   * (snd_seq_midi output_buffer_size); the kernel silently drops what does not fit of a larger SysEx
   * message, so the 9 KB script block arrives incomplete and the E16 never answers it.
   */
  const ALSA_BUFFER_HINT = 'Linux: the kernel\'s MIDI output buffer (4 KB by default) is too small for the 9 KB script block, so the block arrived incomplete. '
    + 'Increase it, then reload this page: sudo sh -c "echo 32768 > /sys/module/snd_seq_midi/parameters/output_buffer_size". '
    + 'To keep it after a reboot: echo "options snd-seq-midi output_buffer_size=32768" | sudo tee /etc/modprobe.d/snd-seq-midi.conf. '
    + 'Step by step: help (?), "Sending to the E16 fails on Linux".';
  /* The scene arrived and was verified, only the (empty) script block got no reply. */
  function scriptBlockNote() {
    return 'Checked by reading it back: settings and all pages arrived. Only the empty script block was not confirmed'
      + (onLinux() ? ' (Linux: the MIDI output buffer is too small, see Help → Troubleshooting)' : '')
      + '. If this slot had a script before, it may still be there.';
  }
  function transferError(e) {
    return e.message + (e.timeout && e.size > 4096 && onLinux() ? ' ' + ALSA_BUFFER_HINT : '');
  }

  // ---------- library: scene folder + device slots ----------
  // Stroke icons (24x24 viewBox) for the library row buttons
  const ICONS = {
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
    save: '<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>',
    send: '<path d="M12 15V4"/><path d="M7 9l5-5 5 5"/><path d="M5 20h14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    load: '<path d="M3 12h11"/><path d="M10 8l4 4-4 4"/><path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/>',
    trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  };
  function iconBtn(name, title, attrs) {
    const b = el('button', Object.assign({ type: 'button', title, 'aria-label': title }, attrs,
      { class: 'btn small icon' + (attrs && attrs.class ? ' ' + attrs.class : '') }));
    b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" '
      + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
    return b;
  }
  const L = () => window.E16Library;
  const X = () => window.E16Sysex;

  async function initFolder() {
    if (!L().supported()) return;
    const d = await L().storedFolder(false);
    if (d && d.pending) S.lib.pending = d; else if (d) S.lib.dir = d;
    await refreshFolder();
  }

  // ---------- navigation templates ----------
  /*
   * User templates live in the browser (localStorage) and, once a scene folder is open, in NAV_PATH
   * in that folder. The file wins when both exist; without a file the browser's templates are written to it.
   * A file at the old location (NAV_FILE_OLD in the folder root) is read when the new one is missing.
   */
  function loadNavLocal() {
    try { S.nav.list = M.cleanNavTemplates(JSON.parse(localStorage.getItem(LS_NAV) || '[]')); } catch (e) { S.nav.list = []; }
  }
  async function loadNavFolder() {
    if (!S.lib.dir) { S.nav.inFolder = false; return; }
    try {
      let text = await L().readFileAt(S.lib.dir, E16_DIR, NAV_FILE);
      if (text === null) {
        text = await L().readFileAt(S.lib.dir, [], NAV_FILE_OLD);
        if (text !== null) await L().writeFileAt(S.lib.dir, E16_DIR, NAV_FILE, text);
      }
      if (text !== null) {
        S.nav.list = M.cleanNavTemplates(JSON.parse(text));
        try { localStorage.setItem(LS_NAV, JSON.stringify(S.nav.list)); } catch (e) { /* storage unavailable */ }
      } else if (S.nav.list.length) {
        await L().writeFileAt(S.lib.dir, E16_DIR, NAV_FILE, JSON.stringify(S.nav.list, null, 2));
      }
      S.nav.inFolder = true;
    } catch (e) {
      S.nav.inFolder = false;
      toast('Could not read ' + NAV_PATH + ': ' + e.message, true);
    }
  }
  async function saveNav() {
    try { localStorage.setItem(LS_NAV, JSON.stringify(S.nav.list)); } catch (e) { /* storage unavailable */ }
    if (!S.lib.dir) return;
    try { await L().writeFileAt(S.lib.dir, E16_DIR, NAV_FILE, JSON.stringify(S.nav.list, null, 2)); S.nav.inFolder = true; }
    catch (e) { toast('Could not write ' + NAV_PATH + ': ' + e.message, true); }
  }

  // ---------- page library ----------
  /*
   * Entries of one or more pages (M.pagesToEntry). With a scene folder open they are files in PAGES_PATH,
   * one per entry; entries kept in the browser before are moved there. Without a folder they live in localStorage.
   */
  function pageFileName(name) {
    const base = String(name || 'pages').trim().replace(/\s+/g, '_').replace(/[\\/:*?"<>|]+/g, '_') || 'pages';
    return base + '.json';
  }
  function parseEntry(text) {
    try { const x = JSON.parse(text); return M.checkPageEntry(x) ? null : x; } catch (e) { return null; }
  }
  function loadPagesLocal() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(LS_PAGES) || '[]'); } catch (e) { list = []; }
    S.plib.entries = (Array.isArray(list) ? list : []).filter(x => !M.checkPageEntry(x)).map(x => ({ file: pageFileName(x.name), entry: x }));
    S.plib.inFolder = false;
  }
  function savePagesLocal() {
    try { localStorage.setItem(LS_PAGES, JSON.stringify(S.plib.entries.map(x => x.entry))); return true; }
    catch (e) { toast('Could not store the page library in the browser: ' + e.message, true); return false; }
  }
  async function loadPagesFolder() {
    if (!S.lib.dir) return loadPagesLocal();
    try {
      // Browser entries from before the folder was opened go into the folder once.
      let local = [];
      try { local = JSON.parse(localStorage.getItem(LS_PAGES) || '[]'); } catch (e) { local = []; }
      for (const x of (Array.isArray(local) ? local : []).filter(x => !M.checkPageEntry(x))) {
        if (await L().readFileAt(S.lib.dir, PAGES_DIR, pageFileName(x.name)) === null) {
          await L().writeFileAt(S.lib.dir, PAGES_DIR, pageFileName(x.name), JSON.stringify(x, null, 2));
        }
      }
      try { localStorage.removeItem(LS_PAGES); } catch (e) { /* storage unavailable */ }
      const files = await L().listJsonAt(S.lib.dir, PAGES_DIR);
      S.plib.entries = files.map(f => ({ file: f.name, entry: parseEntry(f.text) })).filter(x => x.entry);
      S.plib.inFolder = true;
    } catch (e) {
      toast('Could not read ' + PAGES_PATH + ': ' + e.message, true);
      loadPagesLocal();
    }
  }

  async function refreshFolder() {
    if (!S.lib.dir) { renderLibrary(); return; }
    await loadNavFolder();
    await loadPagesFolder();
    try { S.lib.files = await L().list(S.lib.dir); }
    catch (e) { S.lib.files = []; toast('Could not read the folder: ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); }
    try {
      const list = await L().listScripts(S.lib.dir);
      // The upload size is computed once here, not on every render.
      S.lib.scripts = list && list.map(f => Object.assign(f, { size: LUA().utf8Length(LUA().strip(f.text)) }));
    } catch (e) { S.lib.scripts = null; }
    renderLibrary();
  }
  async function pickFolder() {
    try {
      if (S.lib.pending) {
        const d = await L().storedFolder(true);
        if (d && !d.pending) { S.lib.dir = d; S.lib.pending = null; return refreshFolder(); }
      }
      S.lib.dir = await L().pickFolder(); S.lib.pending = null;
      await refreshFolder();
    } catch (e) { if (e.name !== 'AbortError') toast(e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); }
  }
  async function openFromFolder(f) {
    if (!(await confirmDiscard())) return;
    S.page = 0;
    loadText(await L().read(f.handle), f.name, null, false, f.handle);
  }
  /* New scene: the factory-empty scene of an unused E16 slot, under a name the user enters. */
  async function newScene() {
    if (!(await confirmDiscard())) return;
    const name = await askText('Name of the new scene (up to 7 characters):', 'New');
    if (name === null) return;
    const scene = X().emptyScene(1);
    scene.title = name.trim().slice(0, 7) || 'New';
    S.page = 0; S.tab = 'pages';
    loadText(JSON.stringify(scene), L().fileNameFor(scene.title), null, true, null, { kind: 'new' });
  }
  function downloadText(name, text) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function listSlots() {
    return deviceOp('Reading slots', async midi => { S.lib.slots = await X().listScenes(midi); });
  }
  async function readSlot(slot, report) {
    return X().readScene(S.midi, slot, report);
  }
  async function openSlot(slot) {
    if (!(await confirmDiscard())) return;
    return deviceOp('Reading slot ' + slot, async (midi, report) => {
      const scene = await readSlot(slot, report);
      const found = scene.scriptMissing ? await scriptFromFolder(scene) : null;
      const missing = !!scene.scriptMissing && !found;
      S.page = 0;
      loadText(JSON.stringify(scene), L().fileNameFor(scene.title), null, false, null,
        { kind: 'device', slot, scriptMissing: !!scene.scriptMissing });
      toast(missing ? scriptMissingText(scene)
        : 'Loaded "' + scene.title + '" from E16 slot ' + slot + (found ? ', script from Scripts/' + found : ''), missing);
    });
  }
  /*
   * The E16 cannot send a script back. If the scene folder has a "Scripts" folder (the OXI App's layout),
   * the script file with the scene's script name is loaded into the scene instead.
   * Returns the file name, or null. The file may differ from what is on the device.
   */
  async function scriptFromFolder(scene) {
    if (!S.lib.dir || !scene.code || !scene.code.scriptName) return null;
    let f = null;
    try { f = await L().findScript(S.lib.dir, scene.code.scriptName); } catch (e) { return null; }
    if (!f) return null;
    const code = LUA().strip(f.text);
    if (!code || LUA().utf8Length(code) > LUA().LIMIT) return null;
    scene.code.code = code;
    scene.code.fullScript = f.text;
    if (window.E16Diag) window.E16Diag.log('app', 'Script "' + scene.code.scriptName + '" loaded from Scripts/' + f.name);
    return f.name;
  }
  /* Whether the scene folder's file `name` holds a script named `scriptName`. */
  async function fileHasScript(name, scriptName) {
    const f = S.lib.files.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!f) return false;
    try { const c = JSON.parse(await L().read(f.handle)).code; return !!(c && c.code && c.scriptName === scriptName); }
    catch (e) { return false; }
  }
  function scriptMissingText(scene) {
    return '"' + scene.title + '" uses the script "' + scene.code.scriptName + '", which cannot be read from the E16 yet. ' +
      'Pages and settings were loaded. To send this scene back, load the script from a file (Scene tab, Script) or remove it there.';
  }

  /*
   * Write a scene into the scene folder as `name`, asking before overwriting. When the scene's script
   * could not be read from the device, the script of an existing file with the same script name is kept.
   * Returns { handle, note, warn } or null if cancelled.
   */
  async function saveToFolder(scene, name, scriptMissing, label) {
    const existing = S.lib.files.find(f => f.name.toLowerCase() === name.toLowerCase());
    let note = '', warn = false;
    if (existing) {
      let old = null;
      try { old = JSON.parse(await L().read(existing.handle)); } catch (e) { /* unreadable: plain overwrite */ }
      const keepScript = scriptMissing && old && old.code && old.code.code && old.code.scriptName === scene.code.scriptName;
      const w = scriptMissing && !keepScript ? '\n\nWarning: the script cannot be read from the E16, the saved file will not contain it.' : '';
      if (!(await askConfirm(name + ' already exists. Overwrite it with ' + label + '?' + (keepScript ? '\n\nThe script "' + scene.code.scriptName + '" from the existing file is kept.' : '') + w, 'Overwrite'))) return null;
      if (keepScript) { scene.code.code = old.code.code; scene.code.fullScript = old.code.fullScript || ''; note = ' (script kept from the existing file)'; }
      else if (scriptMissing) { note = ' – without its script'; warn = true; }
    } else if (scriptMissing) {
      note = ' – without its script, which cannot be read from the E16 yet'; warn = true;
    }
    const handle = await L().save(S.lib.dir, name, JSON.stringify(scene));
    return { handle, note, warn };
  }

  /* Save a slot into the scene folder, or as a browser download when no folder is available. */
  function saveSlotToFolder(slot) {
    return deviceOp('Downloading slot ' + slot, (midi, report) => saveSlot(slot, report));
  }
  /* Read a slot and save it. Returns false if the user cancelled. Call inside deviceOp. */
  async function saveSlot(slot, report) {
    const scene = await readSlot(slot, report);
    const name = L().fileNameFor(scene.title);
    if (!S.lib.dir) {
      downloadText(name, JSON.stringify(scene));
      toast(scene.scriptMissing ? scriptMissingText(scene) : 'Downloaded slot ' + slot + ' as ' + name, scene.scriptMissing);
      return true;
    }
    // An existing file with the same script keeps its copy (saveToFolder); Scripts/ is used otherwise.
    const found = scene.scriptMissing && !(await fileHasScript(name, scene.code.scriptName)) ? await scriptFromFolder(scene) : null;
    const res = await saveToFolder(scene, name, !!scene.scriptMissing && !found, 'slot ' + slot);
    if (!res) return false;
    toast('Saved slot ' + slot + ' as ' + name + res.note + (found ? ' (script from Scripts/' + found + ')' : ''), res.warn);
    await refreshFolder();
    return true;
  }

  /*
   * "Delete" a slot: the E16 has no known delete command, so the slot is overwritten with the
   * factory-empty scene ("S. <slot>"), byte-identical to what an unused slot holds.
   */
  function deleteSlotDialog(slot) {
    const cur = S.lib.slots && S.lib.slots[slot - 1];
    const title = cur ? cur.title : 'S. ' + slot;
    const close = () => $('#dlg').close();
    const where = S.lib.dir ? 'to the scene folder' : 'as a download';
    showDialog([
      el('h2', null, 'Delete slot ' + slot + '?'),
      el('p', null, '"' + title + '" will be removed from the E16. The slot becomes empty ("S. ' + slot + '"). This cannot be undone on the device.'),
      cur && cur.scriptName ? el('p', { class: 'muted' }, 'Note: the script "' + cur.scriptName + '" cannot be read from the E16 yet, so a saved copy will not contain it.') : null,
      el('div', { class: 'dlgactions' },
        el('button', { class: 'btn primary', type: 'button', onclick: () => { close(); deleteSlot(slot, true); } }, 'Save ' + where + ', then delete'),
        el('button', { class: 'btn danger', type: 'button', onclick: () => { close(); deleteSlot(slot, false); } }, 'Delete without saving'),
        el('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
    ].filter(Boolean), true);
  }
  function deleteSlot(slot, saveFirst) {
    return deviceOp('Deleting slot ' + slot, async (midi, report) => {
      const cur = S.lib.slots && S.lib.slots[slot - 1];
      if (saveFirst && !(await saveSlot(slot, report))) { toast('Not deleted: slot ' + slot + ' was not saved.', true); return; }
      const empty = X().emptyScene(slot);
      await X().uploadScene(empty, slot, midi, report);
      if (S.lib.slots) S.lib.slots[slot - 1] = { slot, title: empty.title, color: empty.color, icon: empty.icon, scriptName: '' };
      // This toast replaces the one from saveSlot, so repeat its script warning.
      const noScript = saveFirst && cur && cur.scriptName;
      toast('Slot ' + slot + ' deleted' + (noScript ? '. The saved copy does not contain the script "' + cur.scriptName + '".' : ''), !!noScript);
    });
  }
  /* Delete a file from the scene folder. The File System Access API has no trash, so ask first. */
  function deleteFileDialog(f) {
    const close = () => $('#dlg').close();
    const isOpen = S.fileHandle && S.fileName === f.name;
    showDialog([
      el('h2', null, 'Delete "' + f.name + '"?'),
      el('p', null, 'The file is removed from the folder "' + S.lib.dir.name + '". It does not go to the trash and cannot be undone.'),
      isOpen ? el('p', { class: 'muted' }, 'The scene stays open in the editor and can be saved again.') : null,
      el('div', { class: 'dlgactions' },
        el('button', { class: 'btn danger', type: 'button', onclick: () => { close(); deleteFile(f); } }, 'Delete file'),
        el('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
    ].filter(Boolean), true);
  }
  /* Clone a file of the scene folder under a new name (default: <name>_clone). The content stays unchanged. */
  function cloneFileDialog(f) {
    const close = () => $('#dlg').close();
    const base = f.name.replace(/\.oxie16$/i, '');
    const input = el('input', { type: 'text', value: base + '_clone' });
    const run = async () => {
      let name = input.value.trim().replace(/\.oxie16$/i, '');
      if (!name) return;
      name += '.oxie16';
      if (await L().exists(S.lib.dir, name)) { toast(name + ' already exists. Choose another name.', true); input.focus(); return; }
      close();
      try { await L().save(S.lib.dir, name, await L().read(f.handle)); }
      catch (e) { toast('Could not clone ' + f.name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
      toast(f.name + ' cloned as ' + name);
      await refreshFolder();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    showDialog([
      el('h2', null, 'Clone "' + f.name + '"'),
      el('p', null, 'New file name in the folder "' + S.lib.dir.name + '". The scene inside, including its title, stays unchanged.'),
      row('File name', input),
      el('div', { class: 'dlgactions' },
        el('button', { class: 'btn primary', type: 'button', onclick: run }, 'Clone'),
        el('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
    ], true);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  async function deleteFile(f) {
    try { await L().remove(S.lib.dir, f.name); }
    catch (e) { toast('Could not delete ' + f.name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
    if (S.fileHandle && S.fileName === f.name) {
      // The open scene no longer has a file behind it; keep it as unsaved so it isn't lost by accident.
      S.fileHandle = null;
      S.source = { kind: 'file' };
      S.dirty = true; saveSession();
    }
    toast('Deleted ' + f.name);
    await refreshFolder();
    render();
  }

  async function sendToSlot(scene, slot, label) {
    if (window.E16Diag) window.E16Diag.log('app', 'Send "' + label + '" to slot ' + slot);
    const problems = X().checkScene(scene);
    if (problems.length) { toast(problems.join(' '), true); return; }
    const cur = S.lib.slots && S.lib.slots[slot - 1];
    if (!(await askConfirm('Send "' + label + '" to slot ' + slot + (cur ? ' (replaces "' + cur.title + '")' : '') + '?', 'Send'))) return;
    return deviceOp('Sending to slot ' + slot, async (midi, report) => {
      const res = await X().uploadScene(scene, slot, midi, report);
      if (S.lib.slots) S.lib.slots[slot - 1] = { slot, title: scene.title, color: scene.color, icon: scene.icon, scriptName: (scene.code || {}).scriptName || '' };
      toast('Saved "' + scene.title + '" to E16 slot ' + slot + (res.scriptBlockFailed ? '. ' + scriptBlockNote() : ''), !!res.scriptBlockFailed);
      return true;
    });
  }
  async function sendFileToSlot(name, slot) {
    const f = S.lib.files.find(x => x.name === name);
    if (!f) return;
    try { await sendToSlot(JSON.parse(await L().read(f.handle)), slot, f.name); }
    catch (e) { toast(e.message, true); }
  }

  function renderLibrary() {
    const lib = $('#library');
    if (!lib || lib.hidden) return;
    const fsOk = L().supported();
    renderOpenBar();
    $('#libFolderName').textContent = S.lib.dir ? S.lib.dir.name : S.lib.pending ? S.lib.pending.name + ' (click to allow access)' : '';
    $('#libPick').textContent = S.lib.pending ? 'Allow access' : S.lib.dir ? 'Change folder' : 'Choose folder';
    $('#libPick').disabled = !fsOk;
    $('#libRefresh').disabled = !S.lib.dir;

    const files = $('#libFiles');
    if (!fsOk) {
      const h = L().enableHint();
      files.replaceChildren(el('div', { class: 'pad enablehint' },
        el('p', null, el('b', null, 'Folder access is not available in ' + h.browser + '.')),
        h.steps
          ? [el('p', null, 'To enable it:'), el('ol', null, h.steps.map(s => el('li', null, s)))]
          : el('p', null, h.browser + ' does not support the File System Access API. Use Chrome, Chromium, Edge or Brave (with the flag enabled) to work with a scene folder.'),
        el('p', { class: 'muted' }, 'Until then you can still open files with "Open" and download slots with "Save".')));
    }
    else if (S.lib.pending) files.replaceChildren(el('div', { class: 'pad' },
      el('p', null, 'Last used folder: ', el('b', null, S.lib.pending.name)),
      el('button', { class: 'btn primary', onclick: pickFolder }, 'Open "' + S.lib.pending.name + '"'),
      el('p', { class: 'muted' }, 'The folder is remembered, but after a browser restart the browser asks once for access. '
        + 'If it offers "Allow on every visit", choose that and this step is skipped from then on.')));
    else if (!S.lib.dir) files.replaceChildren(el('p', { class: 'muted pad' }, 'Choose the folder that holds your .oxie16 files, e.g. the OXI App storage folder. '
      + 'Its "Scenes" and "Scripts" subfolders are used automatically.'),
      ...flatpakNote());
    else {
      const withScripts = S.lib.scripts !== null;
      const sceneRows = S.lib.files.map(f => {
        const r = el('div', {
          class: 'librow' + (S.fileHandle && S.fileName === f.name ? ' current' : ''), draggable: 'true',
          ondragstart: e => { e.dataTransfer.setData('text/x-e16-file', f.name); e.dataTransfer.effectAllowed = 'copy'; },
          ondblclick: () => openFromFolder(f),
          // Drop target for scripts: put the script into this scene file.
          ondragover: e => { if (e.dataTransfer.types.includes('text/x-e16-script')) { e.preventDefault(); r.classList.add('dropping'); } },
          ondragleave: () => r.classList.remove('dropping'),
          ondrop: e => {
            r.classList.remove('dropping');
            const name = e.dataTransfer.getData('text/x-e16-script');
            if (name) { e.preventDefault(); e.stopPropagation(); scriptIntoFile(name, f); }
          },
        },
        el('i', { class: 'libcolor', style: { background: M.colorCss(f.color) } }),
        libIcon(f.icon),
        el('span', { class: 'libname' }, f.name.replace(/\.oxie16$/i, '')),
        iconBtn('edit', 'Open in the editor', { onclick: () => openFromFolder(f) }),
        iconBtn('copy', 'Clone this file in the scene folder', { 'aria-label': 'Clone ' + f.name, onclick: () => cloneFileDialog(f) }),
        iconBtn('trash', 'Delete this file from the scene folder', { class: 'danger', 'aria-label': 'Delete ' + f.name, onclick: () => deleteFileDialog(f) }));
        return r;
      });
      files.replaceChildren(...[
        withScripts ? el('div', { class: 'libgroup' }, 'Scenes', el('span', { class: 'muted' }, String(S.lib.files.length))) : null,
        ...(sceneRows.length ? sceneRows : [el('p', { class: 'muted pad' }, 'No .oxie16 files in this folder.'), ...flatpakNote()]),
        ...(withScripts ? scriptRows() : []),
      ].filter(Boolean));
    }
    // Drop target for device slots → save to folder.
    files.ondragover = e => { if (e.dataTransfer.types.includes('text/x-e16-slot')) { e.preventDefault(); files.classList.add('dropping'); } };
    files.ondragleave = () => files.classList.remove('dropping');
    files.ondrop = e => {
      files.classList.remove('dropping');
      const slot = Number(e.dataTransfer.getData('text/x-e16-slot'));
      if (slot) { e.preventDefault(); e.stopPropagation(); saveSlotToFolder(slot); }
    };

    const dev = $('#libDevice');
    $('#libDeviceName').textContent = S.lib.status || (S.midi && S.midi.output ? S.midi.output.name : '');
    $('#libConnect').textContent = S.lib.slots ? '↻' : 'Connect E16';
    $('#libConnect').title = S.lib.slots ? 'Reload slots from the E16' : '';
    $('#libConnect').disabled = S.lib.busy;
    if (!S.lib.slots) {
      dev.replaceChildren(el('p', { class: 'muted pad' }, 'Connect the E16 via USB, close the OXI App and click "Connect E16". The browser asks for MIDI (SysEx) access.'));
      return;
    }
    dev.replaceChildren(...S.lib.slots.map(s => {
      const r = el('div', {
        class: 'librow', draggable: 'true',
        ondragstart: e => { e.dataTransfer.setData('text/x-e16-slot', String(s.slot)); e.dataTransfer.effectAllowed = 'copy'; },
        ondragover: e => { if (e.dataTransfer.types.includes('text/x-e16-file')) { e.preventDefault(); r.classList.add('dropping'); } },
        ondragleave: () => r.classList.remove('dropping'),
        ondrop: e => {
          r.classList.remove('dropping');
          const name = e.dataTransfer.getData('text/x-e16-file');
          if (name) { e.preventDefault(); e.stopPropagation(); sendFileToSlot(name, s.slot); }
        },
      },
      el('span', { class: 'libslot' }, s.slot),
      el('i', { class: 'libcolor', style: { background: M.colorCss(s.color) } }),
      libIcon(s.icon),
      el('span', { class: 'libname' }, s.title, s.scriptName ? el('span', { class: 'muted' }, ' · ' + s.scriptName) : null),
      iconBtn('edit', 'Open in the editor', { disabled: S.lib.busy, onclick: () => openSlot(s.slot) }),
      iconBtn('save', S.lib.dir ? 'Save to the scene folder' : 'Download as .oxie16', { disabled: S.lib.busy, onclick: () => saveSlotToFolder(s.slot) }),
      S.scene ? iconBtn('send', 'Send the scene open in the editor to this slot', { disabled: S.lib.busy, onclick: () => sendToSlot(S.scene, s.slot, S.scene.title) }) : null,
      iconBtn('trash', 'Delete this scene from the E16 (the slot becomes empty)', { class: 'danger', disabled: S.lib.busy, 'aria-label': 'Delete slot ' + s.slot, onclick: () => deleteSlotDialog(s.slot) }));
      return r;
    }));
  }

  /* The "Scripts" folder next to "Scenes": view, load into the open scene, drag onto a scene file, delete. */
  function scriptRows() {
    const head = el('div', { class: 'libgroup' }, 'Scripts', el('span', { class: 'muted' }, String(S.lib.scripts.length)));
    if (!S.lib.scripts.length) return [head, el('p', { class: 'muted pad' }, 'No .e16script or .lua files in the "Scripts" folder.')];
    return [head, ...S.lib.scripts.map(sf => {
      const big = sf.size > LUA().LIMIT;
      return el('div', {
        class: 'librow', draggable: 'true', title: 'Drag onto a scene file to put the script into it',
        ondragstart: e => { e.dataTransfer.setData('text/x-e16-script', sf.name); e.dataTransfer.effectAllowed = 'copy'; },
        ondblclick: () => viewScriptFile(sf),
      },
      el('i', { class: 'libcolor libscript' }),
      el('span', { class: 'libname' }, sf.name.replace(/\.(e16script(\.txt)?|lua)$/i, ''),
        el('span', { class: big ? 'warn' : 'muted' }, ' · ' + sf.size + ' bytes' + (big ? ', too large for the E16' : ''))),
      iconBtn('view', 'View the script', { 'aria-label': 'View ' + sf.name, onclick: () => viewScriptFile(sf) }),
      S.scene ? iconBtn('load', 'Load into the scene open in the editor ("' + S.scene.title + '")', { 'aria-label': 'Load ' + sf.name + ' into the open scene', onclick: () => loadScriptText(sf.text, sf.name) }) : null,
      iconBtn('trash', 'Delete this file from the "Scripts" folder', { class: 'danger', 'aria-label': 'Delete ' + sf.name, onclick: () => deleteScriptDialog(sf) }));
    })];
  }
  function viewScriptFile(sf) {
    viewScriptDialog({ scriptName: LUA().scriptName(sf.name), fullScript: sf.text, code: LUA().strip(sf.text) }, sf.name);
  }
  /* Put a script from the "Scripts" folder into a scene file. The open scene is changed in the editor instead. */
  async function scriptIntoFile(scriptFile, f) {
    const sf = (S.lib.scripts || []).find(x => x.name === scriptFile);
    if (!sf) return;
    if (S.scene && S.fileHandle && S.fileName === f.name) {
      if (await loadScriptText(sf.text, sf.name)) toast('Loaded ' + sf.name + ' into the open scene ' + f.name + '. Save it to write the file.');
      return;
    }
    const prep = prepareScript(sf.text, sf.name);
    if (!prep) return;
    let scene;
    try { scene = JSON.parse(await L().read(f.handle)); }
    catch (e) { toast('Could not read ' + f.name + ': ' + e.message, true); return; }
    const old = scene.code || {};
    const had = old.code || old.fullScript;
    if (!(await askConfirm(had ? 'Replace the script "' + (old.scriptName || '?') + '" in ' + f.name + ' with ' + sf.name + '?'
      : 'Put the script ' + sf.name + ' into ' + f.name + '?', had ? 'Replace' : 'Add'))) return;
    scene.code = Object.assign({}, old, { code: prep.code, fullScript: sf.text, scriptName: prep.name });
    try { await L().write(f.handle, JSON.stringify(scene)); }
    catch (e) { toast('Could not write ' + f.name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
    toast('Script "' + prep.name + '" put into ' + f.name + ' (' + prep.size + ' bytes for the E16)');
    await refreshFolder();
  }
  function deleteScriptDialog(sf) {
    const close = () => $('#dlg').close();
    showDialog([
      el('h2', null, 'Delete "' + sf.name + '"?'),
      el('p', null, 'The file is removed from the "Scripts" folder in "' + S.lib.dir.name + '". It does not go to the trash and cannot be undone. Scenes that contain the script keep their copy.'),
      el('div', { class: 'dlgactions' },
        el('button', { class: 'btn danger', type: 'button', onclick: async () => {
          close();
          try { await L().removeScript(S.lib.dir, sf.name); }
          catch (e) { toast('Could not delete ' + sf.name + ': ' + e.message + (onLinux() ? ' ' + FOLDER_FLATPAK : ''), true); return; }
          toast('Deleted ' + sf.name);
          await refreshFolder();
        } }, 'Delete file'),
        el('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel')),
    ], true);
  }

  function showView(v) {
    S.view = v === 'editor' && S.scene ? 'editor' : 'library';
    render();
    if (S.view === 'library') renderLibrary();
  }

  // ---------- helpers on scene ----------
  const curPage = () => S.scene.pages[S.page];
  function encChanged(p, e) {
    const o = S.original && S.original.pages[p] && S.original.pages[p].encoders[e];
    return !o || JSON.stringify(o) !== JSON.stringify(S.scene.pages[p].encoders[e]);
  }
  function selected() { return [...S.sel].sort((a, b) => a - b); }

  function targets() {
    const b = S.bulk;
    const out = [];
    if (b.scope === 'pages') {
      const from = Math.max(1, Math.min(b.from, b.to)), to = Math.min(S.scene.pages.length, Math.max(b.from, b.to));
      // With selPos, only the positions ticked in the Scope matrix, on every Page of the range.
      const idx = b.selPos ? [...b.pos].sort((x, y) => x - y) : [...Array(16).keys()];
      for (let p = from - 1; p < to; p++) M.orderIndices(idx, b.order).forEach(e => out.push({ p, e }));
    } else {
      const idx = b.scope === 'sel' && S.sel.size ? selected() : [...Array(curPage().encoders.length).keys()];
      M.orderIndices(idx, b.order).forEach(e => out.push({ p: S.page, e }));
    }
    return out;
  }
  function scopeText() {
    const b = S.bulk;
    if (b.scope === 'pages') return 'Pages ' + Math.min(b.from, b.to) + '–' + Math.max(b.from, b.to)
      + (b.selPos ? ', encoders ' + ([...b.pos].sort((x, y) => x - y).map(e => e + 1).join(', ') || 'none') : '');
    if (b.scope === 'sel' && S.sel.size) return S.sel.size + ' selected encoders';
    return 'whole Page ' + (S.page + 1);
  }

  // ---------- render ----------
  function render() {
    renderTop();
    const lib = S.view === 'library' || !S.scene;
    $('#library').hidden = !lib;
    $('#editor').hidden = lib;
    if (lib) { renderLibrary(); return; }
    document.querySelectorAll('#mainTabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === S.tab));
    ['pages', 'overview', 'scene'].forEach(t => { $('#tab-' + t).hidden = t !== S.tab; });
    renderSourceBar();
    if (S.tab === 'pages') { renderPageBar(); renderPageSettings(); renderGrid(); renderSide(); }
    if (S.tab === 'overview') renderOverview();
    if (S.tab === 'scene') renderScene();
  }

  /* Where the scene in the editor comes from, shown prominently above the tabs. */
  function sourceText() {
    const src = S.source || {};
    if (src.kind === 'device') return ['E16', 'slot ' + src.slot + ' on the E16' + (src.savedTo ? ' · copy saved as ' + src.savedTo : '')];
    if (src.kind === 'folder') return ['Folder', S.fileName + ' in ' + (S.lib.dir ? S.lib.dir.name : 'the scene folder')];
    if (src.kind === 'session') return ['Restored', S.fileName + ' (from the last session)'];
    if (src.kind === 'new') return ['New', S.fileName + ' (not saved yet; saving uses the scene folder, without one it downloads the file)'];
    return ['File', S.fileName + ' (opened from disk; saving downloads a copy or uses the scene folder)'];
  }
  function renderSourceBar() {
    const bar = $('#sourceBar');
    if (!S.scene) { bar.replaceChildren(); return; }
    bar.className = 'sourcebar src-' + ((S.source && S.source.kind) || 'file');
    bar.replaceChildren(...sourceBarItems());
  }
  /* In the Library: the scene that is open in the editor, with a way back to it. */
  function renderOpenBar() {
    const bar = $('#libOpen');
    if (!bar) return;
    bar.hidden = !S.scene;
    if (!S.scene) { bar.replaceChildren(); return; }
    bar.className = 'sourcebar libopen src-' + ((S.source && S.source.kind) || 'file');
    bar.replaceChildren(
      el('span', { class: 'muted' }, 'Open in the editor:'),
      ...sourceBarItems(),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn primary', type: 'button', onclick: () => showView('editor') }, 'Back to editor'));
  }
  function sourceBarItems() {
    const [tag, text] = sourceText();
    return [
      el('i', { class: 'libcolor', style: { background: M.colorCss(S.scene.color) } }),
      libIcon(S.scene.icon),
      el('span', { class: 'srctag' }, tag),
      el('b', { class: 'srctitle' }, S.scene.title || '(untitled)'),
      el('span', { class: 'muted' }, text),
      S.dirty ? el('span', { class: 'badge warn' }, 'unsaved changes') : null,
      scriptLocked() ? el('span', { class: 'badge warn', title: 'The script cannot be read from the E16 yet' }, 'script not loaded') : null,
    ].filter(Boolean);
  }

  /*
   * A scene's 16×16 icon for the library lists, at 2×. The pixels are drawn light on a transparent canvas;
   * the square behind them and their color in the light theme come from CSS (.libicon, --icon-invert),
   * so the icon follows the theme without being redrawn.
   */
  function libIcon(icon) {
    const c = el('canvas', { width: 16, height: 16 });
    if (Array.isArray(icon) && icon.length >= 32) {
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (M.iconGet(icon, x, y)) g.fillRect(x, y, 1, 1);
    }
    return el('span', { class: 'libicon', 'aria-hidden': 'true' }, c);
  }
  // Icon buttons carry their label as tooltip and accessible name
  function setTip(b, text) { b.title = text; b.setAttribute('aria-label', text); }
  function renderTop() {
    const has = !!S.scene, src = S.source || {};
    $('#btnSaveLocal').disabled = !has;
    setTip($('#btnSaveLocal'), 'Save to computer: ' + (S.fileHandle ? S.fileName + ' (Ctrl+S)'
      : S.lib.dir ? 'into the scene folder (Ctrl+S)' : 'download as .oxie16 (Ctrl+S)'));
    $('#btnSaveAs').disabled = !has;
    setTip($('#btnSaveAs'), 'Save as …: ' + (S.lib.dir ? 'into the scene folder under a new name' : 'under a new name') + ' (Ctrl+Shift+S)');
    $('#btnSaveDevice').disabled = !has || scriptLocked();
    setTip($('#btnSaveDevice'), 'Save to E16 …: ' + (scriptLocked() ? 'disabled, the script of this scene could not be read from the E16. Load it from a file or remove it (Scene tab, Script)'
      : src.kind === 'device' ? 'choose a slot (slot ' + src.slot + ' preselected) and send the scene' : 'choose a slot and send the scene'));
    $('#btnClose').disabled = !has;
    setTip($('#btnLibrary'), S.view === 'library' && S.scene ? 'Back to editor' : 'Library');
    $('#btnLibrary').classList.toggle('on', S.view === 'library');
    $('#btnUndo').disabled = !S.undo.length;
    $('#btnRedo').disabled = !S.redo.length;
    $('#fileInfo').textContent = '';
    if (S.scene && S.view !== 'library') renderSourceBar();
  }

  function renderPageBar() {
    const bar = $('#pageBar');
    bar.replaceChildren(...S.scene.pages.map((p, i) =>
      el('button', {
        class: 'pagebtn' + (i === S.page ? ' active' : ''),
        onclick: () => { S.page = i; S.sel = new Set(); S.anchor = null; render(); },
        title: 'Channel ' + M.pageChannel(p, S.settings) + '\nDrag onto another Page to swap, with Alt or Ctrl to copy',
        draggable: 'true',
        ondragstart: ev => { ev.dataTransfer.setData('text/x-e16-page', String(i)); ev.dataTransfer.effectAllowed = 'copyMove'; },
        ondragover: ev => { if (ev.dataTransfer.types.includes('text/x-e16-page')) { ev.preventDefault(); ev.currentTarget.classList.add('dropping'); } },
        ondragleave: ev => ev.currentTarget.classList.remove('dropping'),
        ondrop: ev => {
          ev.preventDefault();
          const from = parseInt(ev.dataTransfer.getData('text/x-e16-page'), 10);
          if (Number.isNaN(from) || from === i) return render();
          if (ev.altKey || ev.ctrlKey) copyPage(from, i, true);
          else swapPages(from, i, true);
        },
      }, el('span', { class: 'pnum' }, 'P' + (i + 1)), el('span', { class: 'ptitle' }, p.title))));
  }

  function renderPageSettings() {
    const p = curPage();
    const chOpts = {};
    for (let i = 1; i <= 16; i++) chOpts[i] = { label: String(i), sure: true };
    $('#pageSettings').replaceChildren(
      row('Page name', textEl(p.title, v => commit(() => { p.title = v.slice(0, 7); }), { maxlength: 7, class: 'w-name' })),
      row('Channel', selectEl(chOpts, M.pageChannel(p, S.settings), v => commit(() => M.setPageChannel(p, v, S.settings)))),
      row('Output', selectEl(M.PAGE_OUTPUTS, p.output, v => commit(() => { p.output = v; })),
        'Other values not decoded yet'),
    );
    $('#pageHint').replaceChildren(
      el('span', { class: 'hint' }, 'Drag a Page onto another to swap (with Alt: copies)'),
      el('span', { class: 'grow' }),
      el('label', { class: 'inl', title: NAV_MODE_HINT }, el('span', { class: 'hint' }, 'Nav on swap'), navModeEl()),
    );
  }
  const NAV_MODE_HINT = 'What happens to "Nav → P…" pushes when two Pages are swapped (drag and drop or bulk edit).\n'
    + 'Move with page: they are swapped with the rest of the page. A push that leads to one of the two swapped pages gets that page\'s new number.\n'
    + 'Stay in place: they are pinned to their page position with their target. A push arriving there is overwritten, a Nav push arriving elsewhere is turned off.';
  function navModeEl() {
    return selectEl({ 0: { label: 'Move with page', sure: true }, 1: { label: 'Stay in place', sure: true } },
      S.navMode === 'stay' ? 1 : 0, v => { S.navMode = v ? 'stay' : 'follow'; render(); });
  }
  function clearNames(t, target) {
    commit(() => t.forEach(x => {
      const enc = S.scene.pages[x.p].encoders[x.e];
      // Reset to the encoder number (E1 … E16), not the CC, which may differ from the position.
      const def = 'E' + (x.e + 1);
      if (target !== 'abbr') enc.name = def;
      if (target !== 'name') enc.abbr = def;
    }), 'Names reset to E1 … E16 (' + t.length + ' encoders)');
  }
  function setWhite(t) {
    commit(() => t.forEach(x => { S.scene.pages[x.p].encoders[x.e].color = M.WHITE; }), 'Colors set to white (' + t.length + ' encoders)');
  }

  function renderGrid() {
    const p = curPage();
    const grid = $('#encGrid');
    const cells = p.encoders.map((enc, i) => {
      const lines = M.ROLES.map(r => {
        const s = M.actionSummary(r, M.getAction(enc, r), p, S.settings);
        return el('div', { class: 'eline' + (s ? '' : ' off') }, el('span', { class: 'erole' }, r === 'push' ? 'P' : r === 'd1' ? '1' : '2'), s || '–');
      });
      return el('div', {
        class: 'enc' + (S.sel.has(i) ? ' sel' : '') + (encChanged(S.page, i) ? ' changed' : ''),
        draggable: 'true',
        'data-i': i,
        style: { '--ring': M.colorCss(enc.color) },
        onclick: ev => clickEnc(i, ev),
        ondragstart: ev => { ev.dataTransfer.setData('text/x-e16-enc', String(i)); ev.dataTransfer.effectAllowed = 'copyMove'; },
        ondragover: ev => { ev.preventDefault(); ev.currentTarget.classList.add('dropping'); },
        ondragleave: ev => ev.currentTarget.classList.remove('dropping'),
        ondrop: ev => {
          ev.preventDefault();
          const from = parseInt(ev.dataTransfer.getData('text/x-e16-enc'), 10);
          if (Number.isNaN(from) || from === i) return render();
          const copy = ev.altKey || ev.ctrlKey;
          commit(() => {
            const encs = curPage().encoders;
            if (copy) encs[i] = M.deepClone(encs[from]);
            else [encs[from], encs[i]] = [encs[i], encs[from]];
          }, copy ? 'Encoder copied' : 'Encoders swapped');
          S.sel = new Set([i]);
          render();
        },
      },
        el('div', { class: 'ehead' }, el('span', { class: 'ering' }), el('span', { class: 'eabbr' }, enc.abbr || '–'), el('span', { class: 'enum' }, i + 1)),
        el('div', { class: 'ename' }, enc.name),
        lines);
    });
    grid.replaceChildren(...cells);
    $('#clipInfo').textContent = S.clip ? S.clip.length + ' encoder(s) on the clipboard' : '';
    renderPasteParts();
  }

  function renderPasteParts() {
    const pp = S.pasteParts;
    let box = $('#pasteParts');
    if (!box) {
      box = el('span', { class: 'pasteparts', id: 'pasteParts' });
      $('#pasteRow').prepend(box);
    }
    box.replaceChildren(el('span', { class: 'hint' }, 'Paste:'),
      ...PASTE_PARTS.map(([k, label]) => el('label', { class: 'chk', title: 'Include ' + label + ' when pasting' },
        el('input', { type: 'checkbox', checked: pp[k], onchange: e => { pp[k] = e.target.checked; } }), label)));
  }

  function clickEnc(i, ev) {
    if (ev.shiftKey && S.anchor !== null) {
      const [a, b] = [Math.min(S.anchor, i), Math.max(S.anchor, i)];
      if (!ev.ctrlKey && !ev.metaKey) S.sel = new Set();
      for (let k = a; k <= b; k++) S.sel.add(k);
    } else if (ev.ctrlKey || ev.metaKey) {
      S.sel.has(i) ? S.sel.delete(i) : S.sel.add(i);
      S.anchor = i;
    } else {
      S.sel = new Set([i]);
      S.anchor = i;
    }
    render();
  }

  function renderSide() {
    document.querySelectorAll('#sideTabs button').forEach(b => b.classList.toggle('active', b.dataset.side === S.side));
    $('#side-edit').hidden = S.side !== 'edit';
    $('#side-bulk').hidden = S.side !== 'bulk';
    $('#side-pages').hidden = S.side !== 'pages';
    if (S.side === 'edit') renderEditor(); else if (S.side === 'pages') renderPagesTab(); else renderBulk();
    makeAccordion($('#side-' + S.side), S.side);
  }

  /*
   * Side pane sections as an accordion: clicking a section title opens it and closes the one open before;
   * clicking the open one closes it. General and Scope stay open. The open section per pane is remembered.
   */
  const ACC_PINNED = ['General', 'Scope'];
  const ACC_DEFAULT = { edit: 'Dest 1', bulk: 'Distribute CCs', pages: 'Page library' };
  let openSection;
  try { openSection = Object.assign({}, ACC_DEFAULT, JSON.parse(localStorage.getItem(LS_OPEN) || '{}')); } catch (e) { openSection = Object.assign({}, ACC_DEFAULT); }
  function makeAccordion(pane, prefix) {
    const sections = [];
    pane.querySelectorAll(':scope > fieldset').forEach(fs => {
      const lg = fs.querySelector(':scope > legend');
      if (!lg) return;
      // Legends can carry a status suffix, e.g. "Dest 2 (inactive, ...)".
      const key = lg.textContent.split(' (')[0];
      if (ACC_PINNED.includes(key)) return;
      const inner = el('div', { class: 'accinner' });
      [...fs.childNodes].filter(n => n !== lg).forEach(n => inner.append(n));
      fs.append(el('div', { class: 'accbody' }, inner));
      fs.classList.add('acc');
      const isOpen = openSection[prefix] === key;
      fs.classList.toggle('open', isOpen);
      fs.classList.toggle('settled', isOpen);
      sections.push({ fs, key });
      lg.addEventListener('click', () => {
        const opening = !fs.classList.contains('open');
        sections.forEach(x => x.fs.classList.remove('open', 'settled'));
        openSection[prefix] = opening ? key : null;
        try { localStorage.setItem(LS_OPEN, JSON.stringify(openSection)); } catch (e) { /* storage unavailable */ }
        if (!opening) return;
        fs.classList.add('open');
        const body = fs.querySelector(':scope > .accbody');
        const done = () => {
          body.removeEventListener('transitionend', done);
          if (!fs.classList.contains('open')) return;
          fs.classList.add('settled');
          fs.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        };
        body.addEventListener('transitionend', done);
        // Fallback when no transition runs (reduced motion).
        setTimeout(done, 400);
      });
    });
  }

  // ---------- single encoder editor ----------
  function renderEditor() {
    const pane = $('#side-edit');
    const sel = selected();
    if (!sel.length) {
      pane.replaceChildren(el('p', { class: 'muted' }, 'Click an encoder in the grid to edit it. For multiple selections, use Bulk edit.'));
      return;
    }
    const i = sel[0];
    const p = curPage();
    const enc = p.encoders[i];
    const head = el('div', { class: 'edhead' },
      el('h3', null, 'Encoder ' + (i + 1)),
      sel.length > 1 ? el('span', { class: 'muted' }, sel.length + ' selected, edits only affect encoder ' + (i + 1)) : null);

    const general = el('fieldset', null, el('legend', null, 'General'),
      row('Abbr', textEl(enc.abbr, v => commit(() => {
        enc.abbr = v.slice(0, 4);
        if (S.nameSame) enc.name = enc.abbr;
      }), { maxlength: 4, class: 'w-num', title: 'Label shown on the E16' })),
      rowFit('Name', [
        textEl(enc.name, v => commit(() => { enc.name = v.slice(0, 4); }),
          { maxlength: 4, class: 'w-num', disabled: S.nameSame, title: S.nameSame ? 'Follows Abbr. Untick "Same as Abbr" to edit it.' : 'Parameter name' }),
        checkEl('Same as Abbr', S.nameSame, v => {
          S.nameSame = v;
          try { localStorage.setItem('e16ed.nameSame', v ? '1' : '0'); } catch (e) { /* storage unavailable */ }
          if (v && enc.name !== enc.abbr) commit(() => { enc.name = enc.abbr; });
          else render();
        }, 'On: typing an Abbr also sets the Name')]),
      row('Color', colorEl(enc.color, v => commit(() => { enc.color = v; }))),
      extraKeys(enc, ['name', 'abbr', 'color', 'color2', 'push_action', 'turn_actions']),
    );

    const sections = M.ROLES.map(role => {
      const a = M.getAction(enc, role);
      if (!a) return null;
      return el('fieldset', { class: a.type === 0 ? 'inactive' : '' },
        el('legend', null, M.ROLE_LABEL[role] + (role === 'd2' && M.getAction(enc, 'd1').type === 0 ? ' (inactive, Dest 1 is Off)' : '')),
        actionEditor(role, a, p));
    });
    pane.replaceChildren(head, general, ...sections);
  }

  function extraKeys(obj, known) {
    const keys = Object.keys(obj).filter(k => !known.includes(k));
    return keys.map(k => typeof obj[k] === 'number'
      ? row(k, numEl(obj[k], v => commit(() => { obj[k] = v; }), { class: 'w-num' }), 'Unknown field, raw value')
      : typeof obj[k] === 'string'
        ? row(k, textEl(obj[k], v => commit(() => { obj[k] = v; })), 'Unknown field, raw value')
        : row(k, el('code', null, JSON.stringify(obj[k]).slice(0, 60)), 'Read-only'));
  }

  function actionEditor(role, a, page) {
    const fields = M.actionFields(role, a, S.scene.pages);
    return fields.map(f => {
      let ctl;
      const set = v => commit(() => { a[f.key] = v; });
      if (f.kind === 'select') ctl = selectEl(f.options, a[f.key], set);
      else if (f.kind === 'num') {
        ctl = numEl(a[f.key], set, { min: f.min, max: f.max, class: 'w-num' });
        if (f.note) ctl = el('span', { class: 'inl' }, ctl, el('span', { class: 'muted' }, M.noteName(a[f.key])));
        if (f.key === M.ccKey(role, a) && /CC/.test(f.label)) ctl = el('span', { class: 'inl' }, ctl, ccStatus(role, a, page));
      } else ctl = textEl(a[f.key], set);
      return row(f.label + (f.raw ? ' *' : ''), ctl, f.hint || (f.raw ? 'Raw value, meaning not fully known' : null));
    });
  }

  function ccStatus(role, a, page) {
    if (!M.isCC(role, a)) return null;
    const ch = M.effectiveChannel(page, a, S.settings);
    const list = M.collectCCUses(S.scene, S.settings).get(ch + ':' + M.ccOf(role, a)) || [];
    const n = M.distinctOwners(list);
    return el('span', { class: 'badge' + (n > 1 ? ' warn' : ''), title: list.map(u => usageText(u)).join('\n') },
      'Ch' + ch + (n > 1 ? ' · used ' + n + '×' : ' · unique'));
  }

  function usageText(u) {
    const enc = S.scene.pages[u.p].encoders[u.e];
    return 'P' + (u.p + 1) + ' E' + (u.e + 1) + ' ' + (enc.abbr || enc.name) + ' ' + M.ROLE_LABEL[u.role] + (u.part ? ' ' + u.part : '');
  }

  // ---------- bulk tools ----------
  const bulkState = {
    // roles: targets that get CCs; seq: order over pages, targets and encoders (see ccTargets)
    cc: { roles: { d1: true, d2: false, push: false }, seq: 'page', start: 1, step: 1, skipUsed: true, setTypeIfOff: true, keepOther: true, remap: false, channel: 0 },
    push: { source: 'seq', offset: 16, start: 1, startAuto: true, skipUsed: true, mode: 0, pval: 127, rval: 0, copyChannel: true, setTypeIfOff: false, keepOther: true },
    field: { role: 'd1', key: 'type', value: 3 },
    name: { pattern: 'CC{cc}', start: 1, target: 'both', perPage: false },
    color: { mode: 'fixed', a: 0, b: 90, perPage: true },
    page: { target: 1, withSettings: true },
  };

  const FIELD_KEYS = {
    enc: ['color'],
    d1: ['type', 'channel', 'output', 'lower', 'upper', 'defaultValue', 'mode', 'display', 'instrument'],
    d2: ['type', 'channel', 'output', 'lower', 'upper', 'defaultValue', 'mode', 'display', 'instrument'],
    push: ['type', 'channel', 'output', 'mode', 'lower', 'upper', 'scriptId'],
  };

  /* 4x4 checkboxes for the encoder positions used on every Page of the range, laid out like the grid. */
  function posMatrix() {
    const b = S.bulk;
    const box = e => el('label', { class: 'posbox', title: 'Encoder ' + (e + 1) },
      el('input', { type: 'checkbox', checked: b.pos.has(e), onchange: ev => { ev.target.checked ? b.pos.add(e) : b.pos.delete(e); render(); } }),
      el('span', null, String(e + 1)));
    const set = idx => { b.pos = new Set(idx); render(); };
    return el('div', { class: 'posmatrix' },
      el('div', { class: 'posgrid' }, ...[...Array(16).keys()].map(box)),
      el('div', { class: 'inl' },
        el('button', { class: 'btn small', type: 'button', onclick: e => { e.preventDefault(); set([...Array(16).keys()]); } }, 'All'),
        el('button', { class: 'btn small', type: 'button', onclick: e => { e.preventDefault(); set([]); } }, 'None'),
        el('button', { class: 'btn small', type: 'button', title: 'Take the encoders selected in the grid',
          onclick: e => { e.preventDefault(); set(S.sel); } }, 'From grid selection')),
      b.pos.size ? null : el('p', { class: 'warn' }, 'No position ticked: nothing is changed.'));
  }

  function renderBulk() {
    const pane = $('#side-bulk');
    const b = S.bulk;
    const nPages = S.scene.pages.length;
    const pageNums = {};
    for (let i = 1; i <= nPages; i++) pageNums[i] = { label: String(i), sure: true };

    const scope = el('fieldset', null, el('legend', null, 'Scope'),
      rowFit('Applies to', [selectEl({ 0: { label: 'Selection', sure: true }, 1: { label: 'Current Page', sure: true }, 2: { label: 'Page range', sure: true } },
        { sel: 0, page: 1, pages: 2 }[b.scope], v => { b.scope = ['sel', 'page', 'pages'][v]; render(); }),
        b.scope === 'pages' ? selectEl(pageNums, b.from, v => { b.from = v; render(); }, { 'aria-label': 'From Page', class: 'w-page' }) : null,
        b.scope === 'pages' ? el('span', { class: 'hint' }, 'to') : null,
        b.scope === 'pages' ? selectEl(pageNums, b.to, v => { b.to = v; render(); }, { 'aria-label': 'To Page', class: 'w-page' }) : null]),
      b.scope === 'pages' ? row('Encoders', selectEl({ 0: { label: 'All 16', sure: true }, 1: { label: 'Chosen positions', sure: true } },
        b.selPos ? 1 : 0, v => {
          b.selPos = !!v;
          // Start from the grid selection when switching to chosen positions with none ticked yet.
          if (b.selPos && !b.pos.size) b.pos = new Set(S.sel);
          render();
        }),
        'Chosen positions: the encoder positions ticked below, on every Page of the range') : null,
      b.scope === 'pages' && b.selPos ? posMatrix() : null,
      row('Order', selectEl({ 0: { label: 'By row (1-2-3-4)', sure: true }, 1: { label: 'By column (1-5-9-13)', sure: true } },
        b.order === 'col' ? 1 : 0, v => { b.order = v ? 'col' : 'row'; render(); })),
      el('p', { class: 'muted' }, 'Current: ' + scopeText() + ' (' + targets().length + ' encoders)'),
    );

    pane.replaceChildren(scope, bulkCC(), bulkPush(), bulkField(), bulkName(), bulkColor());
  }


  /* Checkbox with label for an option of "Distribute CCs". */
  function optBox(key, label, hint, disabled) {
    const o = bulkState.cc;
    return el('label', { class: 'chk' + (disabled ? ' disabled' : ''), title: hint },
      el('input', { type: 'checkbox', checked: o[key], disabled: !!disabled, onchange: e => { o[key] = e.target.checked; render(); } }), label);
  }
  function bulkCC() {
    const o = bulkState.cc;
    const chOpts = { '-1': { label: 'Unchanged', sure: true }, 0: { label: 'Page', sure: true } };
    for (let i = 1; i <= 16; i++) chOpts[i] = { label: String(i), sure: true };
    // With remap every CC action in use is renumbered, so all targets count.
    const roleBox = r => el('label', { class: 'chk' + (o.remap ? ' disabled' : ''), title: o.remap ? 'Remap used includes Dest 1, Dest 2 and Push' : null },
      el('input', { type: 'checkbox', checked: o.remap || o.roles[r], disabled: o.remap, onchange: e => { o.roles[r] = e.target.checked; render(); } }), M.ROLE_LABEL[r]);
    const nRoles = o.remap ? M.ROLES.length : M.ROLES.filter(r => o.roles[r]).length;
    const seqOpts = {
      0: { label: 'Page by page (P1: Dest 1, Dest 2, Push, then P2 …)', sure: true },
      1: { label: 'Target by target (Dest 1 on all Pages, then Dest 2 …)', sure: true },
      2: { label: 'Encoder by encoder (E1: Dest 1, Dest 2, Push, then E2 …)', sure: true },
    };
    const seqKeys = ['page', 'role', 'enc'];
    return el('fieldset', null, el('legend', null, 'Distribute CCs'),
      row('Targets', el('span', { class: 'inl' }, ...M.ROLES.map(roleBox))),
      nRoles > 1 ? row('Sequence', selectEl(seqOpts, seqKeys.indexOf(o.seq), v => { o.seq = seqKeys[v]; render(); }, { class: 'w-full' })) : null,
      row('Start CC', numEl(o.start, v => { o.start = v; render(); }, { min: 0, max: 127, class: 'w-num' }),
        'First CC number. Counted per Page channel: every Page channel starts at the start CC, Pages on the same channel continue each other.'),
      row('Step', numEl(o.step, v => { o.step = v; render(); }, { min: 1, max: 127, class: 'w-num' }), 'Distance between two CCs'),
      o.start === 0 ? fieldHint('CC 0 is Bank Select (MSB) in the MIDI standard. Devices that react to it may switch banks.') : null,
      row('Set channel', selectEl(chOpts, o.channel === 'keep' ? -1 : o.channel, v => { o.channel = v === -1 ? 'keep' : v; render(); })),
      rowChecks('Options', [
        optBox('remap', 'Remap used', 'Renumbers every CC action in use in the scope (Dest 1, Dest 2 and Push) from the start CC in the chosen sequence. Their old numbers are dropped, Off and Navigation stay as they are. CC actions left without a CC are switched Off.'),
        optBox('skipUsed', 'Skip used', 'Skips CCs that are already used outside the scope on the effective channel'),
        optBox('setTypeIfOff', 'Activate Off', o.remap ? 'Not used with "Remap used"' : 'Changes type Off to CC Abs (Dest) or CC (Push)', o.remap),
        optBox('keepOther', 'Keep navigation', 'Skips actions that are neither Off nor CC, e.g. Navigation, Script, Note or PC. They keep their function and use no CC number.')]),
      ccPreview(),
      btnRow(actBtn('Distribute', runCC, { class: 'btn primary' })));
  }
  /*
   * Result of the current settings, worked out on a copy of the scene: a summary line and one cell per
   * Page in scope (laid out like the E16 Page selector) with the CCs that Page gets.
   */
  function ccPreview() {
    const t = ccTargets();
    if (!t.length) return el('div', { class: 'ccpreview' }, el('b', null, 'Preview'), el('p', null, 'No target chosen.'));
    const o = bulkState.cc;
    const copy = M.deepClone(S.scene);
    const res = M.distributeCC(copy, S.settings, t, o);
    const dups = ccDuplicates(copy, t);
    const roles = (o.remap ? M.ROLES : M.ROLES.filter(r => o.roles[r])).map(r => M.ROLE_LABEL[r]).join(' + ');
    const pages = [...new Set(t.map(x => x.p))];
    const encs = new Set(t.filter(x => x.p === pages[0]).map(x => x.e)).size;
    const head = res.assigned + ' CCs for ' + roles + ', ' + encs + (encs === 1 ? ' encoder' : ' encoders')
      + (pages.length > 1 ? ' on each of ' + pages.length + ' Pages' : ' on Page ' + (pages[0] + 1))
      + (res.kept ? '. ' + res.kept + ' kept (navigation or other function)' : '')
      + (res.offSkipped ? '. ' + res.offSkipped + ' Off left out' : '') + '.';
    const cells = pages.map(p => {
      const r = res.pages[p];
      return el('div', { class: 'ccpcell' + (r ? '' : ' none') },
        el('span', { class: 'ccpp' }, 'P' + (p + 1) + ' · Ch' + M.pageChannel(S.scene.pages[p])),
        el('span', null, r ? (r[0] === r[1] ? 'CC ' + r[0] : 'CC ' + r[0] + '–' + r[1]) : 'no CC'));
    });
    const nChans = new Set(pages.map(p => M.pageChannel(S.scene.pages[p]))).size;
    const nodes = [el('b', null, 'Preview'), el('p', null, head),
      nChans > 1 ? el('p', null, 'Counted per Page channel: each of the ' + nChans + ' channels starts at CC ' + (o.start | 0) + '.') : null,
      el('div', { class: 'ccpgrid' }, ...cells)];
    if (dups.length) {
      nodes.push(el('p', { class: 'warn' }, dups.length + (dups.length === 1 ? ' CC is' : ' CCs are') + ' used twice afterwards: '
        + dups.slice(0, 3).join('; ') + (dups.length > 3 ? ' …' : '') + '. "Skip used" avoids this.'));
    }
    if (res.overflow) {
      const f = res.firstOverflow;
      nodes.push(el('p', { class: 'warn' }, 'CCs run out at P' + (f.p + 1) + ' E' + (f.e + 1) + ' ' + M.ROLE_LABEL[f.role] + ': '
        + res.overflow + (res.overflow === 1 ? ' target gets' : ' targets get') + ' no CC'
        + (res.cleared ? ', ' + res.cleared + ' of them are switched Off' : '') + '.'));
    }
    return el('div', { class: 'ccpreview' }, ...nodes);
  }
  /*
   * Encoders in scope combined with the chosen targets, in the order the CCs are given:
   * 'page' = per Page, each target over the Page's encoders; 'role' = each target over all Pages;
   * 'enc' = per encoder, its targets one after another.
   */
  function ccTargets() {
    const o = bulkState.cc;
    const roles = o.remap ? M.ROLES.slice() : M.ROLES.filter(r => o.roles[r]);
    const t = targets();
    const out = [];
    if (o.seq === 'role') roles.forEach(role => t.forEach(x => out.push({ p: x.p, e: x.e, role })));
    else if (o.seq === 'enc') t.forEach(x => roles.forEach(role => out.push({ p: x.p, e: x.e, role })));
    else {
      [...new Set(t.map(x => x.p))].forEach(p => roles.forEach(role =>
        t.filter(x => x.p === p).forEach(x => out.push({ p, e: x.e, role }))));
    }
    return out;
  }
  /*
   * CCs that end up on more than one action on the same channel, where at least one of them is a target
   * of this run. Returns texts like "Ch6 CC 31: P1 E8 Dest 1, P1 E8 Push".
   */
  function ccDuplicates(scene, t) {
    const mine = new Set(t.map(x => x.p + '/' + x.e + '/' + x.role));
    const out = [];
    M.collectCCUses(scene, S.settings).forEach((list, key) => {
      if (M.distinctOwners(list) < 2 || !list.some(u => mine.has(u.p + '/' + u.e + '/' + u.role))) return;
      const [ch, cc] = key.split(':');
      const owners = [...new Set(list.map(u => 'P' + (u.p + 1) + ' E' + (u.e + 1) + ' ' + M.ROLE_LABEL[u.role]))];
      out.push('Ch' + ch + ' CC ' + cc + ': ' + owners.join(', '));
    });
    return out;
  }
  function runCC() {
    const o = bulkState.cc;
    const t = ccTargets();
    if (!t.length) return toast('Choose at least one target (Dest 1, Dest 2 or Push)', true);
    const res = commit(() => M.distributeCC(S.scene, S.settings, t, o));
    if (!res) return;
    toast(res.assigned + ' CCs assigned' + (res.last !== null ? ' (up to CC ' + res.last + ')' : '') +
      (res.kept ? ', ' + res.kept + ' kept (navigation or other function)' : '') +
      (res.offSkipped ? ', ' + res.offSkipped + ' Off left out' : '') +
      (res.overflow ? ', ' + res.overflow + ' without a free CC (> 127)' : '') +
      (res.cleared ? ', ' + res.cleared + ' switched Off' : ''), res.overflow > 0);
  }

  /*
   * CC usage as seen by the Push setup: chanOf gives the channel a target's Push will send on, taken tells
   * whether ch:cc is used elsewhere. The targets' own Push CCs do not count, they get overwritten.
   */
  function pushUsage(t) {
    const o = bulkState.push;
    const own = new Set(t.map(x => x.p + '/' + x.e));
    const uses = M.collectCCUses(S.scene, S.settings);
    const extra = new Set();
    const chanOf = x => {
      const page = S.scene.pages[x.p], enc = page.encoders[x.e];
      return M.effectiveChannel(page, o.copyChannel ? M.getAction(enc, 'd1') : enc.push_action, S.settings);
    };
    const taken = (ch, cc) => extra.has(ch + ':' + cc)
      || (uses.get(ch + ':' + cc) || []).some(u => !(u.role === 'push' && own.has(u.p + '/' + u.e)));
    return { chanOf, taken, mark: (ch, cc) => extra.add(ch + ':' + cc) };
  }
  /* Lowest CC (from 1) that is free on every channel the Push actions in scope will send on. */
  function firstFreePushCC() {
    const t = targets();
    const u = pushUsage(t);
    const chans = new Set(t.map(u.chanOf));
    for (let cc = 1; cc <= 127; cc++) if (![...chans].some(ch => u.taken(ch, cc))) return cc;
    return 1;
  }

  function bulkPush() {
    const o = bulkState.push;
    if (o.startAuto) o.start = firstFreePushCC();
    const hintText = v => o.source === 'offset'
      ? (() => {
        // Example base chosen so that negative offsets give a valid result too.
        const base = v < 0 ? Math.min(127, 1 - v) : 3, res = base + v;
        return 'Push CC = Dest 1 CC ' + (v < 0 ? '− ' + -v : '+ ' + v) + ', e.g. Dest 1 CC ' + base + ' → Push CC '
          + (res >= 0 && res <= 127 ? res : res + ' (out of range, skipped)') + '. Encoders without a Dest 1 CC or outside 0–127 are skipped.';
      })()
      : 'Push CCs ' + v + ', ' + (v + 1) + ', ' + (v + 2) + ' … in the order chosen under Scope.';
    const hint = fieldHint(hintText(o.source === 'offset' ? o.offset : o.start));
    const live = () => e => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v)) hint.textContent = hintText(v); };
    return el('fieldset', null, el('legend', null, 'Set up Push as CC'),
      row('CC number', selectEl({ 0: { label: 'Dest 1 CC + offset', sure: true }, 1: { label: 'Sequential from', sure: true } },
        o.source === 'offset' ? 0 : 1, v => { o.source = v ? 'seq' : 'offset'; render(); })),
      o.source === 'offset'
        ? row('Offset', numEl(o.offset, v => { o.offset = v; }, { min: -127, max: 127, class: 'w-num', oninput: live() }))
        : rowFit('Start CC', [
          numEl(o.start, v => { o.start = v; o.startAuto = false; render(); }, { min: 0, max: 127, class: 'w-num', oninput: live() }),
          o.startAuto ? el('span', { class: 'hint' }, 'first free')
            : actBtn('First free', () => { o.startAuto = true; render(); }, { title: 'Use the lowest CC that is free on the channels in scope' })]),
      hint,
      row('Behavior', selectEl(M.PUSH_MODES, o.mode, v => { o.mode = v; })),
      row('P.Val', numEl(o.pval, v => { o.pval = v; }, { min: 0, max: 127, class: 'w-num' }), 'Value sent on press'),
      row('R.Val', numEl(o.rval, v => { o.rval = v; }, { min: 0, max: 127, class: 'w-num' }), 'Value sent on release'),
      rowChecks('Options', [
        o.source === 'seq' ? checkEl('Skip used CCs', o.skipUsed, v => { o.skipUsed = v; }, 'Skips CCs that are already used outside the scope on the channel the Push sends on') : null,
        checkEl('Channel from Dest 1', o.copyChannel, v => { o.copyChannel = v; render(); }),
        checkEl('Activate Off targets', o.setTypeIfOff, v => { o.setTypeIfOff = v; }, 'Changes Push type Off to CC. Unchecked, Off pushes get their CC number and values but stay Off.'),
        checkEl('Keep navigation and other functions', o.keepOther, v => { o.keepOther = v; }, 'Only Push actions that are Off or already CC are changed; Navigation, Set to Default, Script etc. stay as they are.')]),
      btnRow(actBtn('Apply', runPush, { class: 'btn primary' })));
  }
  function runPush() {
    const o = bulkState.push;
    let n = 0, skipped = 0, kept = 0, leftOff = 0, jumped = 0, cc = o.start;
    const tgts = targets();
    const usage = pushUsage(tgts);
    commit(() => {
      for (const t of tgts) {
        const enc = S.scene.pages[t.p].encoders[t.e];
        const d1 = M.getAction(enc, 'd1');
        const pa = enc.push_action;
        if (o.keepOther && pa.type !== 0 && !M.isCC('push', pa)) { kept++; continue; }
        let num;
        if (o.source === 'offset') {
          if (!M.isCC('d1', d1)) { skipped++; continue; }
          num = M.ccOf('d1', d1) + o.offset;
        } else {
          if (o.skipUsed) {
            const ch = usage.chanOf(t);
            while (cc <= 127 && usage.taken(ch, cc)) { cc++; jumped++; }
            if (cc <= 127) usage.mark(ch, cc);
          }
          num = cc++;
        }
        if (num < 0 || num > 127) { skipped++; continue; }
        if (pa.type !== 0 || o.setTypeIfOff) pa.type = 2;
        else leftOff++;
        pa.nr1 = num; pa.mode = o.mode; pa.lower = o.pval; pa.upper = o.rval;
        if (o.copyChannel) pa.channel = d1.channel;
        n++;
      }
    });
    toast(n + ' Push actions set' + (leftOff ? ' (' + leftOff + ' left Off)' : '') + (kept ? ', ' + kept + ' kept (navigation or other function)' : '') +
      (jumped ? ', ' + jumped + ' used CC(s) skipped' : '') + (skipped ? ', ' + skipped + ' skipped' : ''), skipped > 0);
  }

  function bulkField() {
    const o = bulkState.field;
    const rOpts = { 0: { label: 'Encoder', sure: true }, 1: { label: 'Dest 1', sure: true }, 2: { label: 'Dest 2', sure: true }, 3: { label: 'Push', sure: true } };
    const rKeys = ['enc', 'd1', 'd2', 'push'];
    const keys = FIELD_KEYS[o.role];
    if (!keys.includes(o.key)) o.key = keys[0];
    const defs = fieldDefs(o.role);
    const kOpts = {};
    keys.forEach((k, i) => { kOpts[i] = { label: defs[k] ? defs[k].label : k, sure: true }; });
    const def = defs[o.key];
    let valCtl;
    if (o.role === 'enc' && o.key === 'color') valCtl = colorEl(o.value, v => { o.value = v; });
    else if (def && def.kind === 'select') {
      if (!(o.value in def.options)) o.value = Number(Object.keys(def.options)[0]);
      valCtl = selectEl(def.options, o.value, v => { o.value = v; });
    } else valCtl = numEl(o.value, v => { o.value = v; }, { class: 'w-num', min: def && def.min, max: def && def.max });
    return el('fieldset', null, el('legend', null, 'Set field'),
      row('Section', selectEl(rOpts, rKeys.indexOf(o.role), v => { o.role = rKeys[v]; render(); })),
      row('Field', selectEl(kOpts, keys.indexOf(o.key), v => { o.key = keys[v]; render(); })),
      row('Value', valCtl),
      btnRow(actBtn('Set', runField, { class: 'btn primary' })));
  }
  /* Field definitions (label, kind, options) per key for a bulk section, taken from the encoder editor's fields. */
  function fieldDefs(role) {
    if (role === 'enc') return { color: { label: 'Color', kind: 'color' } };
    const sample = { type: role === 'push' ? 2 : 3 };
    const out = {};
    M.actionFields(role, sample, S.scene.pages).forEach(f => { out[f.key] = f; });
    return out;
  }
  function runField() {
    const o = bulkState.field;
    let n = 0;
    commit(() => {
      for (const t of targets()) {
        const enc = S.scene.pages[t.p].encoders[t.e];
        const obj = o.role === 'enc' ? enc : M.getAction(enc, o.role);
        if (obj && o.key in obj) { obj[o.key] = o.value; n++; }
      }
    });
    const def = fieldDefs(o.role)[o.key];
    const shown = def && def.kind === 'select' && def.options[o.value] ? def.options[o.value].label : o.value;
    toast((def ? def.label : o.key) + ' = ' + shown + ' on ' + n + ' encoders');
  }

  function bulkName() {
    const o = bulkState.name;
    return el('fieldset', null, el('legend', null, 'Assign names'),
      row('Pattern', textEl(o.pattern, v => { o.pattern = v; }), 'Placeholders: {n} running number, {cc} CC of Dest 1, {e} encoder number, {p} page number. Max. 4 characters.'),
      fieldHint('Placeholders: {n} running number, {cc} CC of Dest 1, {e} encoder, {p} Page. Max. 4 characters.'),
      rowFit('Start {n}', [numEl(o.start, v => { o.start = v; }, { class: 'w-num' }),
        S.bulk.scope === 'pages' ? checkEl('Restart on every Page', o.perPage, v => { o.perPage = v; }, 'Restart {n} at the start value on every Page') : null]),
      row('Target', selectEl({ 0: { label: 'Name + Abbr', sure: true }, 1: { label: 'Name only', sure: true }, 2: { label: 'Abbr only', sure: true } },
        ['both', 'name', 'abbr'].indexOf(o.target), v => { o.target = ['both', 'name', 'abbr'][v]; })),
      btnRow(actBtn('Rename', runName, { class: 'btn primary' }),
        actBtn('Reset names', () => clearNames(targets(), o.target), { title: 'Reset the names of the encoders in scope to E1 … E16 by position (Target applies)' })));
  }
  function runName() {
    const o = bulkState.name;
    let n = o.start, cut = 0, page = null;
    commit(() => {
      for (const t of targets()) {
        if (o.perPage && S.bulk.scope === 'pages' && t.p !== page) n = o.start;
        page = t.p;
        const enc = S.scene.pages[t.p].encoders[t.e];
        let s = o.pattern.replace(/\{n\}/g, n).replace(/\{cc\}/g, M.ccOf('d1', enc.turn_actions[0]))
          .replace(/\{e\}/g, t.e + 1).replace(/\{p\}/g, t.p + 1);
        if (s.length > 4) { cut++; s = s.slice(0, 4); }
        if (o.target !== 'abbr') enc.name = s;
        if (o.target !== 'name') enc.abbr = s;
        n++;
      }
    });
    toast('Names assigned' + (cut ? ', ' + cut + ' truncated to 4 characters' : ''), cut > 0);
  }

  function bulkColor() {
    const o = bulkState.color;
    return el('fieldset', null, el('legend', null, 'Color'),
      row('Mode', selectEl({ 0: { label: 'Fixed', sure: true }, 1: { label: 'Gradient', sure: true } }, o.mode === 'fixed' ? 0 : 1,
        v => { o.mode = v ? 'grad' : 'fixed'; render(); })),
      row(o.mode === 'fixed' ? 'Color' : 'From', colorEl(o.a, v => { o.a = v; render(); })),
      o.mode === 'grad' ? row('To', colorEl(o.b, v => { o.b = v; render(); })) : null,
      o.mode === 'grad' && S.bulk.scope === 'pages' ? rowChecks('', [checkEl('Gradient per Page', o.perPage, v => { o.perPage = v; },
        'On: the gradient runs on every Page from start to end. Off: one gradient across all Pages of the range.')]) : null,
      btnRow(actBtn('Apply color', runColor, { class: 'btn primary' }),
        actBtn('All white', () => setWhite(targets()), { title: 'Set the encoders in scope to white (color ' + M.WHITE + ')' })));
  }
  function runColor() {
    const o = bulkState.color;
    const t = targets();
    // Groups that each get the whole gradient: one per Page, or all targets together.
    const groups = o.perPage && S.bulk.scope === 'pages'
      ? [...new Set(t.map(x => x.p))].map(p => t.filter(x => x.p === p)) : [t];
    commit(() => {
      groups.forEach(g => g.forEach((x, k) => {
        const v = o.mode === 'fixed' || g.length < 2 ? o.a : Math.round(o.a + (o.b - o.a) * k / (g.length - 1));
        S.scene.pages[x.p].encoders[x.e].color = Math.max(0, Math.min(M.PALETTE.length - 1, v));
      }));
    }, 'Colors set');
  }

  /* Pages a navigation template is written to: the Page range, otherwise the current Page. */
  // ---------- Pages tab: page-level actions with their own Page scope ----------
  function renderPagesTab() {
    const pane = $('#side-pages');
    const o = S.pscope;
    const pageNums = {};
    for (let i = 1; i <= S.scene.pages.length; i++) pageNums[i] = { label: String(i), sure: true };
    const pages = navPages();
    const scope = el('fieldset', null, el('legend', null, 'Scope'),
      rowFit('Applies to', [selectEl({ 0: { label: 'Current Page', sure: true }, 1: { label: 'Page range', sure: true } },
        o.mode === 'range' ? 1 : 0, v => { o.mode = v ? 'range' : 'page'; render(); }),
        o.mode === 'range' ? selectEl(pageNums, o.from, v => { o.from = v; render(); }, { 'aria-label': 'From Page', class: 'w-page' }) : null,
        o.mode === 'range' ? el('span', { class: 'hint' }, 'to') : null,
        o.mode === 'range' ? selectEl(pageNums, o.to, v => { o.to = v; render(); }, { 'aria-label': 'To Page', class: 'w-page' }) : null]),
      el('p', { class: 'muted' }, 'Current: ' + pagesText(pages)));
    pane.replaceChildren(scope, bulkLibrary(pageNums), bulkNav(), bulkPage(pageNums));
  }
  /* "Page 3 (T3)" or "Pages 1–4 (MIX1 … BLUE)". */
  function pagesText(pages) {
    const title = p => S.scene.pages[p].title || 'P' + (p + 1);
    return pages.length === 1 ? 'Page ' + (pages[0] + 1) + ' (' + title(pages[0]) + ')'
      : 'Pages ' + (pages[0] + 1) + '–' + (pages[pages.length - 1] + 1) + ' (' + title(pages[0]) + ' … ' + title(pages[pages.length - 1]) + ')';
  }
  /* Pages the Pages tab works on: the Page range, otherwise the current Page. */
  function navPages() {
    const b = S.pscope;
    if (b.mode !== 'range') return [S.page];
    const from = Math.max(1, Math.min(b.from, b.to)), to = Math.min(S.scene.pages.length, Math.max(b.from, b.to));
    const out = [];
    for (let p = from - 1; p < to; p++) out.push(p);
    return out;
  }
  function navTemplates() { return [M.NAV_DEFAULT, ...S.nav.list]; }
  function bulkNav() {
    const all = navTemplates();
    if (S.nav.sel >= all.length) S.nav.sel = 0;
    const tpl = all[S.nav.sel];
    const opts = {};
    all.forEach((t, i) => { opts[i] = { label: t.name, sure: true }; });
    const pages = navPages();
    return el('fieldset', null, el('legend', null, 'Navigation'),
      rowFit('Template', [selectEl(opts, S.nav.sel, v => { S.nav.sel = v; render(); }),
        tpl.builtin ? null : iconBtn('trash', 'Delete the template "' + tpl.name + '"', { class: 'ghost danger', onclick: e => { e.preventDefault(); navDelete(); } })]),
      el('p', { class: 'muted' }, 'Push: ' + M.navTemplateText(tpl) + '. Targets are relative to each Page and wrap around the scene\'s 12 Pages (P1 ← = P12, P1 ↑ = P9).'),
      el('p', { class: 'muted' }, 'Writes to ' + pagesText(pages) + '. Other encoders and Dest 1/2 stay unchanged.'),
      btnRow(actBtn('Apply', () => runNav(tpl, pages), { class: 'btn primary' }),
        actBtn('Save Page ' + (S.page + 1) + ' as template', navFromCurrent, { title: 'Store the Navigation pushes of Page ' + (S.page + 1) + ' as a template' })),
      el('p', { class: 'muted' }, S.nav.inFolder
        ? 'Own templates are stored in ' + NAV_PATH + ' in the scene folder.'
        : 'Own templates are stored in this browser. With a scene folder open, they are also kept in ' + NAV_PATH + ' there.'));
  }
  function runNav(tpl, pages) {
    let res;
    commit(() => { res = M.applyNav(S.scene, pages, tpl); });
    toast('Navigation set: ' + res.pushes + ' pushes on ' + pages.length + (pages.length === 1 ? ' Page' : ' Pages')
      + (res.replaced ? ', ' + res.replaced + ' other push functions replaced' : ''), res.replaced > 0);
  }
  async function navFromCurrent() {
    const draft = M.navFromPage(S.scene, S.page, '');
    if (!draft) return toast('Page ' + (S.page + 1) + ' has no Navigation pushes', true);
    const name = ((await askText('Template name (' + M.navTemplateText(draft) + '):', curPage().title || 'Navigation')) || '').trim();
    if (!name) return;
    draft.name = name;
    const i = S.nav.list.findIndex(t => t.name === name);
    if (i >= 0) {
      if (!(await askConfirm('Replace the template "' + name + '"?', 'Replace'))) return;
      S.nav.list[i] = draft;
      S.nav.sel = i + 1;
    } else {
      S.nav.list.push(draft);
      S.nav.sel = S.nav.list.length;
    }
    await saveNav();
    render();
    toast('Template "' + name + '" saved');
  }
  async function navDelete() {
    const t = S.nav.list[S.nav.sel - 1];
    if (!t || !(await askConfirm('Delete the template "' + t.name + '"?', 'Delete'))) return;
    S.nav.list.splice(S.nav.sel - 1, 1);
    S.nav.sel = 0;
    await saveNav();
    render();
  }

  function bulkPage(pageNums) {
    const o = bulkState.page;
    return el('fieldset', null, el('legend', null, 'Copy / swap Page'),
      rowFit('Target page', [selectEl(pageNums, o.target, v => { o.target = v; }, { class: 'w-page' }),
        checkEl('With settings', o.withSettings, v => { o.withSettings = v; render(); }, 'Also copy or swap the Page name, channel and output')]),
      rowFit('Nav on swap', [navModeEl()], NAV_MODE_HINT),
      btnRow(actBtn('Copy Page ' + (S.page + 1) + ' to target', () => runPage(false)), actBtn('Swap', () => runPage(true))));
  }
  function runPage(swap) {
    const o = bulkState.page;
    const ti = o.target - 1;
    if (ti === S.page) return toast('Target is the current Page', true);
    if (swap) swapPages(S.page, ti, o.withSettings);
    else copyPage(S.page, ti, o.withSettings);
  }

  /* Pages saved to the library: the Page range, otherwise the current Page. */
  function libSourcePages() { return navPages(); }
  function bulkLibrary(pageNums) {
    const o = S.plib;
    if (o.sel >= o.entries.length) o.sel = 0;
    const src = libSourcePages();
    const srcText = pagesText(src);
    const opts = {};
    o.entries.forEach((x, i) => {
      // The number of Pages is shown only for entries with more than one Page.
      const n = x.entry.pages.length;
      opts[i] = { label: x.entry.name + (n > 1 ? ' · ' + n + ' Pages' : ''), sure: true };
    });
    const nodes = [el('legend', null, 'Page library'),
      el('p', { class: 'muted' }, 'Copies Pages between scenes: save them here, open another scene, insert them.'),
      el('div', { class: 'btnrow top' }, actBtn('Save ' + srcText + ' to library', () => libSave(src)))];
    if (o.entries.length) {
      nodes.push(
        rowFit('Entry', [selectEl(opts, o.sel, v => { o.sel = v; render(); }),
          iconBtn('copy', 'Clone this entry under a new name', { class: 'ghost', onclick: e => { e.preventDefault(); libClone(); } }),
          iconBtn('trash', 'Delete this entry from the library', { class: 'ghost danger', onclick: e => { e.preventDefault(); libDelete(); } })]),
        rowFit('Insert at Page', [selectEl(pageNums, o.at, v => { o.at = v; render(); }, { class: 'w-page' }),
          el('button', { class: 'btn primary', onclick: e => { e.preventDefault(); libInsert(); } }, 'Insert')]));
    } else nodes.push(el('p', { class: 'muted' }, 'The library is empty.'));
    nodes.push(el('p', { class: 'muted' }, o.inFolder
      ? 'Entries are files in ' + PAGES_PATH + ' in the scene folder.'
      : 'Entries are stored in this browser. With a scene folder open, they are moved to ' + PAGES_PATH + ' there.'));
    return el('fieldset', null, ...nodes);
  }
  async function libSave(pages) {
    const titles = pages.map(p => S.scene.pages[p].title).filter(Boolean);
    const name = ((await askText('Name for ' + pages.length + (pages.length === 1 ? ' Page' : ' Pages') + ':',
      (S.scene.title ? S.scene.title + ' ' : '') + (titles[0] || 'P' + (pages[0] + 1)))) || '').trim();
    if (!name) return;
    const entry = M.pagesToEntry(S.scene, pages[0], pages.length, name);
    if (await libStore(entry)) toast('"' + name + '" saved (' + pages.length + (pages.length === 1 ? ' Page)' : ' Pages)'));
  }
  /* Stores an entry in the library (file in the scene folder or browser storage) and selects it. Returns true on success. */
  async function libStore(entry) {
    const file = pageFileName(entry.name);
    const i = S.plib.entries.findIndex(x => x.file.toLowerCase() === file.toLowerCase());
    if (i >= 0 && !(await askConfirm('"' + S.plib.entries[i].entry.name + '" already exists. Replace it?', 'Replace'))) return false;
    if (S.plib.inFolder) {
      try { await L().writeFileAt(S.lib.dir, PAGES_DIR, file, JSON.stringify(entry, null, 2)); }
      catch (e) { toast('Could not write ' + PAGES_PATH + '/' + file + ': ' + e.message, true); return false; }
    }
    if (i >= 0) S.plib.entries[i] = { file, entry }; else S.plib.entries.push({ file, entry });
    S.plib.entries.sort((a, b) => a.file.localeCompare(b.file, undefined, { sensitivity: 'base' }));
    if (!S.plib.inFolder && !savePagesLocal()) return false;
    S.plib.sel = S.plib.entries.findIndex(x => x.file === file);
    render();
    return true;
  }
  async function libClone() {
    const x = S.plib.entries[S.plib.sel];
    if (!x) return;
    const name = ((await askText('Name for the copy of "' + x.entry.name + '":', x.entry.name + ' copy')) || '').trim();
    if (!name) return;
    if (pageFileName(name).toLowerCase() === x.file.toLowerCase()) return toast('Choose a different name', true);
    const entry = M.deepClone(x.entry);
    entry.name = name;
    if (await libStore(entry)) toast('"' + x.entry.name + '" cloned as "' + name + '"');
  }
  async function libInsert() {
    const x = S.plib.entries[S.plib.sel];
    if (!x) return;
    const at = S.plib.at - 1, n = x.entry.pages.length;
    if (at + n > S.scene.pages.length) {
      return toast('"' + x.entry.name + '" has ' + n + ' Pages and does not fit from Page ' + (at + 1) + '. Last possible start: Page ' + (S.scene.pages.length - n + 1) + '.', true);
    }
    const range = n === 1 ? 'Page ' + (at + 1) : 'Pages ' + (at + 1) + '–' + (at + n);
    if (!(await askConfirm('Overwrite ' + range + ' with "' + x.entry.name + '"?', 'Overwrite'))) return;
    let res;
    commit(() => { res = M.insertPages(S.scene, x.entry, at); });
    S.page = at;
    S.sel = new Set();
    render();
    toast('"' + x.entry.name + '" inserted at ' + range
      + (res.navMoved ? ', ' + res.navMoved + ' Navigation targets moved by ' + (at - x.entry.start > 0 ? '+' : '') + (at - x.entry.start) : '')
      + (res.scripts ? '. ' + res.scripts + ' Script actions use this scene\'s script' : ''), res.scripts > 0);
  }
  async function libDelete() {
    const x = S.plib.entries[S.plib.sel];
    if (!x || !(await askConfirm('Delete "' + x.entry.name + '" from the library?' + (S.plib.inFolder ? ' The file ' + PAGES_PATH + '/' + x.file + ' is removed.' : ''), 'Delete'))) return;
    if (S.plib.inFolder) {
      try { await L().removeFileAt(S.lib.dir, PAGES_DIR, x.file); }
      catch (e) { return toast('Could not delete ' + x.file + ': ' + e.message, true); }
    }
    S.plib.entries.splice(S.plib.sel, 1);
    S.plib.sel = 0;
    if (!S.plib.inFolder) savePagesLocal();
    render();
  }

  /*
   * Swaps two pages, with settings as whole pages, otherwise only their encoders.
   * Page navigation pushes (type 6, nr2 = page index) depend on S.navMode:
   *   'follow': they move with their page; with settings, pushes leading to one of the two pages get its new number.
   *   'stay':   they are pinned to their page position. A push arriving at a pinned position is overwritten,
   *             a Nav push arriving at a free position is turned off.
   * The current page follows the moved page.
   */
  function swapPages(a, b, withSettings) {
    const isNav = x => !!x && x.type === 6;
    const pages0 = S.scene.pages;
    const pinned = { [a]: pages0[a].encoders.map(enc => isNav(enc.push_action) ? enc.push_action : null),
                     [b]: pages0[b].encoders.map(enc => isNav(enc.push_action) ? enc.push_action : null) };
    let kept = 0, overwritten = 0, cleared = 0, renumbered = 0;
    if (S.navMode !== 'stay' && withSettings) {
      pages0.forEach(p => p.encoders.forEach(enc => { if (isNav(enc.push_action) && [a, b].includes(enc.push_action.nr2)) renumbered++; }));
    }
    if (S.navMode === 'stay') {
      // Each page's pushes arrive at the other page's positions.
      [[a, b], [b, a]].forEach(([to, from]) => pages0[from].encoders.forEach((enc, e) => {
        const arriving = enc.push_action;
        if (pinned[to][e]) {
          kept++;
          if (arriving && arriving.type !== 0 && !isNav(arriving)) overwritten++;
        } else if (isNav(arriving)) cleared++;
      }));
    }
    commit(() => {
      const pages = S.scene.pages;
      if (withSettings) [pages[a], pages[b]] = [pages[b], pages[a]];
      else [pages[a].encoders, pages[b].encoders] = [pages[b].encoders, pages[a].encoders];
      if (S.navMode === 'stay') {
        [a, b].forEach(idx => pages[idx].encoders.forEach((enc, e) => {
          if (pinned[idx][e]) enc.push_action = pinned[idx][e];
          else if (isNav(enc.push_action)) enc.push_action = Object.assign({}, enc.push_action, { type: 0 });
        }));
      } else if (withSettings) {
        pages.forEach(p => p.encoders.forEach(enc => {
          const pa = enc.push_action;
          if (!isNav(pa)) return;
          if (pa.nr2 === a) pa.nr2 = b;
          else if (pa.nr2 === b) pa.nr2 = a;
        }));
      }
    }, 'Pages ' + (a + 1) + ' and ' + (b + 1) + ' swapped'
      + (kept ? ', ' + kept + ' Nav push(es) kept in place' : '')
      + (overwritten ? ', ' + overwritten + ' push(es) overwritten' : '')
      + (cleared ? ', ' + cleared + ' Nav push(es) turned off' : '')
      + (renumbered ? ', ' + renumbered + ' Nav target(s) renumbered' : ''));
    if (S.page === a) S.page = b;
    else if (S.page === b) S.page = a;
    S.sel = new Set(); S.anchor = null;
    render();
  }

  /* Copies page a onto page b (encoders, with settings also name, channel and output). */
  function copyPage(a, b, withSettings) {
    commit(() => {
      const src = S.scene.pages[a], dst = S.scene.pages[b];
      dst.encoders = M.deepClone(src.encoders);
      if (withSettings) Object.keys(src).forEach(k => { if (k !== 'encoders') dst[k] = M.deepClone(src[k]); });
    }, 'Page ' + (a + 1) + ' copied to Page ' + (b + 1));
  }

  // ---------- clipboard ----------
  const PASTE_PARTS = [['name', 'Name'], ['abbr', 'Abbr'], ['color', 'Color'], ['d1', 'Dest 1'], ['d2', 'Dest 2'], ['push', 'Push']];

  /* Applies the parts of src chosen in S.pasteParts to dst. With every part chosen, dst becomes a full copy of src. */
  function pasteInto(dst, src) {
    const pp = S.pasteParts;
    if (PASTE_PARTS.every(([k]) => pp[k])) return M.deepClone(src);
    const out = M.deepClone(dst);
    ['name', 'abbr', 'color'].forEach(k => { if (pp[k]) out[k] = src[k]; });
    if (pp.push) out.push_action = M.deepClone(src.push_action);
    if (pp.d1 || pp.d2) {
      out.turn_actions = (out.turn_actions || []).slice();
      if (pp.d1) out.turn_actions[0] = M.deepClone((src.turn_actions || [])[0]);
      if (pp.d2) out.turn_actions[1] = M.deepClone((src.turn_actions || [])[1]);
    }
    return out;
  }

  function copySel() {
    const sel = selected();
    if (!sel.length) return toast('Nothing selected', true);
    S.clip = sel.map(i => M.deepClone(curPage().encoders[i]));
    toast(S.clip.length + ' encoder(s) copied');
    renderGrid();
  }
  function pasteSel() {
    if (!S.clip) return toast('Clipboard is empty', true);
    const sel = selected();
    if (!sel.length) return toast('Select the encoder to paste into first', true);
    const parts = PASTE_PARTS.filter(([k]) => S.pasteParts[k]).map(([, label]) => label);
    if (!parts.length) return toast('Choose at least one part to paste', true);
    const partial = parts.length < PASTE_PARTS.length;
    const one = S.clip.length === 1;
    let dest;
    if (one || sel.length === S.clip.length) {
      // One copied encoder fills every selected encoder; same count pastes one to one.
      dest = sel;
    } else {
      // Otherwise paste consecutively, starting at the encoder clicked last.
      const start = S.anchor !== null && S.sel.has(S.anchor) ? S.anchor : sel[0];
      dest = S.clip.map((_, k) => start + k).filter(i => i < curPage().encoders.length);
    }
    const cut = one ? 0 : S.clip.length - dest.length;
    const encs = curPage().encoders;
    commit(() => { dest.forEach((d, k) => { encs[d] = pasteInto(encs[d], S.clip[one ? 0 : k]); }); },
      dest.length + ' encoder(s) pasted' + (partial ? ' (' + parts.join(', ') + ')' : '') + (cut ? ', ' + cut + ' did not fit on the page' : ''));
    S.sel = new Set(dest); render();
  }

  // ---------- overview ----------
  function renderOverview() {
    const pane = $('#tab-overview');
    const o = S.ovOpts;
    const uses = M.collectCCUses(S.scene, S.settings, o);
    const chk = (k, label) => el('label', { class: 'chk' }, el('input', { type: 'checkbox', checked: o[k], onchange: e => { o[k] = e.target.checked; render(); } }), label);
    const opts = el('div', { class: 'ovopts' }, chk('d1', 'Dest 1'), chk('d2', 'Dest 2'), chk('push', 'Push'), chk('lsb', 'Count CC14 LSB'),
      el('span', { class: 'muted' }, 'Covers CC types (CC Abs/Rel/CC14, Push CC) across all Pages, using the effective channel (Page resolved). Outputs are not distinguished.'));

    const head = el('tr', null, el('th', null, 'Channel'), el('th', null, 'used'), el('th', null, 'multi'),
      el('th', { class: 'mxhead' }, el('div', { class: 'mxscale' }, [0, 16, 32, 48, 64, 80, 96, 112].map(n => el('span', null, n)))));
    const rows = [];
    for (let ch = 1; ch <= 16; ch++) {
      let used = 0, multi = 0;
      const cells = [];
      for (let cc = 0; cc < 128; cc++) {
        const list = uses.get(ch + ':' + cc);
        const n = list ? M.distinctOwners(list) : 0;
        if (n) used++;
        if (n > 1) multi++;
        cells.push(el('span', { class: 'mx' + (n > 1 ? ' multi' : n ? ' used' : ''), title: 'Ch' + ch + ' CC ' + cc + (list ? '\n' + list.map(usageText).join('\n') : ' free') }));
      }
      rows.push(el('tr', { class: 'mxrow' + (S.ovChannel === ch ? ' active' : '') + (used ? '' : ' empty'), onclick: () => { S.ovChannel = ch; render(); } },
        el('td', null, ch), el('td', null, used || ''), el('td', { class: multi ? 'warn' : '' }, multi || ''), el('td', null, el('div', { class: 'mxcells' }, cells))));
    }
    const table = el('table', { class: 'matrix' }, el('thead', null, head), el('tbody', null, rows));

    if (S.ovChannel === null) {
      for (let ch = 1; ch <= 16; ch++) if ([...uses.keys()].some(k => k.startsWith(ch + ':'))) { S.ovChannel = ch; break; }
      if (S.ovChannel === null) S.ovChannel = 1;
    }
    pane.replaceChildren(el('h2', null, 'CC usage per channel'), opts, table, renderChannelDetail(S.ovChannel, uses));
  }

  function renderChannelDetail(ch, uses) {
    const free = [];
    const cells = [];
    for (let cc = 0; cc < 128; cc++) {
      const list = uses.get(ch + ':' + cc) || [];
      const n = M.distinctOwners(list);
      if (!n) free.push(cc);
      cells.push(el('div', { class: 'ccell' + (n > 1 ? ' multi' : n ? ' used' : ''), title: list.map(usageText).join('\n') || 'free' },
        el('div', { class: 'ccnum' }, cc),
        list.slice(0, 3).map(u => el('a', {
          class: 'ccuse', href: '#',
          onclick: e => { e.preventDefault(); S.tab = 'pages'; S.page = u.p; S.sel = new Set([u.e]); S.anchor = u.e; S.side = 'edit'; render(); },
        }, 'P' + (u.p + 1) + '.' + (u.e + 1) + ' ' + (S.scene.pages[u.p].encoders[u.e].abbr || '') + (u.role === 'push' ? ' P' : u.role === 'd2' ? ' D2' : '') + (u.part === 'LSB' ? ' L' : ''))),
        list.length > 3 ? el('div', { class: 'muted' }, '+' + (list.length - 3)) : null));
    }
    const freeTxt = M.rangesText(free);
    return el('div', { class: 'chdetail' },
      el('h3', null, 'Channel ' + ch),
      el('div', { class: 'cclegend' },
        el('span', null, el('code', null, 'P1.6 DELY P'), ' = Page 1, Encoder 6, abbr DELY, sent via …'),
        el('span', null, el('code', null, '(none)'), ' Turn'),
        el('span', null, el('code', null, 'P'), ' Push'),
        el('span', null, el('code', null, 'D2'), ' Destination 2'),
        el('span', null, el('code', null, 'L'), ' CC14 LSB'),
        el('span', null, el('i', { class: 'lg used' }), 'single'),
        el('span', null, el('i', { class: 'lg multi' }), 'multiple'),
        el('span', null, el('i', { class: 'lg' }), 'free')),
      el('div', { class: 'freebox' }, el('b', null, 'Free (' + free.length + '): '), el('span', { class: 'freelist' }, freeTxt || 'none'),
        el('button', { class: 'btn small', onclick: () => { navigator.clipboard && navigator.clipboard.writeText(freeTxt).then(() => toast('Copied')); } }, 'Copy')),
      el('div', { class: 'ccgrid' }, cells));
  }

  // ---------- scene tab ----------
  function renderScene() {
    const s = S.scene;
    const pane = $('#tab-scene');
    const known = ['title', 'icon', 'color', 'pages', 'code'];
    const general = el('fieldset', null, el('legend', null, 'Scene'),
      row('Name', textEl(s.title, v => commit(() => { s.title = v.slice(0, 7); }), { maxlength: 7, class: 'w-name' })),
      row('Color', colorEl(s.color, v => commit(() => { s.color = v; }))),
    );
    const raw = el('fieldset', null, el('legend', null, 'Other scene fields (raw values)'),
      el('p', { class: 'muted' }, 'Meaning inferred from field names. The value encoding is partly undocumented.'),
      extraKeys(s, known));

    const icon = el('fieldset', null, el('legend', null, 'Icon (16×16)'), iconEditor(s));
    pane.replaceChildren(el('div', { class: 'scenecols' }, el('div', null, general, icon, scriptSection(s)), el('div', null, raw)));
  }

  // ---------- scene script (Lua) ----------
  /*
   * A scene carries one Lua script: code.fullScript is the source as written (kept in the file),
   * code.code is what is sent to the E16 (for scripts loaded here: the source without comments,
   * --@assign lines and indentation, see src/lua.js), code.scriptName is shown on the device.
   */
  const LUA = () => window.E16Lua;
  /*
   * The scene came from the E16 without its script (it cannot be read back) and still names one:
   * sending it would erase the script on the device. Derived from the scene, so undo/redo keep it right.
   */
  function scriptLocked() {
    const c = S.scene && S.scene.code;
    return !!(S.source && S.source.scriptMissing && c && c.scriptName && !c.code);
  }
  function scriptSection(s) {
    const c = s.code || {};
    const has = !!(c.code || c.fullScript);
    const missing = scriptLocked();
    const size = LUA().utf8Length(c.code);
    const nAssign = LUA().assigns(c.fullScript).length;
    const fileIn = el('input', { type: 'file', accept: '.e16script,.lua,.txt', hidden: true,
      onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadScriptFile(f); } });
    return el('fieldset', null, el('legend', null, 'Script'),
      // While the script is missing, the name stays as read: clearing it would unlock sending, which erases the slot's script.
      has || c.scriptName ? row('Name', missing ? el('span', null, c.scriptName)
        : textEl(c.scriptName || '', v => commit(() => { s.code.scriptName = cutScriptName(v); }),
          { maxlength: LUA().SCRIPT_NAME_LEN, class: 'w-name' }), 'Script name stored in the scene (up to 18 characters)') : null,
      has ? row('Size', el('span', { class: size > LUA().LIMIT ? 'warn' : null },
        size + ' of ' + LUA().LIMIT + ' bytes sent to the E16' + (c.fullScript ? ' (source: ' + LUA().utf8Length(c.fullScript) + ')' : ''))) : null,
      nAssign ? row('Assignments', el('span', null, nAssign + ' × --@assign'), 'Script parameters for encoders (turn type Script, script ID)') : null,
      missing && !has ? fieldHint('The script "' + c.scriptName + '" cannot be read from the E16. Load it from a file to send this scene, or remove it to send the scene without a script.', true) : null,
      !has && !missing ? el('p', { class: 'muted' }, 'No script. Load a .e16script or .lua file to add one.') : null,
      fileIn,
      btnRow(
        actBtn(has ? 'Replace …' : 'Load from file …', () => fileIn.click(), { title: 'Load a .e16script or .lua file into this scene' }),
        has ? actBtn('View', viewScript) : null,
        has || c.scriptName ? actBtn('Remove', removeScript, { title: 'Remove the script from this scene' }) : null),
      fieldHint('For the upload, comments (including --@assign lines) and indentation are removed; the scene file keeps the full source.'));
  }
  function cutScriptName(v) {
    let n = String(v || '');
    while (LUA().utf8Length(n) > LUA().SCRIPT_NAME_LEN) n = n.slice(0, -1);
    return n;
  }
  function loadScriptFile(file) {
    const r = new FileReader();
    r.onload = () => loadScriptText(String(r.result), file.name);
    r.onerror = () => toast('Could not read ' + file.name, true);
    r.readAsText(file);
  }
  /* Strip a script for the upload and check its size. Returns { code, size, name } or null (after a toast). */
  function prepareScript(source, fileName) {
    const code = LUA().strip(source);
    const size = LUA().utf8Length(code);
    if (!code) { toast(fileName + ': no Lua code found', true); return null; }
    if (size > LUA().LIMIT) {
      toast(fileName + ': ' + size + ' bytes without comments, the E16 takes at most ' + LUA().LIMIT + '.', true);
      return null;
    }
    return { code, size, name: LUA().scriptName(fileName) };
  }
  /* Load a script's source into the scene open in the editor. Returns whether it was loaded. */
  async function loadScriptText(source, fileName) {
    if (!S.scene) { toast('Open a scene first, then load the script into it.', true); return false; }
    const prep = prepareScript(source, fileName);
    if (!prep) return false;
    const old = S.scene.code || {};
    if ((old.code || old.fullScript) && !(await askConfirm('Replace the script "' + (old.scriptName || '?') + '" with ' + fileName + '?', 'Replace'))) return false;
    commit(() => { S.scene.code = Object.assign({}, old, { code: prep.code, fullScript: source, scriptName: prep.name }); },
      'Script "' + prep.name + '" loaded (' + prep.size + ' bytes for the E16)');
    return true;
  }
  async function removeScript() {
    const c = S.scene.code || {};
    const missing = scriptLocked();
    const msg = 'Remove the script "' + (c.scriptName || '') + '" from this scene?'
      + (missing || (S.source && S.source.kind === 'device') ? '\n\nSending the scene to the E16 then erases the script in that slot.' : '');
    if (!(await askConfirm(msg, 'Remove'))) return;
    commit(() => { S.scene.code = { code: '', fullScript: '', scriptName: '' }; }, 'Script removed');
  }
  function viewScript() { viewScriptDialog(S.scene.code || {}); }
  function viewScriptDialog(c, fileName) {
    const views = [['source', 'Source', c.fullScript], ['code', 'Sent to the E16', c.code]].filter(v => v[2]);
    if (!views.length) { toast((fileName || 'The script') + ' is empty or could not be read', true); return; }
    const area = el('textarea', { class: 'diaglog scriptview', readonly: true, spellcheck: 'false' });
    const sel = el('select', { onchange: () => show(sel.value) },
      ...views.map(v => el('option', { value: v[0] }, v[1] + ' (' + LUA().utf8Length(v[2]) + ' bytes)')));
    function show(k) { area.value = (views.find(v => v[0] === k) || views[0])[2]; area.scrollTop = 0; }
    show(views[0][0]);
    const base = (c.scriptName || 'script').replace(/[\\/:*?"<>|]/g, '_');
    showDialog([
      el('h2', null, fileName ? fileName : 'Script "' + (c.scriptName || '') + '"'),
      views.length > 1 ? row('Show', sel) : el('p', { class: 'muted' }, views[0][1]),
      area,
      el('div', { class: 'dlgactions' },
        actBtn('Save as file', () => downloadText(base + (sel.value === 'code' ? '.min.lua' : '.e16script'), area.value))),
    ]);
  }

  function iconEditor(s) {
    if (!Array.isArray(s.icon) || s.icon.length < 32) return el('p', { class: 'muted' }, 'No icon present.');
    let painting = null;
    const grid = el('div', { class: 'icongrid', onmouseleave: () => { if (painting !== null) { painting = null; finish(); } } });
    const work = s.icon.slice();
    function finish() { commit(() => { s.icon = work.slice(); }); }
    // Preview as on the E16's OLED: light on black, one canvas pixel per icon pixel, shown doubled.
    const canvas = el('canvas', { class: 'iconprev', width: 16, height: 16 });
    function drawPreview() {
      const g = canvas.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, 16, 16);
      g.fillStyle = '#fff';
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (M.iconGet(work, x, y)) g.fillRect(x, y, 1, 1);
    }
    const paint = (px, x, y) => { M.iconSet(work, x, y, painting); px.classList.toggle('on', painting); drawPreview(); };
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const px = el('span', { class: 'px' + (M.iconGet(work, x, y) ? ' on' : '') });
      px.addEventListener('mousedown', e => { e.preventDefault(); painting = !M.iconGet(work, x, y); paint(px, x, y); });
      px.addEventListener('mouseenter', () => { if (painting !== null) paint(px, x, y); });
      px.addEventListener('mouseup', () => { if (painting !== null) { painting = null; finish(); } });
      grid.append(px);
    }
    drawPreview();
    const preview = el('figure', { class: 'iconpreview', title: 'The icon as the E16 shows it' },
      canvas, el('figcaption', { class: 'muted' }, 'Preview'));
    const tool = (text, title, fn, label) => el('button', { class: 'btn small', title, 'aria-label': label || title,
      onclick: e => { e.preventDefault(); commit(() => { s.icon = fn(s.icon); }); } }, text);
    return el('div', null, el('div', { class: 'iconwrap' }, grid, preview),
      el('div', { class: 'icontools' },
        el('div', { class: 'inl' },
          tool('Clear', 'Clear all pixels', ic => ic.map(() => 0)),
          tool('Invert', 'Invert all pixels', ic => ic.map(b => (~b) & 255)),
          tool('Center', 'Move the drawing to the middle', M.iconCenter)),
        el('div', { class: 'inl' }, el('span', { class: 'muted icontoollabel' }, 'Shift'),
          ...[['←', 'left', -1, 0], ['→', 'right', 1, 0], ['↑', 'up', 0, -1], ['↓', 'down', 0, 1]].map(([sym, dir, dx, dy]) =>
            tool(sym, 'Shift the icon one pixel ' + dir + ' (pixels wrap around to the other side)', ic => M.iconShift(ic, dx, dy), 'Shift icon ' + dir))),
        el('div', { class: 'inl' }, el('span', { class: 'muted icontoollabel' }, 'Flip'),
          tool('↔', 'Flip left-right', ic => M.iconFlip(ic, true), 'Flip icon left-right'),
          tool('↕', 'Flip top-bottom', ic => M.iconFlip(ic, false), 'Flip icon top-bottom'),
          el('span', { class: 'muted icontoollabel' }, 'Rotate'),
          tool('↺', 'Rotate 90° counterclockwise', ic => M.iconRotate(ic, false), 'Rotate icon counterclockwise'),
          tool('↻', 'Rotate 90° clockwise', ic => M.iconRotate(ic, true), 'Rotate icon clockwise'))));
  }

  // ---------- dialogs ----------
  function showDialog(nodes, ownButtons) {
    $('#dlgBody').replaceChildren(...nodes);
    $('#dlg .dlgfoot').hidden = !!ownButtons; // dialogs with their own buttons hide "Close"
    $('#dlg').showModal();
  }

  // ---------- diagnostic log ----------
  function showDiagLog() {
    const D = window.E16Diag;
    const area = el('textarea', { class: 'diaglog', readonly: true, spellcheck: 'false' });
    const refresh = () => { area.value = D.text(); area.scrollTop = area.scrollHeight; };
    refresh();
    const fileName = () => 'knobox-log-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.txt';
    const copy = async () => {
      refresh();
      try { await navigator.clipboard.writeText(area.value); toast('Log copied'); }
      catch (e) { area.focus(); area.select(); try { document.execCommand('copy'); toast('Log copied'); } catch (e2) { toast('Select the text and copy it by hand.', true); } }
    };
    const share = async () => {
      refresh();
      const text = area.value;
      try {
        const file = typeof File === 'function' ? new File([text], fileName(), { type: 'text/plain' }) : null;
        if (file && navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'knobOx log' });
        else await navigator.share({ title: 'knobOx log', text });
      } catch (e) { if (e.name !== 'AbortError') toast('Sharing failed: ' + e.message, true); }
    };
    const download = () => {
      refresh();
      const a = el('a', { href: URL.createObjectURL(new Blob([area.value], { type: 'text/plain' })), download: fileName() });
      document.body.append(a); a.click(); a.remove();
    };
    showDialog([
      el('h2', null, 'Diagnostic log'),
      el('p', { class: 'muted' }, 'MIDI traffic and errors since the page was loaded. It stays in this browser tab; nothing is sent anywhere. Reproduce the problem, then copy, share or download the log and send it along with your report.'),
      area,
      el('div', { class: 'dlgactions' },
        el('button', { class: 'btn primary', type: 'button', onclick: copy }, 'Copy'),
        navigator.share ? el('button', { class: 'btn', type: 'button', onclick: share }, 'Share …') : null,
        el('button', { class: 'btn', type: 'button', onclick: download }, 'Download'),
        el('button', { class: 'btn', type: 'button', onclick: refresh }, 'Refresh'),
        el('button', { class: 'btn', type: 'button', onclick: () => { D.clear(); refresh(); } }, 'Clear')),
    ]);
  }

  // ---------- help overlay: index on the left, text on the right ----------
  let helpEl = null, helpSpy = null;
  function buildHelp() {
    const H = window.E16Help;
    const nav = el('nav', { class: 'helpnav', 'aria-label': 'Help contents' });
    const body = el('div', { class: 'helpbody', tabindex: '-1' });
    H.sections.forEach(sec => {
      nav.append(el('a', { href: '#help-' + sec.id, 'data-id': sec.id, onclick: e => { e.preventDefault(); helpGo(sec.id); } }, sec.title));
      const art = el('section', { id: 'help-' + sec.id, class: 'helpsec' }, el('h2', null, sec.title));
      const inner = el('div');
      inner.innerHTML = sec.html;  // static text from help.js
      art.append(...inner.childNodes);
      body.append(art);
    });
    // Links between sections ("#help-pages") stay inside the overlay.
    body.addEventListener('click', e => {
      const a = e.target.closest('a[href^="#help-"]');
      if (a) { e.preventDefault(); helpGo(a.getAttribute('href').slice(6)); }
    });
    const close = el('button', { class: 'btn icon', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close help', onclick: closeHelp });
    close.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    const box = el('div', { class: 'helpbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'knobOx help' },
      el('header', { class: 'helphead' }, el('img', { src: 'assets/icon.svg', alt: '', class: 'logo' }),
        el('b', null, 'knobOx help'), el('span', { class: 'muted' }, $('#appVersion') ? $('#appVersion').textContent : ''),
        el('span', { class: 'grow' }),
        el('button', { class: 'btn small', type: 'button', title: 'Show the diagnostic log (MIDI traffic and errors) to copy or share it', onclick: showDiagLog }, 'Diagnostic log'),
        close),
      el('div', { class: 'helpcols' }, nav, body));
    helpEl = el('div', { class: 'helpov', hidden: true, onclick: e => { if (e.target === helpEl) closeHelp(); } }, box);
    document.body.append(helpEl);
    // Highlight the section that is currently at the top of the text.
    helpSpy = () => {
      const top = body.getBoundingClientRect().top + 24;
      let cur = H.sections[0].id;
      body.querySelectorAll('.helpsec').forEach(s => { if (s.getBoundingClientRect().top <= top) cur = s.id.slice(5); });
      markHelpNav(cur);
    };
    body.addEventListener('scroll', helpSpy, { passive: true });
  }
  function helpGo(id) {
    const sec = helpEl.querySelector('#help-' + id);
    if (!sec) return;
    const body = helpEl.querySelector('.helpbody');
    body.scrollTo({ top: sec.offsetTop - body.offsetTop - 8, behavior: 'smooth' });
    markHelpNav(id);
  }
  /* Highlights the index entry of section id and keeps it visible (the index scrolls sideways on phones). */
  function markHelpNav(id) {
    helpEl.querySelectorAll('.helpnav a').forEach(a => {
      const on = a.dataset.id === id;
      if (on && !a.classList.contains('active')) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      a.classList.toggle('active', on);
    });
  }
  /* Opens the help overlay, optionally at a section id from help.js. */
  function openHelp(id) {
    if (!helpEl) buildHelp();
    helpEl.hidden = false;
    document.body.classList.add('noscroll');
    const body = helpEl.querySelector('.helpbody');
    if (id) helpGo(id); else helpSpy();
    body.focus({ preventScroll: true });
  }
  function closeHelp() {
    if (!helpEl || helpEl.hidden) return;
    helpEl.hidden = true;
    document.body.classList.remove('noscroll');
  }

  // ---------- update check ----------
  /*
   * Browsers keep the app files in their HTTP cache (GitHub Pages: 10 minutes plus CDN; a plain local
   * server sends no cache headers, so the browser guesses and may keep old files much longer).
   * Compare the cached copy of every app file with the server's copy and offer a reload when they differ.
   * The revalidating request also refreshes the cache, so a normal reload then gets the new files.
   */
  const APP_FILES = ['src/app.js', 'src/diag.js', 'src/model.js', 'src/sysex.js', 'src/library.js', 'src/help.js', 'src/lua.js', 'src/console.js', 'src/style.css'];
  const UPDATE_RECHECK_MS = 5 * 60 * 1000;
  let lastUpdateCheck = 0;
  async function checkForUpdate() {
    if (!/^https?:$/.test(location.protocol) || $('#updateBar')) return;
    lastUpdateCheck = Date.now();
    const urls = [location.origin + location.pathname, ...APP_FILES.map(p => new URL(p, location.href).href)];
    try {
      const changed = await Promise.all(urls.map(async u => {
        const cached = await (await fetch(u, { cache: 'force-cache' })).text();
        const fresh = await (await fetch(u, { cache: 'no-cache' })).text();
        return cached !== fresh;
      }));
      if (changed.some(Boolean)) showUpdateBar();
    } catch (e) { /* offline: no check */ }
  }
  function showUpdateBar() {
    document.body.append(el('div', { id: 'updateBar', class: 'updatebar', role: 'status' },
      el('span', null, 'A newer version of knobOx is available.'),
      el('button', { class: 'btn primary small', onclick: () => location.reload() }, 'Reload'),
      el('button', { class: 'btn small', 'aria-label': 'Dismiss', onclick: e => e.target.closest('.updatebar').remove() }, '✕')));
  }

  // ---------- wiring ----------
  function wire() {
    const openLbl = $('#fileInput').closest('label');
    openLbl.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#fileInput').click(); } });
    $('#fileInput').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f && await confirmDiscard()) openFile(f); });
    $('#btnLibrary').addEventListener('click', () => showView(S.view === 'library' ? 'editor' : 'library'));
    $('#libPick').addEventListener('click', pickFolder);
    $('#libNew').addEventListener('click', newScene);
    $('#libRefresh').addEventListener('click', refreshFolder);
    $('#libConnect').addEventListener('click', listSlots);
    $('#btnSaveLocal').addEventListener('click', saveLocal);
    $('#btnSaveAs').addEventListener('click', saveAs);
    $('#btnSaveDevice').addEventListener('click', saveDevice);
    $('#btnClose').addEventListener('click', closeScene);
    $('#btnUndo').addEventListener('click', undo);
    $('#btnRedo').addEventListener('click', redo);
    initTheme();
    // Guarded: a cached index.html from before the help existed has no Help button.
    if ($('#btnHelp')) $('#btnHelp').addEventListener('click', () => openHelp());
    if (window.E16Console) {
      window.E16Console.init({ connect: connectMidi });
      $('#btnConsole').addEventListener('click', () => window.E16Console.toggle());
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && helpEl && !helpEl.hidden) { e.preventDefault(); closeHelp(); } });
    $('#selAll').addEventListener('click', () => { S.sel = new Set([...Array(16).keys()]); render(); });
    $('#selNone').addEventListener('click', () => { S.sel = new Set(); render(); });
    $('#btnCopy').addEventListener('click', copySel);
    $('#btnPaste').addEventListener('click', pasteSel);
    document.querySelectorAll('#mainTabs button').forEach(b => b.addEventListener('click', () => { S.tab = b.dataset.tab; render(); }));
    document.querySelectorAll('#sideTabs button').forEach(b => b.addEventListener('click', () => { S.side = b.dataset.side; render(); }));

    const dz = document.body;
    dz.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); document.body.classList.add('filedrag'); } });
    dz.addEventListener('dragleave', e => { if (e.target === document.body || e.clientX === 0) document.body.classList.remove('filedrag'); });
    dz.addEventListener('drop', async e => {
      document.body.classList.remove('filedrag');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      const file = e.dataTransfer.files[0];  // the drop data is gone once the handler yields
      // A Lua script goes into the scene in the editor instead of replacing it.
      if (/\.(e16script|lua)(\.txt)?$/i.test(file.name)) {
        if (!S.scene) { toast('Open a scene first, then drop the script onto it.', true); return; }
        loadScriptFile(file);
        return;
      }
      if (!(await confirmDiscard())) return;
      openFile(file);
    });

    document.addEventListener('keydown', e => {
      const inField = /INPUT|SELECT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName);
      const mod = e.ctrlKey || e.metaKey;
      if (!S.scene || !mod) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !inField) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if (k === 'y' && !inField) { e.preventDefault(); redo(); }
      else if (k === 's') {
        e.preventDefault();
        // Fields commit on "change", which fires on blur: commit the field being edited before saving.
        if (inField) document.activeElement.blur();
        e.shiftKey ? saveAs() : saveLocal();
      }
      else if (S.tab === 'pages' && !inField) {
        if (k === 'c') { e.preventDefault(); copySel(); }
        else if (k === 'v') { e.preventDefault(); pasteSel(); }
        else if (k === 'a') { e.preventDefault(); S.sel = new Set([...Array(16).keys()]); render(); }
      }
    });
    window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

    try {
      const sess = JSON.parse(localStorage.getItem(LS_SESSION) || 'null');
      if (sess && sess.json) {
        const btn = $('#btnRestore');
        btn.hidden = false;
        btn.textContent = 'Restore last session (' + sess.name + (sess.dirty ? ', unsaved' : '') + ')';
        btn.addEventListener('click', () => loadText(sess.json, sess.name, sess.original, sess.dirty, null, { kind: 'session' }));
      }
    } catch (e) { /* storage unavailable */ }
    loadNavLocal();
    loadPagesLocal();
    render();
    initFolder();
    checkForUpdate();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastUpdateCheck > UPDATE_RECHECK_MS) checkForUpdate();
    });
  }

  wire();
})();
