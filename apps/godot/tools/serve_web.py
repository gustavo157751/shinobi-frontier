#!/usr/bin/env python3
"""Serve o export web do Godot na mesma origem da API (dev local).

Uso:
    python3 apps/godot/tools/serve_web.py [--port 5173]
        [--api http://localhost:3000] [--dir apps/godot/export/web]

- Arquivos estáticos do export web.
- Fallback SPA: /verify-email e /reset-password respondem o
  index.html do export, para o clique no link de e-mail abrir o
  jogo e a tela de login consumir o token.
- Proxy reverso de /api/* para a API: navegador, cookie de sessão
  e header Origin ficam todos na mesma origem, que é o que o
  cliente web espera (ver scripts/api_client.gd).

Na porta padrão 5173, a origem casa com o WEB_ORIGIN de dev da API
e os links de e-mail apontam para cá sem mudar nenhuma env.
"""

import argparse
import http.client
import mimetypes
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

SPA_PATHS = {"/verify-email", "/reset-password"}
HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "content-length",
}

mimetypes.add_type("application/wasm", ".wasm")


def make_handler(export_dir: str, api_base: str):
    api = urlsplit(api_base)

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

        def do_GET(self):
            self._handle()

        def do_POST(self):
            self._handle()

        def do_PUT(self):
            self._handle()

        def do_PATCH(self):
            self._handle()

        def do_DELETE(self):
            self._handle()

        def _handle(self):
            path = urlsplit(self.path).path
            if path == "/api" or path.startswith("/api/"):
                self._proxy()
            else:
                self._static(path)

        def _static(self, path: str):
            if path in SPA_PATHS or path == "/":
                rel = "index.html"
            else:
                rel = path.lstrip("/")
            full = os.path.normpath(os.path.join(export_dir, rel))
            if not full.startswith(os.path.abspath(export_dir)) or not os.path.isfile(full):
                self.send_error(404, "Not Found")
                return
            with open(full, "rb") as fh:
                body = fh.read()
            content_type = mimetypes.guess_type(full)[0] or "application/octet-stream"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)

        def _proxy(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            headers = {
                key: value
                for key, value in self.headers.items()
                if key.lower() not in HOP_HEADERS
            }
            conn_cls = (
                http.client.HTTPSConnection
                if api.scheme == "https"
                else http.client.HTTPConnection
            )
            conn = conn_cls(api.hostname, api.port, timeout=30)
            try:
                conn.request(self.command, self.path, body=body, headers=headers)
                resp = conn.getresponse()
                data = resp.read()
            except OSError as exc:
                self.send_error(502, f"API inacessível em {api_base}: {exc}")
                return
            finally:
                conn.close()
            self.send_response(resp.status, resp.reason)
            for key, value in resp.getheaders():
                if key.lower() in HOP_HEADERS:
                    continue
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5173)
    parser.add_argument("--api", default="http://localhost:3000")
    parser.add_argument(
        "--dir",
        default=os.path.join(os.path.dirname(__file__), "..", "export", "web"),
        help="pasta do export web (padrão: apps/godot/export/web)",
    )
    args = parser.parse_args()
    export_dir = os.path.abspath(args.dir)
    if not os.path.isfile(os.path.join(export_dir, "index.html")):
        print(
            f"index.html não encontrado em {export_dir} — "
            "exporte o preset Web da Godot antes (Project > Export).",
            file=sys.stderr,
        )
        return 1
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(export_dir, args.api))
    print(f"Shinobi Frontier web em http://localhost:{args.port} (API via proxy: {args.api})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
