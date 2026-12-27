"""Forward only the approved model protocol to a private, operator-pinned IP."""
import http.client
import ipaddress
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TARGET = ipaddress.IPv4Address(os.environ["DGX_IP"])
PORT = int(os.environ["DGX_PORT"])
MODEL = "DeepSeek-V4.1-Flash-1214"
if not any(TARGET in ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")):
    raise SystemExit("DGX_IP must be a private address")
if not 1 <= PORT <= 65535 or os.environ["DGX_NO_LOGS_OR_PROMPT_CACHE"] != "confirmed":
    raise SystemExit("The endpoint and data policy must be confirmed")


class LocalModel(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        self.forward("POST", "/v1/chat/completions")

    def do_GET(self):
        self.forward("GET", "/v1/models")

    def forward(self, method, route):
        if self.path != route or self.headers.get("Transfer-Encoding"):
            self.send_error(403)
            return
        upstream = http.client.HTTPConnection(str(TARGET), PORT, timeout=180)
        try:
            headers = {"Content-Type": "application/json", "Cache-Control": "no-store"}
            if os.getenv("DGX_API_KEY"):
                headers["Authorization"] = "Bearer " + os.environ["DGX_API_KEY"]
            payload = None
            if method == "POST":
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 2**21:
                    raise ValueError()
                body = json.loads(self.rfile.read(size))
                if body.get("model") != MODEL or body.get("store") or body.get("prompt_cache_key"):
                    raise ValueError()
                payload = json.dumps(body).encode()
            upstream.request(method, route, payload, headers)
            response = upstream.getresponse()
            if response.status != 200:
                self.send_error(502)
                return
            self.send_response(200)
            self.send_header("Content-Type", response.getheader("Content-Type", "application/json"))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            for chunk in iter(lambda: response.read1(65536), b""):
                self.wfile.write(chunk)
        except (ValueError, AttributeError, OSError, http.client.HTTPException):
            self.send_error(502)
        finally:
            upstream.close()


ThreadingHTTPServer(("0.0.0.0", 8123), LocalModel).serve_forever()
