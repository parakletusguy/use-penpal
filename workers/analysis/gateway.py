"""Loopback broker for the fixed, isolated PenPal analysis container."""

import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
from threading import BoundedSemaphore


MAX_BYTES = 6 * 1024 * 1024
TOKEN = re.compile(r"[A-Za-z0-9_-]{32,128}")
IMAGE = re.compile(r"(?:[a-z0-9][a-z0-9./:_-]*@)?sha256:[a-f0-9]{64}")


def make_server(token, command, port=8090):
    if not TOKEN.fullmatch(token):
        raise ValueError("Configure a valid analysis worker token.")
    key = ("Bearer " + token).encode("ascii")
    slots = BoundedSemaphore(2)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, status, payload):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Connection", "close")
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def fail(self, status, code):
            self.reply(status, json.dumps({"error": code}).encode("ascii"))

        def do_POST(self):
            self.close_connection = True
            if self.path != "/v1/run":
                self.fail(404, "not-found")
                return
            supplied = self.headers.get("Authorization", "").encode("latin-1")
            if not hmac.compare_digest(key, supplied):
                self.fail(401, "unauthorized")
                return
            if self.headers.get("Content-Type") != "application/json" or self.headers.get("Transfer-Encoding"):
                self.fail(415, "json-required")
                return
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,7}", lengths[0]):
                self.fail(400, "content-length-required")
                return
            length = int(lengths[0])
            if not 0 < length <= MAX_BYTES:
                self.fail(413, "input-too-large")
                return
            if not slots.acquire(blocking=False):
                self.fail(429, "worker-busy")
                return
            try:
                self.connection.settimeout(7)
                payload = self.rfile.read(length)
                if len(payload) != length:
                    self.fail(400, "input-incomplete")
                    return
                process = subprocess.run(command, input=payload, capture_output=True, timeout=27)
                if process.returncode == 2:
                    self.fail(422, "invalid-job")
                elif process.returncode != 0 or not 0 < len(process.stdout) <= MAX_BYTES:
                    self.fail(503, "worker-unavailable")
                else:
                    self.reply(200, process.stdout)
            except (OSError, subprocess.TimeoutExpired):
                self.fail(503, "worker-unavailable")
            finally:
                slots.release()

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main():
    image = os.environ.get("PENPAL_ANALYSIS_IMAGE", "")
    if not IMAGE.fullmatch(image):
        raise SystemExit("Configure PENPAL_ANALYSIS_IMAGE with a verified image digest or local image ID.")
    wrapper = str(Path(__file__).with_name("run-container.sh"))
    command = ["sh", wrapper, image]
    token = os.environ.get("PENPAL_ANALYSIS_WORKER_TOKEN", "")
    port = int(os.environ.get("PENPAL_ANALYSIS_GATEWAY_PORT", "8090"))
    with make_server(token, command, port) as server:
        print(f"Analysis gateway listening on 127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
