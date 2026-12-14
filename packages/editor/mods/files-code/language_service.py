"""Keep the selected language engine and its open document alive between editor requests."""
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time


IDLE_SECONDS = 180


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        service = self.server
        if not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + service.secret):
            self.send_error(403)
            return
        if self.path not in ("/query", "/close", "/keep"):
            self.send_error(404)
            return
        service.last_used = time.monotonic()
        try:
            if self.path == "/query":
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 32 * 1024 * 1024:
                    self.send_error(413)
                    return
                request = json.loads(self.rfile.read(size))
                result = document_request(service.session, request, *service.document)
            else:
                service.closing = self.path == "/close"
                result = None
            reply = {"result": result}
        except Exception as error:
            reply = {"error": str(error)}
        body = json.dumps(reply, separators=(",", ":")).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def setup(self):
        super().setup()
        self.connection.settimeout(8)


def serve(args):
    root, file, config, *extra = args
    with HTTPServer(("127.0.0.1", 0), Handler) as service:
        service.session = LspSession()
        service.document = (Path(root), Path(file), json.loads(config), extra)
        service.secret = secrets.token_hex(32)
        service.last_used = time.monotonic()
        service.closing = False
        service.timeout = 5
        print(json.dumps({"url": f"http://127.0.0.1:{service.server_port}", "token": service.secret}), flush=True)
        sys.stdout.close()
        try:
            while not service.closing and time.monotonic() - service.last_used < IDLE_SECONDS:
                service.handle_request()
        finally:
            service.session.close()


def launch(command, program=None):
    detached = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    child = subprocess.Popen([sys.executable, "-IB", *command], stdin=subprocess.PIPE if program else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **detached)
    if program:
        child.stdin.write(program.encode())
        child.stdin.close()
    line = child.stdout.readline()
    child.stdout.close()
    if not line:
        raise RuntimeError("Could not start the editor language service.")
    print(line.decode().strip())


if __name__ == "__main__":
    if sys.argv[1] == "remote-start":
        # A remote machine need not have the mod installed. The parent passes the bundled script once.
        launch(["-", "serve", *sys.argv[2:]], REMOTE_PROGRAM)
    elif sys.argv[1] == "start":
        launch([__file__, "serve", *sys.argv[2:]])
    else:
        if "LspSession" not in globals():
            sys.path.insert(0, str(Path(__file__).parent))
            from definition import LspSession, document_request
        serve(sys.argv[2:])
