#!/usr/bin/env python3
"""
Thonny-Web – kleiner Webserver.

Liefert nur statische Dateien aus dem Ordner "web" aus. Das Board wird NICHT vom
Server angesprochen, sondern vom Browser der Nutzer (Web Serial).

Web Serial funktioniert nur in einem "sicheren Kontext", also über HTTPS
(oder http://localhost). Darum startet der Server standardmäßig mit HTTPS und
erzeugt beim ersten Start ein selbstsigniertes Zertifikat (benötigt openssl).

Beispiele:
    python3 server.py                          # HTTPS auf Port 8443
    python3 server.py --name 192.168.1.82      # Zertifikat für diese IP/diesen Namen
    python3 server.py --cert c.pem --key k.pem # eigenes Zertifikat verwenden
    python3 server.py --http --port 8080       # ohne HTTPS (nur localhost oder mit Chrome-Richtlinie)
"""
import argparse
import functools
import http.server
import ipaddress
import os
import shutil
import socket
import ssl
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "web")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".svg": "image/svg+xml",
    }

    def end_headers(self):
        # Neue Versionen sofort ausliefern, aber Revalidierung erlauben
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Permissions-Policy", "serial=(self)")
        super().end_headers()

    def do_GET(self):
        # Zertifikat der lokalen CA zum Herunterladen (öffentlich, enthält keinen Schlüssel)
        if self.path.split("?")[0] == "/thonny-web-ca.crt" and CA_FILE:
            data = open(CA_FILE, "rb").read()
            self.send_response(200)
            self.send_header("Content-Type", "application/x-x509-ca-cert")
            self.send_header("Content-Disposition", 'attachment; filename="thonny-web-ca.crt"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def list_directory(self, path):  # keine Verzeichnislisten
        self.send_error(404)
        return None

    def log_message(self, fmt, *args):
        if not QUIET:
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


QUIET = False
CA_FILE = None


def guess_names():
    names = {"localhost", socket.gethostname()}
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        names.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    names.add("127.0.0.1")
    return sorted(names)


def _openssl(*args):
    subprocess.run(["openssl", *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def make_cert(certdir, names):
    """Lokale Zertifizierungsstelle (CA) + davon unterschriebenes Server-Zertifikat.

    Browser (besonders Firefox) akzeptieren ein Zertifikat nur, wenn es KEIN CA-Zertifikat ist.
    Darum: ca.pem (einmalig, wird auf den Rechnern als vertrauenswürdig importiert) unterschreibt
    cert.pem (für die Namen/IPs des Servers). Ändern sich die Namen, wird nur cert.pem neu erzeugt,
    die CA bleibt – ein erneuter Import ist dann nicht nötig.
    """
    if not shutil.which("openssl"):
        sys.exit("openssl wurde nicht gefunden. Entweder openssl installieren, ein eigenes "
                 "Zertifikat mit --cert/--key angeben oder --http verwenden.")
    ca, ca_key = os.path.join(certdir, "ca.pem"), os.path.join(certdir, "ca-key.pem")
    cert, key = os.path.join(certdir, "cert.pem"), os.path.join(certdir, "key.pem")
    names_file = os.path.join(certdir, "names.txt")
    os.makedirs(certdir, exist_ok=True)

    if not (os.path.exists(ca) and os.path.exists(ca_key)):
        print("Erzeuge lokale Zertifizierungsstelle (cert/ca.pem) …")
        _openssl("req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "3650",
                 "-keyout", ca_key, "-out", ca, "-subj", "/CN=Thonny-Web lokale CA",
                 "-addext", "basicConstraints=critical,CA:TRUE",
                 "-addext", "keyUsage=critical,keyCertSign,cRLSign")
        for f in (cert, key):          # altes Zertifikat (ohne CA) ersetzen
            if os.path.exists(f):
                os.remove(f)

    wanted = "\n".join(names)
    current = open(names_file).read() if os.path.exists(names_file) else None
    if os.path.exists(cert) and os.path.exists(key) and current == wanted:
        return cert, key, ca

    san = []
    for n in names:
        try:
            ipaddress.ip_address(n)
            san.append("IP:" + n)
        except ValueError:
            san.append("DNS:" + n)
    print("Erzeuge Server-Zertifikat für:", ", ".join(names))
    csr, ext = os.path.join(certdir, "server.csr"), os.path.join(certdir, "server.ext")
    with open(ext, "w") as f:
        f.write("basicConstraints=critical,CA:FALSE\n"
                "keyUsage=critical,digitalSignature,keyEncipherment\n"
                "extendedKeyUsage=serverAuth\n"
                "subjectAltName=" + ",".join(san) + "\n")
    _openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr,
             "-subj", "/CN=" + names[0])
    _openssl("x509", "-req", "-in", csr, "-CA", ca, "-CAkey", ca_key, "-CAcreateserial",
             "-out", cert, "-days", "825", "-sha256", "-extfile", ext)
    for f in (csr, ext):
        os.remove(f)
    with open(names_file, "w") as f:
        f.write(wanted)
    return cert, key, ca


def main():
    global QUIET
    ap = argparse.ArgumentParser(description="Thonny-Web Webserver")
    ap.add_argument("--host", default="0.0.0.0", help="Adresse (Standard: alle)")
    ap.add_argument("--port", type=int, default=None, help="Port (Standard: 8443, mit --http 8080)")
    ap.add_argument("--http", action="store_true", help="ohne HTTPS ausliefern")
    ap.add_argument("--cert", help="Zertifikat (PEM)")
    ap.add_argument("--key", help="privater Schlüssel (PEM)")
    ap.add_argument("--name", action="append", help="Hostname/IP fürs selbstsignierte Zertifikat (mehrfach möglich)")
    ap.add_argument("--quiet", action="store_true", help="keine Zugriffe protokollieren")
    a = ap.parse_args()
    QUIET = a.quiet

    port = a.port or (8080 if a.http else 8443)
    handler = functools.partial(Handler, directory=WEB)
    httpd = http.server.ThreadingHTTPServer((a.host, port), handler)

    scheme = "http"
    if not a.http:
        if a.cert:
            cert, key = a.cert, a.key or a.cert
        else:
            names = a.name or guess_names()
            # Name, unter dem die Seite aufgerufen wird, zuerst (CN)
            names = sorted(set(names), key=lambda n: (n in ("localhost", "127.0.0.1"), names.index(n)))
            cert, key, ca = make_cert(os.path.join(HERE, "cert"), names)
            global CA_FILE
            CA_FILE = ca
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print(f"Thonny-Web läuft: {scheme}://<server-adresse>:{port}/")
    for n in (a.name or guess_names()):
        print(f"   {scheme}://{n}:{port}/")
    if CA_FILE:
        print(f"Zertifikat zum Importieren im Browser: {scheme}://<server-adresse>:{port}/thonny-web-ca.crt")
    print("Beenden mit Strg+C")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
