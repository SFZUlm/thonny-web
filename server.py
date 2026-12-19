#!/usr/bin/env python3
"""
Thonny-Web – kleiner Webserver für die Schule.

Liefert nur statische Dateien aus dem Ordner "web" aus. Das Board wird NICHT vom
Server angesprochen, sondern vom Browser der Schülerinnen und Schüler (Web Serial).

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

    def list_directory(self, path):  # keine Verzeichnislisten
        self.send_error(404)
        return None

    def log_message(self, fmt, *args):
        if not QUIET:
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


QUIET = False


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


def make_cert(cert, key, names):
    if not shutil.which("openssl"):
        sys.exit("openssl wurde nicht gefunden. Entweder openssl installieren, ein eigenes "
                 "Zertifikat mit --cert/--key angeben oder --http verwenden.")
    san = []
    for n in names:
        try:
            ipaddress.ip_address(n)
            san.append("IP:" + n)
        except ValueError:
            san.append("DNS:" + n)
    print("Erzeuge selbstsigniertes Zertifikat für:", ", ".join(names))
    subprocess.run([
        "openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
        "-days", "3650", "-keyout", key, "-out", cert,
        "-subj", "/CN=" + names[0],
        "-addext", "subjectAltName=" + ",".join(san),
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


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
        cert = a.cert or os.path.join(HERE, "cert", "cert.pem")
        key = a.key or os.path.join(HERE, "cert", "key.pem")
        if not a.cert and not (os.path.exists(cert) and os.path.exists(key)):
            os.makedirs(os.path.dirname(cert), exist_ok=True)
            make_cert(cert, key, a.name or guess_names())
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        scheme = "https"

    print(f"Thonny-Web läuft: {scheme}://<server-adresse>:{port}/")
    for n in (a.name or guess_names()):
        print(f"   {scheme}://{n}:{port}/")
    print("Beenden mit Strg+C")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
