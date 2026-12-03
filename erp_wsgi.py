import io
import json
import sqlite3
import threading
from email.message import Message
from http import HTTPStatus

import server
from auth import AuthManager
from erp import ERP


_initialize_lock = threading.Lock()


def _ensure_services():
    if server.erp is not None and server.auth is not None:
        return
    with _initialize_lock:
        if server.erp is not None and server.auth is not None:
            return
        import os

        if not (
            os.environ.get("SUPABASE_DB_URL")
            or os.environ.get("DATABASE_URL")
            or os.environ.get("POSTGRES_URL")
        ):
            raise RuntimeError(
                "Set SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL in Vercel Production."
            )
        erp = ERP()
        server.erp = erp
        server.auth = AuthManager(erp)


class _WSGIRequestHandler(server.Handler):
    def __init__(self, environ):
        self.environ = environ
        self.headers = Message()
        for key, value in environ.items():
            if key.startswith("HTTP_"):
                name = key[5:].replace("_", "-")
                self.headers[name] = value
        self.headers["Host"] = environ.get(
            "HTTP_HOST",
            environ.get("SERVER_NAME", "")
            + (f":{environ['SERVER_PORT']}" if environ.get("SERVER_PORT") else ""),
        )
        if environ.get("CONTENT_TYPE"):
            self.headers["Content-Type"] = environ["CONTENT_TYPE"]
        if environ.get("CONTENT_LENGTH"):
            self.headers["Content-Length"] = environ["CONTENT_LENGTH"]
        self.command = environ.get("REQUEST_METHOD", "GET").upper()
        self.path = environ.get("PATH_INFO", "/")
        if environ.get("QUERY_STRING"):
            self.path += "?" + environ["QUERY_STRING"]
        self.requestline = f"{self.command} {self.path} HTTP/1.1"
        self.request_version = "HTTP/1.1"
        self.client_address = (environ.get("REMOTE_ADDR", ""), 0)
        self.rfile = environ["wsgi.input"]
        self.wfile = io.BytesIO()
        self._status = 500
        self._response_headers = []

    def send_response(self, code, message=None):
        self._status = code

    def send_header(self, keyword, value):
        self._response_headers.append((keyword, str(value)))

    def end_headers(self):
        pass

    def log_error(self, fmt, *args):
        print(fmt % args)


def app(environ, start_response):
    try:
        request = _WSGIRequestHandler(environ)
        if request.path.split("?", 1)[0].startswith("/api/"):
            _ensure_services()
        handler = {
            "GET": request.do_GET,
            "POST": request.do_POST,
            "DELETE": request.do_DELETE,
        }.get(request.command)
        if handler:
            handler()
        else:
            request.send_json(405, {"error": "Method not allowed"})
        status = HTTPStatus(request._status)
        body = request.wfile.getvalue()
        headers = request._response_headers
    except (sqlite3.Error, OSError) as exc:
        print(f"Vercel request failed: {exc}")
        status = HTTPStatus.SERVICE_UNAVAILABLE
        body = json.dumps(
            {"error": "The service is temporarily unavailable"},
            separators=(",", ":"),
        ).encode("utf-8")
        headers = [
            ("Content-Type", "application/json; charset=utf-8"),
            ("Content-Length", str(len(body))),
            ("Cache-Control", "no-store"),
        ]
    except RuntimeError as exc:
        print(f"Vercel request failed: {exc}")
        status = HTTPStatus.SERVICE_UNAVAILABLE
        message = (
            "The ERP database is not available in this Vercel deployment. Add the Supabase "
            "PostgreSQL connection string as SUPABASE_DB_URL (Production environment), then redeploy."
            if str(exc).startswith("Set SUPABASE_DB_URL")
            else "The service is temporarily unavailable"
        )
        body = json.dumps({"error": message}, separators=(",", ":")).encode("utf-8")
        headers = [
            ("Content-Type", "application/json; charset=utf-8"),
            ("Content-Length", str(len(body))),
            ("Cache-Control", "no-store"),
        ]
    start_response(f"{status.value} {status.phrase}", headers)
    return [body]


application = app
