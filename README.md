# Pico-IDE – MicroPython für den Raspberry Pi Pico im Browser

Eine Web-IDE im Stil von Thonny. Sie läuft zentral auf einem lokael Server, programmiert wird aber
der Pico, der **am Rechner der Schülerin oder des Schülers** steckt. Die Verbindung läuft über
**Web Serial** direkt aus dem Browser. Der Server liefert nur die Webseite aus und sieht den Pico nie.

```
 Schulserver (server.py)  ──HTTPS──►  Browser (Chrome/Edge)  ──USB──►  Raspberry Pi Pico
   liefert nur Dateien aus             Editor, Shell, Dateien            MicroPython
```

## Funktionen

- Editor mit Python-Hervorhebung, Zeilennummern, Tabs, automatischer Einrückung (4 Leerzeichen)
- **Ausführen (F5)** wie in Thonny: Der Interpreter wird neu gestartet und das Skript ausgeführt.
  Die Ausgabe erscheint live in der Shell, `input()` funktioniert, **Stopp** bzw. Strg+C unterbricht.
- Fehlermeldungen in Rot, die Fehlerzeile wird im Editor markiert, dazu ein kurzer **deutscher Hinweis**
  (z. B. bei Einrückungs-, Syntax- oder Namensfehlern)
- **Shell/REPL**: direkt Befehle auf dem Pico eingeben, auch mehrzeiliges Einfügen
- **Variablen** nach dem Programmlauf
- **Dateien auf dem Pico**: anzeigen, öffnen (Doppelklick), speichern (z. B. als `main.py`), hochladen,
  herunterladen, umbenennen, löschen, Ordner anlegen (Rechtsklick)
- Dateien vom eigenen Computer öffnen und dort speichern
- Offene Tabs bleiben im Browser erhalten, auch nach dem Neuladen der Seite
- Keine Internetverbindung nötig: Alle Bibliotheken (CodeMirror, xterm.js) liegen im Ordner `web/vendor`

Nicht enthalten (im Gegensatz zu Thonny): Debugger, Plotter, Firmware-Installation, lokales Python.

## Voraussetzungen bei den Schülerinnen und Schülern

- **Google Chrome oder Microsoft Edge** (ab Version 89) unter Windows, macOS, Linux oder ChromeOS.
  Firefox, Safari, iPads und Handys unterstützen Web Serial **nicht**.
- MicroPython muss auf dem Pico installiert sein (wie bei Thonny).
- Thonny und andere Programme, die den Pico verwenden, müssen geschlossen sein. Es darf immer nur
  ein Programm bzw. Browser-Tab mit dem Pico verbunden sein.
- Unter Linux braucht der Benutzer Zugriff auf die serielle Schnittstelle (Gruppe `dialout`).

## Wichtig: HTTPS

Browser erlauben Web Serial nur auf Seiten mit **HTTPS** oder auf `http://localhost`. Über
`http://192.168.x.x` ist der Pico-Zugriff gesperrt. Dafür gibt es drei Lösungen:

1. **Selbstsigniertes Zertifikat (Standard von `server.py`)**: Beim ersten Start wird ein Zertifikat
   erzeugt. Damit der Browser nicht warnt, sollte das Zertifikat (`cert/cert.pem`) auf den Schulrechnern
   als vertrauenswürdig hinterlegt werden, z. B. über die Geräteverwaltung bzw. IServ oder per
   Gruppenrichtlinie. Ohne diesen Schritt muss jede Schülerin und jeder Schüler die Warnung
   „Verbindung ist nicht privat“ einmal bestätigen. Ob Web Serial danach funktioniert, bitte vorher
   mit einem Rechner testen.
2. **Echtes Zertifikat**: Hat die Schule einen Domainnamen mit gültigem Zertifikat (z. B. über einen
   Reverse-Proxy), kann man es mit `--cert` und `--key` angeben oder die Seite hinter den vorhandenen Proxy hängen.
3. **Ausnahme im Browser** (praktisch bei verwalteten Schulrechnern): mit der Chrome-/Edge-Richtlinie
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

In `docker-compose.yml` die IP bzw. den Namen des Servers eintragen, dann:

```bash
docker compose up -d --build
```

Das Zertifikat landet im Ordner `cert/` und bleibt bei Updates erhalten.

### Variante C: beliebiger Webserver

Der Ordner `web/` besteht nur aus statischen Dateien. Man kann ihn auch mit einem vorhandenen
Webserver ausliefern (nginx, Apache, IServ-Webspace …), solange HTTPS aktiv ist.

## Bedienung

| Taste | Funktion |
|---|---|
| F5 | Programm auf dem Pico ausführen |
| Strg+F2 oder Strg+C in der Shell | Programm stoppen |
| Strg+S / Strg+Umschalt+S | Speichern / Speichern unter |
| Strg+O | Datei vom Computer öffnen |
| Strg+/ | Zeilen aus- und einkommentieren |
| Tab / Umschalt+Tab | Einrücken / Ausrücken |

Beim ersten Klick auf **Verbinden** fragt der Browser, welches Gerät verwendet werden soll. Dort den
„Board in FS mode“ bzw. Pico-Eintrag auswählen. Danach verbindet sich die Seite automatisch wieder,
wenn der Pico neu eingesteckt wird.

**main.py** startet automatisch, sobald der Pico Strom bekommt (wie bei Thonny). Beim Verbinden wird ein
laufendes `main.py` unterbrochen.

## Technik

- `web/pico.js`: Kommunikation mit MicroPython über die normale REPL und die „raw REPL“ (Strg+A),
  wie bei Thonny und mpremote. Dateien werden hex-codiert übertragen, deshalb funktionieren Umlaute
  und Binärdateien.
- `web/app.js`: Oberfläche (Editor, Tabs, Shell, Dateien, Variablen)
- `server.py`: statischer HTTPS-Server, erzeugt bei Bedarf ein Zertifikat mit openssl

Getestet mit einem MicroPython-Emulator (Verbinden, Ausführen, `input()`, Fehler, Stopp, REPL,
Dateien speichern/öffnen/umbenennen/löschen, Ordner, Umlaute/Emoji, große Dateien). Vor dem
Unterrichtseinsatz bitte einmal mit einem echten Pico ausprobieren.

## Lizenzen

Eigener Code, angelehnt an Bedienung und Aussehen von Thonny (MIT-Lizenz, thonny.org). Enthaltene
Bibliotheken: CodeMirror 5 (MIT) und xterm.js (MIT), siehe `web/vendor/*/LICENSE`.
