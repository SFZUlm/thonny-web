'use strict';
/* Thonny-Web – Oberfläche im Stil von Thonny */

const $ = s => document.querySelector(s);
const pico = new Pico();
const store = {
  get(k, d) { try { const v = localStorage.getItem('picoide.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('picoide.' + k, JSON.stringify(v)); } catch (e) {} },
};

const EXAMPLE = `import time

for i in range(5):
    print("Hallo", i)
    time.sleep(0.5)

print("Fertig!")
`;

/* ======================= Statuszeile ======================= */

function setStatus(msg, kind = '') {
  const el = $('#status-msg');
  el.textContent = msg;
  el.className = kind;
}
function updateDevStatus() {
  const el = $('#status-dev');
  $('#files .dev').textContent = pico.connected ? pico.boardName : 'Board';
  if (!pico.connected) { el.textContent = 'MicroPython · nicht verbunden'; el.className = ''; return; }
  const v = pico.info.version ? ' ' + pico.info.version : '';
  const b = pico.info.board || pico.boardName;
  el.textContent = `MicroPython${v} · ${b}`;
  el.title = pico.rawPaste ? 'Übertragung mit Flusskontrolle (raw paste)' : '';
  el.className = 'ok';
}

/* ======================= Shell (Terminal) ======================= */

let fontSize = store.get('font', 14);
const term = new Terminal({
  fontFamily: '"DejaVu Sans Mono", Menlo, Consolas, "Courier New", monospace',
  fontSize, cursorBlink: true, scrollback: 5000, allowProposedApi: false,
  theme: {
    background: '#ffffff', foreground: '#1e1e1e', cursor: '#1e1e1e', cursorAccent: '#ffffff',
    selectionBackground: '#add6ff', black: '#1e1e1e', red: '#c4161c', green: '#2e7d32',
    yellow: '#8a5a00', blue: '#1f5fbf', brightBlack: '#8a8a8a',
  },
});
const fitAddon = new FitAddon.FitAddon();
term.loadAddon(fitAddon);
term.open($('#shell'));
let lastChar = '\n';
function termWrite(s) { if (!s) return; term.write(s); lastChar = s[s.length - 1]; }
function termLine(s) { termWrite((lastChar === '\n' ? '' : '\r\n') + s); }
const fitTerm = () => { try { fitAddon.fit(); } catch (e) {} };
new ResizeObserver(fitTerm).observe($('#shell'));

termWrite('\x1b[90mThonny-Web – MicroPython im Browser für Raspberry Pi Pico, ESP32 und andere Boards.\r\n' +
          'Board per USB anschließen und auf „Verbinden“ klicken.\x1b[0m\r\n');

term.attachCustomKeyEventHandler(e => {
  if (e.type !== 'keydown') return true;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'c' && term.hasSelection()) {
    navigator.clipboard.writeText(term.getSelection()).catch(() => {});
    term.clearSelection();
    return false;
  }
  if (mod && e.key.toLowerCase() === 'v') return false;           // Browser fügt ein → onData
  if (e.key === 'F5' || (e.ctrlKey && e.key === 'F2')) return false; // globale Kürzel
  if (mod && ['s', 'o'].includes(e.key.toLowerCase())) return false;
  return true;
});

term.onData(d => {
  if (!pico.connected) {
    if (d === '\r') termLine('\x1b[90mNicht verbunden – bitte zuerst „Verbinden“ klicken.\x1b[0m\r\n');
    return;
  }
  // Mehrzeiliges Einfügen an der >>>-Eingabe: MicroPython-Einfügemodus (Strg+E) verwenden
  if (!pico.running && d.length > 1 && d.includes('\r') && !d.startsWith('\x1b')) {
    pico.sendKeys('\x05' + d.replace(/\r\n?/g, '\r') + '\x04');
    return;
  }
  pico.sendKeys(d);
});

pico.addEventListener('output', e => termWrite(e.detail));
pico.addEventListener('error', e => {
  const err = e.detail.replace(/\s+$/, '').replace(/\r?\n/g, '\r\n');
  termLine('\x1b[31m' + err + '\x1b[0m\r\n');
  const hint = errorHint(e.detail);
  if (hint) termLine('\x1b[33m💡 ' + hint + '\x1b[0m\r\n');
});
pico.addEventListener('prompt', () => termLine('>>> '));

/* ======================= Editor & Tabs ======================= */

const cm = CodeMirror($('#editor'), {
  mode: 'python', lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false,
  matchBrackets: true, autoCloseBrackets: true, styleActiveLine: true, lineWrapping: false,
  extraKeys: {
    Tab: c => c.somethingSelected() ? c.indentSelection('add') : c.replaceSelection('    ', 'end'),
    'Shift-Tab': c => c.indentSelection('subtract'),
    'Ctrl-/': 'toggleComment', 'Cmd-/': 'toggleComment',
    'Ctrl-3': 'toggleComment',
  },
});

let tabs = [];
let active = null;
let tabSeq = 1;
let errorMark = null;

function makeTab({ name, text = '', loc = null, path = null, handle = null, dirty = false }) {
  const t = { id: tabSeq++, name: name || '<unbenannt>', doc: CodeMirror.Doc(text, 'python'), loc, path, handle };
  t.saved = dirty ? -1 : t.doc.changeGeneration();
  return t;
}
const isDirty = t => !t.doc.isClean(t.saved);
const markSaved = t => { t.saved = t.doc.changeGeneration(); renderTabs(); persist(); };

function openTab(opts) {
  const t = makeTab(opts);
  tabs.push(t);
  activate(t);
  return t;
}

function activate(t) {
  active = t;
  cm.swapDoc(t.doc);
  clearErrorMark();
  renderTabs();
  persist();
  cm.focus();
}

function tabTitle(t) {
  if (t.loc === 'pico') return pico.boardName + ': ' + t.path;
  if (t.loc === 'local') return 'Dieser Computer: ' + t.name;
  return 'Noch nicht gespeichert';
}

function renderTabs() {
  const box = $('#tabs');
  box.innerHTML = '';
  for (const t of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (t === active ? ' active' : '');
    el.title = tabTitle(t);
    const label = document.createElement('span');
    label.className = 'label';
    const where = t.loc === 'pico' ? '[' + t.path + ']' : t.name;
    label.textContent = where + (isDirty(t) ? ' *' : '');
    const x = document.createElement('button');
    x.className = 'close';
    x.textContent = '×';
    x.title = 'Schließen';
    x.onclick = ev => { ev.stopPropagation(); closeTab(t); };
    el.append(label, x);
    el.onclick = () => activate(t);
    el.onauxclick = ev => { if (ev.button === 1) closeTab(t); };
    box.append(el);
  }
}

async function closeTab(t) {
  if (isDirty(t)) {
    const r = await ask('Änderungen speichern?', `<p>„${esc(t.loc === 'pico' ? t.path : t.name)}“ wurde geändert. Vor dem Schließen speichern?</p>`,
      [{ label: 'Abbrechen', value: null }, { label: 'Nicht speichern', value: 'no' }, { label: 'Speichern', value: 'yes', primary: true }]);
    if (!r) return;
    if (r === 'yes' && !(await save(t))) return;
  }
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  if (!tabs.length) openTab({ text: '' });
  else if (t === active) activate(tabs[Math.max(0, i - 1)]);
  else { renderTabs(); persist(); }
}

let persistTimer = null;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    store.set('tabs', tabs.map(t => ({
      name: t.name, text: t.doc.getValue(), loc: t.loc === 'local' ? null : t.loc, path: t.path,
      dirty: isDirty(t) || (t.loc === 'local'), // lokale Dateihandles gehen beim Neuladen verloren
    })));
    store.set('activeTab', tabs.indexOf(active));
  }, 300);
}

