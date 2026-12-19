'use strict';
/*
 * Pico – Verbindung zu einem Raspberry Pi Pico mit MicroPython über Web Serial.
 * Spricht dieselben Protokolle wie Thonny/mpremote: die normale REPL (">>> ")
 * und die "raw REPL" (Strg+A) für das Ausführen von Code und für Dateizugriffe.
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));
const utf8 = new TextEncoder();
const RAW_BANNER = 'raw REPL; CTRL-B to exit\r\n>';

function pyStr(s) { return JSON.stringify(s); } // JSON-Strings sind gültige Python-Strings

function toHex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}
function fromHex(hex) {
  hex = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

class Pico extends EventTarget {
  constructor() {
    super();
    this.port = null;
    this.writer = null;
    this.reader = null;
    this.decoder = null;
    this.mode = 'terminal';      // 'terminal' | 'capture' | Funktion (Stream-Verarbeitung)
    this.cap = '';
    this.waiters = [];
    this.queue = Promise.resolve();
    this.busy = false;           // eine exklusive Operation läuft
    this.running = false;        // ein Benutzerprogramm läuft (Eingaben gehen an den Pico)
    this.info = { version: '', board: '' };
  }

  get connected() { return !!this.port; }

  /* ---------------- Verbindung ---------------- */

  async connect() {
    if (!('serial' in navigator)) throw new Error('Dieser Browser unterstützt Web Serial nicht (Chrome oder Edge verwenden).');
    let port = null;
    try {
      const known = await navigator.serial.getPorts();
      port = known.find(p => { const i = p.getInfo(); return i.usbVendorId === 0x2E8A; }) || null;
    } catch (e) { /* ignorieren */ }
    if (!port) {
      port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x2E8A }] });
    }
    try {
      await port.open({ baudRate: 115200, bufferSize: 65536 });
    } catch (e) {
      throw new Error('Der Pico konnte nicht geöffnet werden. Ist er noch in einem anderen Programm (z. B. Thonny oder einem anderen Tab) verbunden?');
    }
    this.port = port;
    this.decoder = new TextDecoder('utf-8');
    this.writer = port.writable.getWriter();
    this.mode = 'terminal';
    this._readLoop();
    this.dispatchEvent(new Event('connected'));

    await this.exclusive(async () => {
      // laufendes Programm (z. B. main.py) unterbrechen und Begrüßung holen
      this.mode = 'capture';
      await this.write('\r\x03');
      await sleep(80);
      await this.write('\x03');
      await sleep(150);
      this.cap = '';
      await this.write('\x02'); // Strg+B: normale REPL, gibt Banner aus
      let banner = '';
      try { banner = await this.waitFor('>>> ', 3000); } catch (e) { banner = this.cap; }
      const m = banner.match(/MicroPython\s+(v[^\s;,]+)[^;]*;\s*([^\r\n]+)/);
      if (m) this.info = { version: m[1], board: m[2].trim() };
      this._emit('output', banner.replace(/^[\r\n]+/, '') + '>>> ');
      this.mode = 'terminal';
    }).catch(() => { this.mode = 'terminal'; });
    this.dispatchEvent(new Event('info'));
  }

  async disconnect() {
    const port = this.port;
    if (!port) return;
    this.port = null;
    try { if (this.reader) await this.reader.cancel(); } catch (e) {}
    try { this.writer.releaseLock(); } catch (e) {}
    try { await port.close(); } catch (e) {}
    this._lost();
  }

  _lost() {
    this.port = null;
    this.writer = null;
    this.busy = false;
    this.running = false;
    this.mode = 'terminal';
    for (const w of this.waiters) { clearTimeout(w.t); w.rej(new Error('Verbindung getrennt')); }
    this.waiters = [];
    this.dispatchEvent(new Event('disconnected'));
  }

  async _readLoop() {
    const port = this.port;
    while (port && port.readable && this.port === port) {
      this.reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value && value.length) this._onData(this.decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        console.warn('Lesefehler', e);
        break;
      } finally {
        try { this.reader.releaseLock(); } catch (e) {}
        this.reader = null;
      }
    }
    if (this.port === port) {          // unerwartet getrennt (z. B. Kabel gezogen)
      try { this.writer.releaseLock(); } catch (e) {}
      try { await port.close(); } catch (e) {}
      this._lost();
    }
  }

  _onData(text) {
    if (typeof this.mode === 'function') { this.mode(text); return; }
    if (this.mode === 'capture') { this.cap += text; this._checkWaiters(); return; }
    this._emit('output', text);
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  async write(data) {
    if (!this.writer) throw new Error('Nicht verbunden');
    const bytes = typeof data === 'string' ? utf8.encode(data) : data;
    await this.writer.write(bytes);
  }

  /** Eingaben aus der Shell (Tastatur) */
  async sendKeys(text) {
    if (!this.connected) return;
    if (this.busy && !this.running) return;
    await this.write(text);
  }

  waitFor(token, ms = 5000) {
    return new Promise((res, rej) => {
      const w = { token, res, rej };
      w.t = setTimeout(() => {
        this.waiters = this.waiters.filter(x => x !== w);
        rej(new Error('Der Pico antwortet nicht (Zeitüberschreitung).'));
      }, ms);
      this.waiters.push(w);
      this._checkWaiters();
    });
  }

  _checkWaiters() {
    for (const w of [...this.waiters]) {
      const i = this.cap.indexOf(w.token);
      if (i >= 0) {
        const before = this.cap.slice(0, i);
        this.cap = this.cap.slice(i + w.token.length);
        clearTimeout(w.t);
        this.waiters = this.waiters.filter(x => x !== w);
        w.res(before);
      }
    }
  }

  /** Operationen nacheinander ausführen (nie zwei gleichzeitig auf der Leitung). */
  exclusive(fn) {
    const run = async () => {
      if (!this.connected) throw new Error('Kein Pico verbunden.');
      this.busy = true;
      this.dispatchEvent(new Event('busy'));
      try { return await fn(); }
      catch (e) {
        // nach einem Fehler sicherheitshalber zurück in die normale REPL
        if (this.connected) { try { this.mode = 'terminal'; await this.write('\x02'); } catch (_) {} }
        throw e;
      }
      finally {
        this.busy = false;
        this.running = false;
        if (this.connected && this.mode !== 'terminal') this.mode = 'terminal';
        this.dispatchEvent(new Event('busy'));
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /* ---------------- raw REPL ---------------- */

  async _enterRaw() {
    this.mode = 'capture';
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.write('\r\x03');
      await sleep(60);
      await this.write('\x03');
      await sleep(120 + attempt * 200);
      this.cap = '';
      await this.write('\r\x01');
      try { await this.waitFor(RAW_BANNER, 1500 + attempt * 1000); return; }
      catch (e) { if (attempt === 2) throw e; }
    }
  }

  async _softResetRaw() {
    this.cap = '';
    await this.write('\x04');
    await this.waitFor(RAW_BANNER, 6000);
  }

  async _sendCode(code) {
    const data = utf8.encode(code);
    for (let i = 0; i < data.length; i += 256) {
      await this.write(data.slice(i, i + 256));
      if (data.length > 256) await sleep(5);
    }
    await this.write('\x04');
  }

  /** Code in der raw REPL ausführen und Ausgabe einsammeln. */
  async _exec(code, timeout = 10000) {
    this.mode = 'capture';
    this.cap = '';
    await this._sendCode(code);
    await this.waitFor('OK', 3000);
    const out = await this.waitFor('\x04', timeout);
    const err = await this.waitFor('\x04', 3000);
    await this.waitFor('>', 3000);
    return { out, err };
  }

  async _execOk(code, timeout) {
    const r = await this._exec(code, timeout);
    if (r.err) throw new Error(cleanError(r.err));
    return r.out;
  }

  async _exitRaw(showPrompt = true) {
    this.mode = 'capture';
    this.cap = '';
    await this.write('\x02');
    try { await this.waitFor('>>> ', 3000); } catch (e) {}
    this.mode = 'terminal';
    if (showPrompt) this._emit('prompt');
  }

  /* ---------------- Programm ausführen ---------------- */

  /**
   * Führt ein Skript wie Thonny aus: Neustart des Interpreters, dann Ausführung
   * mit Live-Ausgabe in der Shell. input() funktioniert, Strg+C/Stopp unterbricht.
   * Gibt { error, vars } zurück.
   */
  run(code, { softReset = true } = {}) {
    return this.exclusive(async () => {
      await this._enterRaw();
      if (softReset) await this._softResetRaw();
      this.cap = '';
      let error = '';
      await new Promise((resolve, reject) => {
        let phase = 'ok', buf = '';
        this.mode = text => {
          buf += text;
          for (;;) {
            if (phase === 'ok') {
              const i = buf.indexOf('OK'); if (i < 0) return;
              buf = buf.slice(i + 2); phase = 'out';
              this.running = true; this.dispatchEvent(new Event('busy'));
            } else if (phase === 'out') {
              const i = buf.indexOf('\x04');
              if (i < 0) { if (buf) this._emit('output', buf); buf = ''; return; }
              if (i > 0) this._emit('output', buf.slice(0, i));
              buf = buf.slice(i + 1); phase = 'err';
              this.running = false; this.dispatchEvent(new Event('busy'));
            } else if (phase === 'err') {
              const i = buf.indexOf('\x04'); if (i < 0) return;
              error = buf.slice(0, i); buf = buf.slice(i + 1); phase = 'prompt';
            } else {
              const i = buf.indexOf('>'); if (i < 0) return;
              this.mode = 'capture'; this.cap = buf.slice(i + 1);
              resolve(); return;
            }
          }
        };
        const onLost = () => reject(new Error('Verbindung getrennt'));
        this.addEventListener('disconnected', onLost, { once: true });
        this._sendCode(code).catch(reject);
      });
      if (error) this._emit('error', error);
      let vars = null;
      try { vars = await this._readVars(); } catch (e) { console.warn(e); }
      await this._exitRaw();
      return { error, vars };
    });
  }

  async _readVars() {
    const out = await this._execOk(
`import json as _j
_r=[]
_k=_v=_t=_s=None
for _k in list(globals().keys()):
    if _k.startswith('_'): continue
    _v=globals()[_k]
    _t=type(_v).__name__
    if _t in ('module',): continue
    try: _s=repr(_v)
    except Exception: _s='?'
    if len(_s)>200: _s=_s[:200]+'…'
    _r.append([_k,_t,_s])
print(_j.dumps(_r))
del _j,_r,_k,_v,_t,_s`, 4000);
    return JSON.parse(out.trim() || '[]');
  }

  interrupt() { if (this.connected) return this.write('\x03'); }

  /** Weicher Neustart in der normalen REPL – führt boot.py und main.py aus. */
  softReboot() {
    return this.exclusive(async () => {
      this.mode = 'terminal';
      await this.write('\r\x03\x03');
      await sleep(100);
      await this.write('\x04');
    });
  }

  /* ---------------- Dateien ---------------- */

  listDir(path) {
    return this.exclusive(async () => {
      await this._enterRaw();
      try {
        const out = await this._execOk(
`import os,json
_r=[]
for _e in os.ilistdir(${pyStr(path)}):
    _r.append([_e[0], _e[1]==0x4000, _e[3] if len(_e)>3 else 0])
print(json.dumps(_r))
del _r`);
        const list = JSON.parse(out.trim());
        list.sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
        return list.map(([name, dir, size]) => ({ name, dir, size }));
      } finally { await this._exitRaw(false); }
    });
  }

  readFile(path) {
    return this.exclusive(async () => {
      await this._enterRaw();
      try {
        const out = await this._execOk(
`try:
    import binascii as _b
except ImportError:
    import ubinascii as _b
import sys
with open(${pyStr(path)},'rb') as _f:
    while True:
        _d=_f.read(512)
        if not _d: break
        sys.stdout.write(_b.hexlify(_d).decode())
del _f,_d,_b`, 60000);
        return fromHex(out);
      } finally { await this._exitRaw(false); }
    });
  }

  writeFile(path, data, onProgress) {
    const bytes = typeof data === 'string' ? utf8.encode(data) : data;
    return this.exclusive(async () => {
      await this._enterRaw();
      try {
        await this._execOk(
`try:
    import binascii as _b
except ImportError:
    import ubinascii as _b
_f=open(${pyStr(path)},'wb')
_w=_f.write
_u=_b.unhexlify`);
        const CH = 1024;
        for (let i = 0; i < bytes.length; i += CH) {
          await this._execOk(`_w(_u('${toHex(bytes.slice(i, i + CH))}'))`);
          if (onProgress) onProgress(Math.min(1, (i + CH) / bytes.length));
        }
        await this._execOk('_f.close()\ndel _f,_w,_u,_b');
      } finally { await this._exitRaw(false); }
    });
  }

  _simple(code) {
    return this.exclusive(async () => {
      await this._enterRaw();
      try { return await this._execOk(code); }
      finally { await this._exitRaw(false); }
    });
  }

  remove(path, isDir) {
    if (!isDir) return this._simple(`import os\nos.remove(${pyStr(path)})`);
    return this._simple(
`import os
def _rm(p):
    for _e in os.ilistdir(p):
        q=p+'/'+_e[0]
        if _e[1]==0x4000: _rm(q)
        else: os.remove(q)
    os.rmdir(p)
_rm(${pyStr(path)})
del _rm`);
  }
  mkdir(path) { return this._simple(`import os\nos.mkdir(${pyStr(path)})`); }
  rename(a, b) { return this._simple(`import os\nos.rename(${pyStr(a)},${pyStr(b)})`); }
  exists(path) {
    return this._simple(`import os\ntry:\n    os.stat(${pyStr(path)})\n    print(1)\nexcept OSError:\n    print(0)`)
      .then(o => o.trim() === '1');
  }
}

function cleanError(err) {
  const lines = err.trim().split(/\r?\n/);
  const last = lines[lines.length - 1] || err;
  if (/ENOENT|Errno 2\b/.test(last)) return 'Datei oder Ordner nicht gefunden.';
  if (/EEXIST|Errno 17\b/.test(last)) return 'Existiert bereits.';
  if (/ENOSPC|Errno 28\b/.test(last)) return 'Kein Speicherplatz mehr auf dem Pico.';
  if (/EACCES|EPERM/.test(last)) return 'Keine Berechtigung.';
  return last;
}

window.Pico = Pico;
