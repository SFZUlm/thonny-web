# Thonny-Web – MicroPython im Browser

Eine Web-IDE im Stil von Thonny für **Raspberry Pi Pico, ESP32** und andere MicroPython-Boards. Sie
läuft zentral auf einem lokalen Server, programmiert wird aber das Board, das **am eigenen Rechner der
Nutzerin oder des Nutzers** steckt. Die Verbindung läuft über **Web Serial** direkt aus dem Browser. Der Server
liefert nur die Webseite aus und sieht das Board nie.

Thonny-Web ist ein eigenständiges Projekt und kein offizieller Teil von [Thonny](https://thonny.org).

```
 Schulserver (server.py)  ──HTTPS──►  Browser (Chrome/Edge)  ──USB──►  Pico / ESP32
   liefert nur Dateien aus             Editor, Shell, Dateien            MicroPython
```

## Funktionen

- Editor mit Python-Hervorhebung, Zeilennummern, Tabs, automatischer Einrückung (4 Leerzeichen)
- **Ausführen (F5)** wie in Thonny: Der Interpreter wird neu gestartet und das Skript ausgeführt.
  Die Ausgabe erscheint live in der Shell, `input()` funktioniert, **Stopp** bzw. Strg+C unterbricht.
- Fehlermeldungen in Rot, die Fehlerzeile wird im Editor markiert, dazu ein kurzer **deutscher Hinweis**
  (z. B. bei Einrückungs-, Syntax- oder Namensfehlern)
- **Shell/REPL**: direkt Befehle auf dem Board eingeben, auch mehrzeiliges Einfügen
- **Variablen** nach dem Programmlauf
- **Dateien auf dem Board**: anzeigen, öffnen (Doppelklick), speichern (z. B. als `main.py`), hochladen,
  herunterladen, umbenennen, löschen, Ordner anlegen (Rechtsklick)
- Dateien vom eigenen Computer öffnen und dort speichern
- Offene Tabs bleiben im Browser erhalten, auch nach dem Neuladen der Seite
- Keine Internetverbindung nötig: Alle Bibliotheken (CodeMirror, xterm.js) liegen im Ordner `web/vendor`

Nicht enthalten (im Gegensatz zu Thonny): Debugger, Plotter, Firmware-Installation, lokales Python.

## Voraussetzungen auf den Rechnern der Nutzer

- **Google Chrome, Microsoft Edge** (ab Version 89) oder **Firefox** (ab Version 151) unter Windows,
  macOS, Linux oder ChromeOS. Safari, iPads und iPhones unterstützen Web Serial **nicht**, Android nur
  eingeschränkt.
- **Firefox** hat drei Besonderheiten:
  - Vor der ersten Geräteauswahl erscheint ein zusätzlicher Hinweis, der bestätigt werden muss.
  - Über eine **IP-Adresse** (z. B. `https://192.168.1.153:8443/`) verweigert Firefox den Zugriff
    („SitePermsAddons install disallowed when the host is an IP address“). Die Seite muss über einen
    **Namen** aufgerufen werden, z. B. `https://thonny-web.lan:8443/`. Den Namen im Heimnetz-Router
    oder in `/etc/hosts` eintragen und beim Server mit `--name` angeben (siehe unten).
  - Sind Firefox-Unternehmensrichtlinien aktiv (`about:policies` zeigt „Aktiv“, bei Fedora üblich), ist
    Web Serial gesperrt. Freischalten mit `"DefaultSerialGuardSetting": 3` in
    `/etc/firefox/policies/policies.json` (Linux), dann Firefox neu starten.
  Unter Linux darf der Browser kein Flatpak ohne Gerätezugriff sein
  (`flatpak override --user --device=all <App-ID>`).
- MicroPython muss auf dem Board installiert sein (wie bei Thonny).
- Thonny und andere Programme, die das Board verwenden, müssen geschlossen sein. Es darf immer nur
  ein Programm bzw. Browser-Tab mit dem Board verbunden sein.
- Unter Linux braucht der Benutzer Zugriff auf die serielle Schnittstelle (Gruppe `dialout`).

## Schnellstart ohne Server

Thonny-Web lässt sich auch ganz ohne Server starten:

1. Auf GitHub **Code → Download ZIP** wählen und die ZIP-Datei entpacken.
2. Im Ordner `web` die Datei **`index.html`** in Chrome, Edge oder Firefox öffnen (Doppelklick oder ins
   Browserfenster ziehen).

Für Dateien, die direkt vom eigenen Rechner geöffnet werden (`file://`), erlaubt der Browser Web Serial
ohne HTTPS. Alles läuft dann lokal und ohne Internetverbindung. Updates muss man in diesem Fall selbst
herunterladen. Wenn die Datei nicht im richtigen Browser aufgeht: Rechtsklick → Öffnen mit.

Ein Server lohnt sich, wenn viele Personen Thonny-Web nutzen sollen, ohne es selbst herunterzuladen.

## Wichtig: HTTPS (nur beim Betrieb über einen Server)

Browser erlauben Web Serial nur auf Seiten mit **HTTPS** oder auf `http://localhost`. Über
`http://192.168.x.x` ist der USB-Zugriff gesperrt. Dafür gibt es drei Lösungen:

1. **Eigene Zertifizierungsstelle (Standard von `server.py`)**: Beim ersten Start erzeugt der Server
   eine kleine lokale Zertifizierungsstelle (`cert/ca.pem`) und damit ein Server-Zertifikat für die
   angegebenen Namen/IPs. Auf jedem Rechner wird **einmal** das CA-Zertifikat importiert. Es lässt
   sich direkt vom Server laden: **`https://<server>:8443/thonny-web-ca.crt`**. Die Warnung beim
   ersten Aufruf dafür einmal bestätigen. Danach ist die Seite ohne Warnung erreichbar.
   - **Firefox:** `about:preferences#privacy` → Zertifikate anzeigen → Reiter **Zertifizierungsstellen**
     → Importieren → „Dieser CA vertrauen, um Websites zu identifizieren“. Eine früher angelegte
     Ausnahme im Reiter **Server** löschen.
   - **Chrome/Edge unter Windows:** Doppelklick auf die Datei → Zertifikat installieren →
     „Vertrauenswürdige Stammzertifizierungsstellen“.
   - **Chrome/Edge unter Linux (Fedora):**
     `sudo cp thonny-web-ca.crt /etc/pki/ca-trust/source/anchors/ && sudo update-ca-trust`
     (Debian/Ubuntu: nach `/usr/local/share/ca-certificates/` kopieren, `sudo update-ca-certificates`).
   - **macOS:** Doppelklick → Schlüsselbundverwaltung → Zertifikat auf „Immer vertrauen“ stellen.
   - Viele Rechner auf einmal: über eine Geräteverwaltung oder Gruppenrichtlinie verteilen.

   Ändert sich die IP bzw. der Name (`--name`), erzeugt der Server nur das Server-Zertifikat neu. Die
   CA bleibt gleich, ein neuer Import ist nicht nötig.
2. **Echtes Zertifikat**: Gibt es einen Domainnamen mit gültigem Zertifikat (z. B. über einen
   Reverse-Proxy), kann man es mit `--cert` und `--key` angeben oder die Seite hinter den vorhandenen Proxy hängen.
3. **Ausnahme im Browser** (praktisch bei verwalteten Rechnern): mit der Chrome-/Edge-Richtlinie
   `OverrideSecurityRestrictionsOnInsecureOrigin` und dem Wert `http://<server>:8080`. Einzelne Rechner
   gehen auch über `chrome://flags/#unsafely-treat-insecure-origin-as-secure` (bzw. `edge://flags/…`).
   Dann den Server mit `--http` starten.

## Server starten

### Variante A: direkt mit Python (ab 3.8, keine weiteren Pakete)

```bash
python3 server.py --name 192.168.1.82          # Server-IP bzw. -Name angeben
# → https://192.168.1.82:8443/
```

Optionen: `--port 8443`, `--http` (ohne HTTPS, Standard-Port 8080), `--cert` und `--key` für ein
eigenes Zertifikat, `--name` mehrfach für mehrere Namen/IPs, `--quiet`.

### Variante B: Docker

In `docker-compose.yml` den Namen und die IP des Servers eintragen (für Firefox ist ein Name nötig,
siehe oben), z. B. `"--name", "thonny-web.lan", "--name", "192.168.1.153"`, dann:

```bash
docker compose up -d --build
```

Die Zertifikate landen im Ordner `cert/` und bleiben bei Updates erhalten. Ein Server, der noch ein
Zertifikat aus einer älteren Version hat, erzeugt beim nächsten Start automatisch die neue CA. Dann
muss `thonny-web-ca.crt` einmal neu importiert werden.

### Variante C: beliebiger Webserver

Der Ordner `web/` besteht nur aus statischen Dateien. Man kann ihn auch mit einem vorhandenen
Webserver ausliefern (nginx, Apache, Webspace …), solange HTTPS aktiv ist.

## Bedienung

| Taste | Funktion |
|---|---|
| F5 | Programm auf dem Board ausführen |
| Strg+F2 oder Strg+C in der Shell | Programm stoppen |
| Strg+S / Strg+Umschalt+S | Speichern / Speichern unter |
| Strg+O | Datei vom Computer öffnen |
| Strg+/ | Zeilen aus- und einkommentieren |
| Tab / Umschalt+Tab | Einrücken / Ausrücken |

Beim ersten Klick auf **Verbinden** fragt der Browser, welches Gerät verwendet werden soll. Beim Pico
heißt der Eintrag „Board in FS mode“, beim ESP32 meist „CP2102“, „USB Serial“ oder „USB JTAG/serial
debug unit“. Danach verbindet sich die Seite automatisch wieder, wenn das Board neu eingesteckt wird.

**main.py** startet automatisch, sobald das Board Strom bekommt (wie bei Thonny). Beim Verbinden wird ein
laufendes `main.py` unterbrochen.

## Unterstützte Boards

In der Geräteauswahl erscheinen Boards mit diesen USB-Chips:

| Board / USB-Chip | USB-Hersteller-ID |
|---|---|
| Raspberry Pi Pico, Pico W, Pico 2 | `2E8A` |
| ESP32-S2/S3/C3/C6 mit eigenem USB-Anschluss | `303A` |
| ESP32-Boards mit Silicon Labs CP210x | `10C4` |
| ESP32-Boards mit WCH CH340/CH343/CH9102 | `1A86` |
| Boards mit FTDI-Chip | `0403` |

Ein Board mit einem anderen Chip lässt sich über **⋯ → Mit anderem USB-Gerät verbinden …** auswählen.

Besonderheiten beim ESP32:

- Viele ESP32-Boards starten beim Verbinden einmal neu (Auto-Reset-Schaltung an DTR/RTS). Thonny-Web
  setzt beide Leitungen auf „aus“, damit das Board normal läuft und nicht im Flash-Modus landet.
- Unter Windows brauchen CH340- und CP210x-Chips eventuell einen Treiber des Herstellers.
- Code und Dateien werden im „raw paste mode“ mit Flusskontrolle übertragen (MicroPython ab 1.14),
  damit über den USB-Seriell-Chip keine Zeichen verloren gehen. Ältere Firmware wird erkannt und ohne
  diesen Modus angesprochen.

## Technik

- `web/pico.js`: Kommunikation mit MicroPython über die normale REPL, die „raw REPL“ (Strg+A) und
  den „raw paste mode“ mit Flusskontrolle, wie bei Thonny und mpremote. Dateien werden hex-codiert übertragen, deshalb funktionieren Umlaute
  und Binärdateien.
- `web/app.js`: Oberfläche (Editor, Tabs, Shell, Dateien, Variablen)
- `server.py`: statischer HTTPS-Server, erzeugt bei Bedarf eine lokale CA und ein Server-Zertifikat mit openssl

Getestet mit einem MicroPython-Emulator als Pico und als ESP32, mit und ohne raw paste mode
(Verbinden, Ausführen, `input()`, Fehler, Stopp, REPL, Dateien speichern/öffnen/umbenennen/löschen,
Ordner, Umlaute/Emoji, große Dateien). Vor dem Einsatz bitte einmal mit echten Boards ausprobieren.

## Lizenzen

Eigener Code, angelehnt an Bedienung und Aussehen von Thonny (MIT-Lizenz, thonny.org). Enthaltene
Bibliotheken: CodeMirror 5 (MIT) und xterm.js (MIT), siehe `web/vendor/*/LICENSE`.