cm.on('changes', () => { clearErrorMark(); renderTabs(); persist(); });

function clearErrorMark() {
  if (errorMark !== null) { try { cm.removeLineClass(errorMark, 'background', 'err-line'); } catch (e) {} errorMark = null; }
}
function markErrorLine(err) {
  const all = [...err.matchAll(/File "<stdin>", line (\d+)/g)];
  if (!all.length) return;
  const n = parseInt(all[all.length - 1][1], 10) - 1;
  if (n < 0 || n >= cm.lineCount()) return;
  clearErrorMark();
  errorMark = cm.addLineClass(n, 'background', 'err-line');
  cm.scrollIntoView({ line: n, ch: 0 }, 80);
}

/* ======================= Dialoge ======================= */

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }

function ask(title, html, buttons, { input = null } = {}) {
  return new Promise(resolve => {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = html;
    let field = null;
    if (input) {
      field = document.createElement('input');
      field.type = 'text';
      field.value = input.value || '';
      field.className = 'modal-input';
      $('#modal-body').append(field);
    }
    const bar = $('#modal-buttons');
    bar.innerHTML = '';
    const done = v => {
      $('#modal').classList.add('hidden');
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    let primary = null;
    for (const b of buttons) {
      const el = document.createElement('button');
      el.textContent = b.label;
      if (b.primary) { el.className = 'primary'; primary = b; }
      if (b.disabled) el.disabled = true;
      el.onclick = () => done(b.value === null ? null : (field ? (b.value ? { choice: b.value, text: field.value.trim() } : null) : b.value));
      bar.append(el);
    }
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); done(null); }
      else if (e.key === 'Enter' && primary && !primary.disabled) {
        e.preventDefault();
        done(field ? { choice: primary.value, text: field.value.trim() } : primary.value);
      }
    };
    document.addEventListener('keydown', onKey, true);
    $('#modal').classList.remove('hidden');
    if (field) { field.focus(); const dot = field.value.lastIndexOf('.'); field.setSelectionRange(field.value.lastIndexOf('/') + 1, dot > 0 ? dot : field.value.length); }
    else bar.lastChild && bar.lastChild.focus();
  });
}
const info = (title, html) => ask(title, html, [{ label: 'OK', value: true, primary: true }]);
const inputDialog = (title, html, value, okLabel = 'OK') =>
  ask(title, html, [{ label: 'Abbrechen', value: null }, { label: okLabel, value: 'ok', primary: true }], { input: { value } })
    .then(r => (r && r.text) ? r.text : null);

