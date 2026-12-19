'use strict';
/*
 * Thonny-Web – Verbindung zu einem MicroPython-Board (Raspberry Pi Pico, ESP32 …) über Web Serial.
 * Spricht dieselben Protokolle wie Thonny/mpremote: die normale REPL (">>> ")
 * und die "raw REPL" (Strg+A) für das Ausführen von Code und für Dateizugriffe.
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));
const utf8 = new TextEncoder();
const RAW_BANNER = 'raw REPL; CTRL-B to exit\r\n>';

// USB-Hersteller-IDs typischer MicroPython-Boards
const USB_FILTERS = [
  { usbVendorId: 0x2E8A },  // Raspberry Pi (Pico, Pico W, Pico 2)
  { usbVendorId: 0x303A },  // Espressif (ESP32-S2/S3/C3/C6 mit eigenem USB)
  { usbVendorId: 0x10C4 },  // Silicon Labs CP210x (viele ESP32-Boards)
  { usbVendorId: 0x1A86 },  // WCH CH340/CH343/CH9102 (viele ESP32-Boards)
  { usbVendorId: 0x0403 },  // FTDI
];
const isKnownBoard = info => USB_FILTERS.some(f => f.usbVendorId === info.usbVendorId);
const sameDevice = (a, b) => (b && a.usbVendorId === b.usbVendorId && a.usbProductId === b.usbProductId) ? 1 : 0;
function loadLastDevice() { try { return JSON.parse(localStorage.getItem('thonnyweb.lastDevice')); } catch (e) { return null; } }
function saveLastDevice(info) { try { localStorage.setItem('thonnyweb.lastDevice', JSON.stringify({ usbVendorId: info.usbVendorId, usbProductId: info.usbProductId })); } catch (e) {} }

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

  /** Port öffnen, mit Wiederholungen (unter Linux blockiert ModemManager neue Geräte oft kurz). */
  async _openPort(port, tries = 6) {
    let last = null;
    for (let i = 0; i < tries; i++) {
      try { await port.open({ baudRate: 115200, bufferSize: 65536 }); return true; }
      catch (e) {
        last = e;
        if (e && e.name === 'InvalidStateError') { try { await port.close(); } catch (_) {} }
        await sleep(300 + i * 200);
      }
    }
    console.warn('Port öffnen fehlgeschlagen', last);
    return false;
  }

  /**
   * Verbinden. options.anyDevice: Geräteauswahl ohne Filter (für unbekannte USB-Chips).
   * options.port: bestimmter Port (z. B. nach dem Wiedereinstecken), options.allowPrompt: Auswahlfenster erlaubt.
   */
  async connect({ anyDevice = false, port: preferred = null, allowPrompt = true } = {}) {
    if (!('serial' in navigator)) throw new Error('Dieser Browser unterstützt Web Serial nicht (Chrome oder Edge verwenden).');
    const last = loadLastDevice();
    const known = p => { try { return isKnownBoard(p.getInfo()); } catch (e) { return false; } };
    let candidates = [];
    if (preferred) candidates.push(preferred);
    if (!anyDevice) {
      try {
        const ports = (await navigator.serial.getPorts()).filter(known);
        // zuletzt benutztes Board zuerst
        ports.sort((a, b) => sameDevice(b.getInfo(), last) - sameDevice(a.getInfo(), last));
        for (const p of ports) if (!candidates.includes(p)) candidates.push(p);
      } catch (e) { /* ignorieren */ }
    }
    let port = null;
    for (const p of candidates) if (await this._openPort(p, candidates.length > 1 ? 3 : 6)) { port = p; break; }
    if (!port) {
      if (!allowPrompt) throw new Error('Das Board wurde wieder eingesteckt, ließ sich aber nicht öffnen. Bitte auf „Verbinden“ klicken.');
      const p = await navigator.serial.requestPort(anyDevice ? {} : { filters: USB_FILTERS });
      if (await this._openPort(p)) port = p;
    }
    if (!port) throw new Error('Das Board konnte nicht geöffnet werden. Ist es noch in einem anderen Programm (z. B. Thonny oder einem anderen Tab) verbunden?');

    const usb = port.getInfo ? port.getInfo() : {};
    this.native = usb.usbVendorId === 0x2E8A;          // Pico: echtes USB, keine Reset-Leitungen
    // ESP32 & Co.: DTR/RTS lösen über die Auto-Reset-Schaltung Reset bzw. Flash-Modus aus.
    // Beide aus = Board läuft normal (ggf. einmaliger normaler Neustart).
    if (!this.native && port.setSignals) {
      try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch (e) {}
    }
    saveLastDevice(usb);
    this.port = port;
    this.rawPaste = null;                              // unbekannt, wird beim ersten Mal geprüft
    this.info = { version: '', board: '' };
    this.decoder = new TextDecoder('utf-8');
    this.writer = port.writable.getWriter();
    this.mode = 'capture';
    this.cap = '';
    this._readLoop();
    this.dispatchEvent(new Event('connected'));

    await this.exclusive(async () => {
      if (!this.native) await sleep(900);              // falls das Board gerade neu startet
      // laufendes Programm (z. B. main.py) unterbrechen und Begrüßung holen
      this.mode = 'capture';
      for (let attempt = 0; attempt < 2; attempt++) {
        await this.write('\r\x03');
        await sleep(80);
        await this.write('\x03');
        await sleep(150);
        this.cap = '';
        await this.write('\x02'); // Strg+B: normale REPL, gibt Banner aus
        let banner = '';
        try { banner = await this.waitFor('>>> ', 3000); }
        catch (e) { if (attempt === 0) continue; banner = this.cap; }
        const at = banner.lastIndexOf('MicroPython');   // Startmeldungen/Bootloader-Zeichen davor ausblenden
        if (at >= 0) banner = banner.slice(at);
        const m = banner.match(/MicroPython\s+(v[^\s;,]+)[^;]*;\s*([^\r\n]+)/);
        if (m) this.info = { version: m[1], board: m[2].trim() };
        this._emit('output', banner.replace(/^[\r\n]+/, '') + '>>> ');
        break;
      }
      this.mode = 'terminal';
    }).catch(() => { this.mode = 'terminal'; });
    this.dispatchEvent(new Event('info'));
  }

  /** Kurzer Name des Boards für die Oberfläche */
  get boardName() {
    const b = this.info.board || '';
    if (/pico/i.test(b)) return /pico\s*2\b/i.test(b) ? 'Raspberry Pi Pico 2' : (/pico\s*w\b/i.test(b) ? 'Raspberry Pi Pico W' : 'Raspberry Pi Pico');
    const chip = b.match(/with\s+(\S+)\s*$/i);
    if (chip) return chip[1].replace(/^ESP32(S2|S3|C3|C6)$/i, 'ESP32-$1');
    if (b) return b;
    return 'Mikrocontroller';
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
    this.byteSink = null;
    this._flush = null;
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
          if (value && value.length) {
            if (this.byteSink) this.byteSink(value);
            else this._onData(this.decoder.decode(value, { stream: true }));
          }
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
        rej(new Error('Das Board antwortet nicht (Zeitüberschreitung).'));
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
      if (!this.connected) throw new Error('Kein Board verbunden.');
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

  /**
   * Raw-Paste-Modus (MicroPython ≥ 1.14): Code mit Flusskontrolle senden, damit bei Boards mit
   * USB-Seriell-Chip (z. B. ESP32) keine Zeichen verloren gehen. Rückgabe: true = gesendet,
   * false = nicht unterstützt (raw REPL wartet dann auf normale Eingabe).
   */
  async _rawPasteSend(code) {
    const data = utf8.encode(code);
    const q = [];
    const pending = [];
    let wake = null, buffering = false;
    this.byteSink = bytes => {
      if (buffering) { pending.push(bytes); return; }
      for (const b of bytes) q.push(b);
      if (wake) { const w = wake; wake = null; w(); }
    };
    const next = ms => new Promise((res, rej) => {
      if (q.length) return res(q.shift());
      const t = setTimeout(() => { wake = null; rej(new Error('Das Board antwortet nicht (Zeitüberschreitung).')); }, ms);
      wake = () => { clearTimeout(t); res(q.shift()); };
    });
    const toText = () => {                // Bytes zurück an die normale Textverarbeitung
      this.byteSink = null;
      const rest = Uint8Array.from(q.splice(0));
      if (rest.length) this._onData(this.decoder.decode(rest, { stream: true }));
    };
    try {
      await this.write(new Uint8Array([0x05, 0x41, 0x01]));   // Strg+E 'A' 0x01
      let a = -1, b = -1;
      try { a = await next(1000); b = await next(1000); } catch (e) {}
      if (a === 0x52 && b === 0x00) { toText(); return false; }  // 'R\0': nicht unterstützt
      if (a !== 0x52 || b !== 0x01) {                            // sehr alte Firmware
        toText();
        await sleep(100);
        await this._enterRaw();
        return false;
      }
      const win = (await next(2000)) | ((await next(2000)) << 8);
      let remaining = win, i = 0;
      while (i < data.length) {
        while (q.length || remaining <= 0) {
          const c = await next(10000);
          if (c === 0x01) remaining += win;
          else if (c === 0x04) {                               // Board bricht ab
            await this.write(new Uint8Array([0x04]));
            buffering = true; pending.unshift(Uint8Array.from(q.splice(0)));
            this._flush = () => this._flushPending(pending);
            return true;
          }
        }
        const n = Math.min(remaining, data.length - i, 1024);
        await this.write(data.subarray(i, i + n));
        i += n; remaining -= n;
      }
      await this.write(new Uint8Array([0x04]));                // Ende der Daten
      for (;;) { const c = await next(10000); if (c === 0x04) break; }
      buffering = true;
      pending.unshift(Uint8Array.from(q.splice(0)));
      this._flush = () => this._flushPending(pending);
      return true;
    } catch (e) {
      this.byteSink = null;
      throw e;
    }
  }

  _flushPending(pending) {
    this.byteSink = null;
    this._flush = null;
    for (const p of pending) if (p.length) this._onData(this.decoder.decode(p, { stream: true }));
  }
  _flushBytes() { if (this._flush) this._flush(); }

  /** Code senden – mit Raw-Paste, wenn das Board es kann. 'paste' = Ausgabe folgt direkt, 'raw' = erst "OK". */
  async _sendAuto(code) {
    if (this.rawPaste !== false) {
      if (await this._rawPasteSend(code)) { this.rawPaste = true; return 'paste'; }
      this.rawPaste = false;
      this.cap = '';
    }
    await this._sendCode(code);
    return 'raw';
  }

  /** Code in der raw REPL ausführen und Ausgabe einsammeln. */
  async _exec(code, timeout = 10000) {
    this.mode = 'capture';
    this.cap = '';
    if ((await this._sendAuto(code)) === 'raw') await this.waitFor('OK', 3000);
    else this._flushBytes();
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
        let phase = 'wait', buf = '';
        const step = () => {
          for (;;) {
            if (phase === 'wait') return;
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
        this.mode = text => { buf += text; step(); };
        const onLost = () => reject(new Error('Verbindung getrennt'));
        this.addEventListener('disconnected', onLost, { once: true });
        this._sendAuto(code).then(how => {
          if (how === 'raw') phase = 'ok';
          else { phase = 'out'; this.running = true; this.dispatchEvent(new Event('busy')); }
          this._flushBytes();
          step();
        }).catch(reject);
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
  if (/ENOSPC|Errno 28\b/.test(last)) return 'Kein Speicherplatz mehr auf dem Board.';
  if (/EACCES|EPERM/.test(last)) return 'Keine Berechtigung.';
  return last;
}

window.Pico = Pico;
