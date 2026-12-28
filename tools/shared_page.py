#!/usr/bin/env python3
"""The shared page as this checkout would publish it: web/ from here, data/ from the live site.

For looking at a change to the page on real data without building a site first:

    python3 tools/shared_page.py [port]        then open http://127.0.0.1:8836

There is no /api here, so the page takes the shared site's path (web/js/static.js). Read-only.
"""
import os
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

LIVE = "https://21e8-miner.github.io/meridian"
WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")


class Page(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=WEB, **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.send_error(404)
        if not self.path.startswith("/data/"):
            return super().do_GET()
        ask = urllib.request.Request(LIVE + self.path, headers={"Accept-Encoding": "gzip", "User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(ask, timeout=30) as r:
                code, body, kind, enc = 200, r.read(), r.headers.get("Content-Type"), r.headers.get("Content-Encoding")
        except urllib.error.HTTPError as e:
            code, body, kind, enc = e.code, b"", "text/plain", None
        except OSError:
            code, body, kind, enc = 502, b"", "text/plain", None
        self.send_response(code)
        self.send_header("Content-Type", kind or "application/octet-stream")
        if enc:
            self.send_header("Content-Encoding", enc)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8836
    print(f"http://127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Page).serve_forever()