/* ======================= Verbinden ======================= */

let autoReconnect = false;

let connecting = false;
async function connect(opts = {}) {
  if (pico.connected || connecting) return;
  if (opts instanceof Event) opts = {};
  connecting = true;
  try {
    setStatus(opts.port ? 'Board wieder eingesteckt – verbinde …' : 'Verbinde …');
    await pico.connect(opts);
    autoReconnect = true;
    setStatus('Verbunden', 'ok');
    refreshFiles();
  } catch (e) {
    if (e && e.name === 'NotFoundError') setStatus('Kein Board ausgewählt');
    else { setStatus(e.message || String(e), 'err'); termLine('\x1b[31m' + (e.message || e) + '\x1b[0m\r\n'); }
  } finally { connecting = false; }
  updateButtons();
}
async function disconnect() {
  autoReconnect = false;
  await pico.disconnect();
}

pico.addEventListener('connected', () => { updateDevStatus(); updateButtons(); });
pico.addEventListener('info', updateDevStatus);
pico.addEventListener('disconnected', () => {
  updateDevStatus(); updateButtons();
  termLine('\x1b[90m[Verbindung zum Board getrennt]\x1b[0m\r\n');
  setStatus('Nicht verbunden');
  $('#files-list').innerHTML = '<li class="empty">Nicht verbunden</li>';
  $('#files-path').textContent = '';
});
pico.addEventListener('busy', updateButtons);

if ('serial' in navigator) {
  // Wiedereinstecken: automatisch neu verbinden
  navigator.serial.addEventListener('connect', e => {
    const port = e.target !== navigator.serial ? e.target : null;
    if (autoReconnect && !pico.connected) setTimeout(() => connect({ port, allowPrompt: false }), 800);
  });
  // Abziehen: Verbindung sofort sauber schließen
  navigator.serial.addEventListener('disconnect', e => {
    if (pico.connected && e.target === pico.port) pico.disconnect();
  });
}

function updateButtons() {
  const c = pico.connected;
  $('#btn-run').disabled = !('serial' in navigator) || (c && pico.busy);
  $('#btn-stop').disabled = !c || (pico.busy && !pico.running);
  const btn = $('#btn-connect');
  btn.querySelector('span').textContent = c ? 'Trennen' : 'Verbinden';
  btn.classList.toggle('connected', c);
  for (const id of ['#btn-upload', '#btn-mkdir', '#btn-refresh']) $(id).disabled = !c || pico.busy;
  document.body.classList.toggle('running', pico.running);
  if (pico.running) setStatus('Programm läuft … (Stopp oder Strg+C zum Beenden)', 'run');
}

/* ======================= Ausführen / Stopp ======================= */

async function runCurrent() {
  if (!pico.connected) { await connect(); if (!pico.connected) return; }
  if (pico.busy) return;
  const t = active;
  clearErrorMark();
  $('#vars-table tbody').innerHTML = '';
  const label = t.loc === 'pico' ? t.path : (t.name === '<unbenannt>' ? '<unbenannt>' : t.name);
  if (lastChar !== ' ') termLine('>>> ');
  termWrite('\x1b[90m%Run ' + label + '\x1b[0m\r\n');
  try {
    const { error, vars } = await pico.run(t.doc.getValue());
    if (vars) renderVars(vars);
    if (error) { markErrorLine(error); setStatus('Programm mit Fehler beendet', 'err'); }
    else setStatus('Programm beendet', 'ok');
  } catch (e) {
    setStatus(e.message, 'err');
    termLine('\x1b[31m' + e.message + '\x1b[0m\r\n>>> ');
  }
  term.focus();
}

async function stop() {
  if (!pico.connected) return;
  await pico.interrupt();
  if (!pico.running) setTimeout(() => pico.interrupt(), 80);
  term.focus();
}

function renderVars(vars) {
  const tb = $('#vars-table tbody');
  tb.innerHTML = '';
  for (const [name, type, value] of vars) {
    const tr = document.createElement('tr');
    tr.title = type;
    tr.innerHTML = `<td>${esc(name)}</td><td>${esc(value)}</td>`;
    tb.append(tr);
  }
}

/* Kurze Hinweise zu häufigen Fehlermeldungen (für Einsteiger) */
function errorHint(err) {
  const last = err.trim().split(/\r?\n/).pop() || '';
  const rules = [
    [/^KeyboardInterrupt/, null],
    [/IndentationError|unindent|unexpected indent|expected an indented block/i, 'Einrückung prüfen: Nach einer Zeile mit „:“ müssen die folgenden Zeilen eingerückt sein (4 Leerzeichen), und alle Zeilen eines Blocks gleich weit.'],
    [/^SyntaxError/, 'Syntaxfehler: In der markierten Zeile (oder kurz davor) stimmt die Schreibweise nicht. Häufig: fehlender Doppelpunkt, Klammer oder Anführungszeichen.'],
    [/^NameError: name '([^']+)'/, m => `Der Name „${m[1]}“ ist unbekannt. Tippfehler? Groß-/Kleinschreibung? Oder fehlt ein import bzw. eine Zuweisung davor?`],
    [/^ImportError: no module named '([^']+)'/i, m => `Das Modul „${m[1]}“ gibt es auf dem Board nicht. Schreibweise prüfen oder die Datei ${m[1]}.py auf das Board laden.`],
    [/^AttributeError: '([^']+)' object has no attribute '([^']+)'/, m => `Ein ${m[1]}-Objekt kennt „${m[2]}“ nicht. Schreibweise prüfen.`],
    [/^TypeError: unsupported types for|can't convert|unsupported operand/, 'Typen passen nicht zusammen, z. B. Text + Zahl. Mit str(…) oder int(…) umwandeln.'],
    [/^TypeError/, 'Typfehler: Eine Funktion wurde mit falschen Werten oder falscher Anzahl von Werten aufgerufen.'],
    [/^ValueError: invalid syntax for integer/, 'Der Text lässt sich nicht in eine Zahl umwandeln (int). Wurde wirklich eine Zahl eingegeben?'],
    [/^ZeroDivisionError/, 'Division durch 0 ist nicht erlaubt.'],
    [/^IndexError/, 'Der Index liegt außerhalb der Liste. Indizes beginnen bei 0 und enden bei len(liste)-1.'],
    [/^OSError: \[Errno 2\]|ENOENT/, 'Datei nicht gefunden. Name und Ordner prüfen (Groß-/Kleinschreibung!).'],
    [/^MemoryError/, 'Der Speicher des Boards ist voll. Große Listen/Texte vermeiden.'],
  ];
  for (const [re, hint] of rules) {
    const m = last.match(re);
    if (m) return typeof hint === 'function' ? hint(m) : hint;
  }
  return null;
}

/* ======================= Dateien auf dem Board ======================= */

let curDir = '/';
let selectedFile = null;
const joinPath = (dir, name) => (dir === '/' ? '' : dir) + '/' + name;
const parentDir = p => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
const baseName = p => p.slice(p.lastIndexOf('/') + 1);
function fmtSize(n) { return n < 1024 ? n + ' B' : (n / 1024).toFixed(n < 10240 ? 1 : 0).replace('.', ',') + ' KB'; }

async function refreshFiles() {
  const list = $('#files-list');
  if (!pico.connected) { list.innerHTML = '<li class="empty">Nicht verbunden</li>'; return; }
  $('#files-path').textContent = curDir;
  try {
    const items = await pico.listDir(curDir);
    list.innerHTML = '';
    if (curDir !== '/') list.append(fileItem({ name: '..', dir: true, up: true }));
    for (const it of items) list.append(fileItem(it));
    if (!items.length) {
      const li = document.createElement('li'); li.className = 'empty'; li.textContent = '(leer)'; list.append(li);
    }
  } catch (e) {
    if (curDir !== '/') { curDir = '/'; return refreshFiles(); }
    list.innerHTML = `<li class="empty">${esc(e.message)}</li>`;
  }
}

function fileItem(it) {
  const li = document.createElement('li');
  li.className = it.dir ? 'dir' : 'file';
  const path = it.up ? parentDir(curDir) : joinPath(curDir, it.name);
  li.dataset.path = path;
  li.innerHTML = `<span class="ico">${it.dir ? '📁' : (it.name.endsWith('.py') ? '🐍' : '📄')}</span>` +
    `<span class="name">${esc(it.name)}</span>` + (it.dir ? '' : `<span class="size">${fmtSize(it.size)}</span>`);
  li.onclick = () => {
    document.querySelectorAll('#files-list li.sel').forEach(x => x.classList.remove('sel'));
    li.classList.add('sel'); selectedFile = it;
  };
  li.ondblclick = () => {
    if (it.dir) { curDir = path; refreshFiles(); }
    else openPicoFile(path);
  };
  li.oncontextmenu = e => {
    e.preventDefault(); e.stopPropagation();
    if (it.up) return;
    li.onclick();
    const items = it.dir
      ? [['Öffnen', () => { curDir = path; refreshFiles(); }], ['Umbenennen …', () => renameEntry(path)], ['Löschen …', () => deleteEntry(path, true)]]
      : [['Im Editor öffnen', () => openPicoFile(path)], ['Auf Computer herunterladen', () => downloadFromPico(path)], null,
         ['Umbenennen …', () => renameEntry(path)], ['Löschen …', () => deleteEntry(path, false)]];
    showCtx(e.clientX, e.clientY, items);
  };
  return li;
}

$('#files-list').addEventListener('contextmenu', e => {
  e.preventDefault();
  if (!pico.connected) return;
  showCtx(e.clientX, e.clientY, [['Neuer Ordner …', mkdirDialog], ['Datei hochladen …', () => $('#upload-input').click()], ['Aktualisieren', refreshFiles]]);
});

function showCtx(x, y, items) {
  const m = $('#ctxmenu');
  m.innerHTML = '';
  for (const it of items) {
    if (!it) { m.append(document.createElement('hr')); continue; }
    const b = document.createElement('button');
    b.textContent = it[0];
    b.onclick = () => { hideMenus(); it[1](); };
    m.append(b);
  }
  m.classList.remove('hidden');
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 4) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 4) + 'px';
}
function hideMenus() { $('#ctxmenu').classList.add('hidden'); $('#more-menu').classList.add('hidden'); }
document.addEventListener('click', e => { if (!e.target.closest('#btn-more')) hideMenus(); });

async function openPicoFile(path) {
  const existing = tabs.find(t => t.loc === 'pico' && t.path === path);
  if (existing) return activate(existing);
  try {
    setStatus('Lade ' + path + ' …');
    const bytes = await pico.readFile(path);
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
      const r = await ask('Keine Textdatei', `<p>„${esc(path)}“ ist keine Textdatei und kann nicht im Editor geöffnet werden.</p>`,
        [{ label: 'Abbrechen', value: null }, { label: 'Herunterladen', value: 'dl', primary: true }]);
      if (r) saveBlob(bytes, baseName(path));
      setStatus('Bereit'); return;
    }
    // ungespeicherten, leeren Start-Tab ersetzen
    if (tabs.length === 1 && !active.loc && !active.doc.getValue().trim()) tabs = [];
    openTab({ name: baseName(path), text, loc: 'pico', path });
    setStatus('Geöffnet: ' + path, 'ok');
  } catch (e) { setStatus(e.message, 'err'); }
}

async function downloadFromPico(path) {
  try { saveBlob(await pico.readFile(path), baseName(path)); setStatus('Heruntergeladen: ' + baseName(path), 'ok'); }
  catch (e) { setStatus(e.message, 'err'); }
}

async function renameEntry(path) {
  const n = await inputDialog('Umbenennen', `<p>Neuer Name für „${esc(baseName(path))}“:</p>`, baseName(path), 'Umbenennen');
  if (!n || n === baseName(path)) return;
  if (n.includes('/')) return info('Ungültiger Name', '<p>Der Name darf keinen „/“ enthalten.</p>');
  const np = joinPath(parentDir(path), n);
  try {
    await pico.rename(path, np);
    for (const t of tabs) if (t.loc === 'pico' && t.path === path) { t.path = np; t.name = n; }
    renderTabs(); persist(); refreshFiles();
  } catch (e) { setStatus(e.message, 'err'); }
}

async function deleteEntry(path, isDir) {
  const ok = await ask('Löschen?', `<p>${isDir ? 'Ordner' : 'Datei'} „${esc(path)}“ ${isDir ? 'mit gesamtem Inhalt ' : ''}wirklich vom Board löschen?</p>`,
    [{ label: 'Abbrechen', value: null }, { label: 'Löschen', value: true, primary: true }]);
  if (!ok) return;
  try { await pico.remove(path, isDir); setStatus('Gelöscht: ' + path, 'ok'); refreshFiles(); }
  catch (e) { setStatus(e.message, 'err'); }
}

async function mkdirDialog() {
  const n = await inputDialog('Neuer Ordner', `<p>Name des neuen Ordners in ${esc(curDir)}:</p>`, '', 'Anlegen');
  if (!n) return;
  try { await pico.mkdir(joinPath(curDir, n)); refreshFiles(); }
  catch (e) { setStatus(e.message, 'err'); }
}

$('#upload-input').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) {
    const dest = joinPath(curDir, f.name);
    try {
      if (await pico.exists(dest)) {
        const ok = await ask('Überschreiben?', `<p>„${esc(dest)}“ gibt es schon auf dem Board. Überschreiben?</p>`,
          [{ label: 'Überspringen', value: null }, { label: 'Überschreiben', value: true, primary: true }]);
        if (!ok) continue;
      }
      const data = new Uint8Array(await f.arrayBuffer());
      await pico.writeFile(dest, data, p => setStatus(`Lade ${f.name} hoch … ${Math.round(p * 100)} %`));
      setStatus('Hochgeladen: ' + dest, 'ok');
    } catch (err) { setStatus(err.message, 'err'); }
  }
  refreshFiles();
});

/* ======================= Neu / Öffnen / Speichern ======================= */

function newFile() { openTab({ text: '' }); }

async function openLocal() {
  if (window.showOpenFilePicker) {
    try {
      const [h] = await showOpenFilePicker({ types: [{ description: 'Python-Dateien', accept: { 'text/x-python': ['.py'], 'text/plain': ['.txt', '.csv', '.json'] } }] });
      const f = await h.getFile();
      addLocalTab(f.name, await f.text(), h);
    } catch (e) { if (e.name !== 'AbortError') setStatus(e.message, 'err'); }
  } else $('#open-input').click();
}
$('#open-input').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) addLocalTab(f.name, await f.text(), null);
});
function addLocalTab(name, text, handle) {
  if (tabs.length === 1 && !active.loc && !active.doc.getValue().trim()) tabs = [];
  openTab({ name, text, loc: 'local', handle });
}

async function save(t = active, forceAs = false) {
  try {
    if (!forceAs && t.loc === 'pico' && t.path) return await saveToPico(t, t.path);
    if (!forceAs && t.loc === 'local' && t.handle) return await saveToHandle(t, t.handle);
    const where = await ask('Speichern', '<p>Wohin soll die Datei gespeichert werden?</p>', [
      { label: 'Abbrechen', value: null },
      { label: 'Dieser Computer', value: 'local' },
      { label: pico.connected ? pico.boardName : 'Board', value: 'pico', primary: true, disabled: !pico.connected },
    ]);
    if (!where) return false;
    if (where === 'pico') {
      const suggested = joinPath(curDir, t.name !== '<unbenannt>' ? t.name.replace(/^.*\//, '') : 'main.py');
      let path = await inputDialog('Auf dem Board speichern',
        '<p>Dateiname (mit Ordner). Tipp: <b>main.py</b> startet automatisch, sobald das Board Strom bekommt.</p>', suggested, 'Speichern');
      if (!path) return false;
      if (!path.startsWith('/')) path = '/' + path;
      if (!/\.[a-z0-9]+$/i.test(path)) path += '.py';
      if (await pico.exists(path)) {
        const ok = await ask('Überschreiben?', `<p>„${esc(path)}“ gibt es schon auf dem Board. Überschreiben?</p>`,
          [{ label: 'Abbrechen', value: null }, { label: 'Überschreiben', value: true, primary: true }]);
        if (!ok) return false;
      }
      return await saveToPico(t, path);
    }
    // Computer
    const suggestedName = t.name !== '<unbenannt>' ? t.name : 'programm.py';
    if (window.showSaveFilePicker) {
      let h;
      try { h = await showSaveFilePicker({ suggestedName, types: [{ description: 'Python-Datei', accept: { 'text/x-python': ['.py'] } }] }); }
      catch (e) { return false; }
      return await saveToHandle(t, h);
    }
    const name = await inputDialog('Herunterladen', '<p>Dateiname:</p>', suggestedName, 'Herunterladen');
    if (!name) return false;
    saveBlob(t.doc.getValue(), name);
    t.name = name; t.loc = null; markSaved(t);
    return true;
  } catch (e) {
    setStatus('Speichern fehlgeschlagen: ' + e.message, 'err');
    return false;
  }
}

async function saveToPico(t, path) {
  if (!pico.connected) { await connect(); if (!pico.connected) return false; }
  if (pico.running) { await info('Programm läuft', '<p>Bitte zuerst das laufende Programm stoppen.</p>'); return false; }
  setStatus('Speichere auf dem Board …');
  await pico.writeFile(path, t.doc.getValue());
  t.loc = 'pico'; t.path = path; t.name = baseName(path); t.handle = null;
  markSaved(t);
  setStatus('Gespeichert: ' + path, 'ok');
  if (parentDir(path) === curDir) refreshFiles();
  return true;
}

async function saveToHandle(t, h) {
  const w = await h.createWritable();
  await w.write(t.doc.getValue());
  await w.close();
  t.loc = 'local'; t.handle = h; t.name = h.name;
  markSaved(t);
  setStatus('Gespeichert: ' + h.name, 'ok');
  return true;
}

function saveBlob(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ======================= Menü, Kürzel, Layout ======================= */

function setFont(n) {
  fontSize = Math.max(10, Math.min(28, n));
  store.set('font', fontSize);
  cm.getWrapperElement().style.fontSize = fontSize + 'px';
  cm.refresh();
  term.options.fontSize = fontSize;
  fitTerm();
}

function showHelp() {
  info('Hilfe', `
  <table class="keys">
    <tr><td>F5</td><td>Programm auf dem Board ausführen</td></tr>
    <tr><td>Strg+F2 / Strg+C in der Shell</td><td>Programm stoppen</td></tr>
    <tr><td>Strg+S</td><td>Speichern</td></tr>
    <tr><td>Strg+Umschalt+S</td><td>Speichern unter …</td></tr>
    <tr><td>Strg+O</td><td>Datei vom Computer öffnen</td></tr>
    <tr><td>Strg+/</td><td>Zeilen aus-/einkommentieren</td></tr>
    <tr><td>Tab / Umschalt+Tab</td><td>Einrücken / Ausrücken</td></tr>
  </table>
  <p>Doppelklick auf eine Datei im Bereich „Dateien“ öffnet sie im Editor, Rechtsklick zeigt weitere Aktionen.</p>
  <p><b>main.py</b> wird automatisch gestartet, wenn das Board Strom bekommt.</p>
  <p>Benötigt Chrome, Edge oder Firefox (ab 151) am Computer. Thonny und andere Programme, die das Board verwenden, vorher schließen.</p>`);
}

$('#btn-new').onclick = newFile;
$('#btn-open').onclick = openLocal;
$('#btn-save').onclick = () => save();
$('#btn-run').onclick = runCurrent;
$('#btn-stop').onclick = stop;
$('#btn-connect').onclick = () => pico.connected ? disconnect() : connect();
$('#btn-refresh').onclick = refreshFiles;
$('#btn-mkdir').onclick = mkdirDialog;
$('#btn-upload').onclick = () => $('#upload-input').click();
$('#btn-more').onclick = e => { e.stopPropagation(); $('#ctxmenu').classList.add('hidden'); $('#more-menu').classList.toggle('hidden'); };
$('#more-menu').addEventListener('click', e => {
  const act = e.target.dataset.act;
  if (!act) return;
  hideMenus();
  ({
    saveas: () => save(active, true),
    download: () => saveBlob(active.doc.getValue(), active.name !== '<unbenannt>' ? active.name : 'programm.py'),
    anydevice: () => pico.connected ? setStatus('Bitte zuerst trennen') : connect({ anyDevice: true }),
    softreset: () => pico.connected ? pico.softReboot().then(() => setTimeout(refreshFiles, 1500)).catch(err => setStatus(err.message, 'err')) : setStatus('Nicht verbunden'),
    clearshell: () => { term.clear(); },
    fontup: () => setFont(fontSize + 1),
    fontdown: () => setFont(fontSize - 1),
    help: showHelp,
  })[act]();
});

document.addEventListener('keydown', e => {
  if (!$('#modal').classList.contains('hidden')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (e.key === 'F5') { e.preventDefault(); runCurrent(); }
  else if (e.ctrlKey && e.key === 'F2') { e.preventDefault(); stop(); }
  else if (mod && k === 's') { e.preventDefault(); save(active, e.shiftKey); }
  else if (mod && k === 'o') { e.preventDefault(); openLocal(); }
  else if (mod && (k === '+' || k === '=')) { e.preventDefault(); setFont(fontSize + 1); }
  else if (mod && k === '-') { e.preventDefault(); setFont(fontSize - 1); }
}, true);

window.addEventListener('beforeunload', e => {
  if (tabs.some(t => isDirty(t) && t.loc)) { e.preventDefault(); e.returnValue = ''; }
});

// Trennlinie Editor/Shell verschieben
(() => {
  const wrap = $('#shell-wrap');
  const h = store.get('shellHeight', 220);
  wrap.style.height = h + 'px';
  let startY = 0, startH = 0;
  const move = e => {
    const nh = Math.max(80, Math.min(window.innerHeight - 200, startH - (e.clientY - startY)));
    wrap.style.height = nh + 'px';
    cm.refresh();
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.body.classList.remove('dragging');
    store.set('shellHeight', wrap.offsetHeight);
    fitTerm();
  };
  $('#hsplit').addEventListener('pointerdown', e => {
    startY = e.clientY; startH = wrap.offsetHeight;
    document.body.classList.add('dragging');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
})();

/* ======================= Start ======================= */

(function init() {
  const saved = store.get('tabs', null);
  if (saved && saved.length) {
    for (const s of saved) tabs.push(makeTab(s));
    activate(tabs[Math.min(Math.max(0, store.get('activeTab', 0)), tabs.length - 1)]);
  } else {
    openTab({ text: EXAMPLE, dirty: false });
  }
  setFont(fontSize);
  updateButtons();
  updateDevStatus();

  const warn = [];
  if (!window.isSecureContext) {
    warn.push('Diese Seite ist nicht über HTTPS geöffnet. Der Browser erlaubt den USB-Zugriff auf das Board (Web Serial) nur über HTTPS oder über localhost.');
  } else if (!('serial' in navigator)) {
    warn.push('Dieser Browser unterstützt kein Web Serial. Bitte Chrome, Edge oder Firefox (ab Version 151) am Computer verwenden. Safari und iPad funktionieren nicht.');
  }
  if (warn.length) { const w = $('#warning'); w.textContent = warn.join(' '); w.classList.remove('hidden'); }
})();
