"""Static fixture server for the E2E run: tests/fixtures/jobs on 127.0.0.1.

Like `python3 -m http.server`, but threaded with a deep listen backlog: a Jobs search asks
every enabled feed portal at once (up to 8 parallel requests), and the default backlog of 5
resets some of those connections on macOS.

add-auto-apply (D29, Track C) adds the fake ATS pages of tests/fixtures/ats under /ats/:
- GET: an explicit route table. Extensionless paths map to `<path>.html` or `<path>/index.html`;
  Greenhouse 4003 answers 302 to its sign-in page until the sign-in cookie is set; the confirmation
  and thanks pages are shared by the jobs of one ATS.
- POST: the form submits are recorded in memory as `{path, fields: {name: value or file name}, at_ms}`
  and answered like the ATS would (303 to the confirmation, Ashby's success page, and Greenhouse
  4005's 422 with the site's errors on the first POST after a reset).
- Test-only: `GET /ats/_submissions` (`{submissions, touches}`), `POST /ats/_reset`, and the "hand"
  queue (`POST /ats/_hand`, polled by the pages as `GET /ats/_hand?path=`) through which a spec acts
  in the auto-apply Brave window that Playwright cannot reach. `POST /ats/_touch` records the field
  NAMES (never values) changed on the off-site page, for the domain guard.

job-index adds fake company job boards: the JSON files under /search/ (Greenhouse, Lever, Ashby,
Workable and SmartRecruiters boards of fictional companies) are served with a weak ETag and
answer `If-None-Match` with 304, like the real board APIs. Each GET of a JSON file is recorded as
`{path, ua, cookie, referer}` (the User-Agent and whether a cookie or referrer was sent, never a
query string or another header): `GET /_requests` lists them, `DELETE /_requests` clears them.

job-index phase E adds fake aggregator APIs (fictional listings): `GET /search/adzuna/in/search/1`
answers adzuna-in.json when `app_id` and `app_key` are the fake test key and 401 otherwise;
`POST /search/jooble/api/<key>` answers jooble.json for the fake key and 403 otherwise. Each call
is recorded as `{path, params, ua, cookie, key_ok}` with the parameter NAMES only (never a value,
so no key is ever kept): `GET /_aggregators` lists them, `DELETE /_aggregators` clears them.

It writes nothing to disk, keeps everything in memory, listens on 127.0.0.1 only, and logs request
paths only (never a query string or a value).

`python3 e2e/fixture-server.py --self-test` checks every route.
"""
import email.parser
import hashlib
import email.policy
import functools
import http.client
import http.server
import json
import secrets
import sys
import threading
import time
import urllib.parse
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
MAX_BODY = 12 * 1024 * 1024

GH = "/ats/greenhouse/demo-robotics"
# Fake aggregator keys (test-only, not secrets).
ADZUNA_FAKE = ("fake-app-id", "fake-app-key-0123")
JOOBLE_FAKE = "fake-jooble-key-4567"
GH_JOBS = ("4001", "4002", "4003", "4005")
LEVER = "/ats/lever/demo-robotics"
LEVER_POSTINGS = ("0001", "0002")
ASHBY_APP = "/ats/ashby/demo-robotics/7d1e-0001/application"
WORKABLE_APPLY = "/ats/workable/demo-robotics/j/ABC123/apply/"
OFFSITE_SUBMIT = "/ats/offsite/careers/submit"
# apply-agent: the generic careers form posts here and lands on its thanks page.
GENERIC_SUBMIT = "/ats/generic/demo-robotics/apply/submit"
GENERIC_THANKS = "/ats/generic/demo-robotics/apply/thanks"
HAND_ACTIONS = {"clear_captcha", "sign_in", "set", "submit", "navigate"}
SESSION_COOKIE = "ats_session"

PHONE_ERROR = "Phone number is invalid."
ERRORS_BOX = (
    '<div id="error_explanation" role="alert"><h2>1 error prevented your application from being submitted:</h2>'
    f"<ul><li>{PHONE_ERROR}</li></ul></div>"
)
PHONE_ERROR_MSG = f'<p class="field-error-msg" data-for="phone">{PHONE_ERROR}</p>'


class State:
    """Everything the /ats/ routes remember, in memory only."""

    def __init__(self):
        self.lock = threading.Lock()
        self.reset()

    def reset(self):
        self.submissions = []
        self.touches = []
        self.hand = []
        self.posts_4005 = 0
        self.requests = []
        # A new session value signs out every browser profile that signed in before the reset.
        self.session = secrets.token_hex(8)


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "fixture-server"

    # ------------------------------------------------------------------------ logging: paths only
    @staticmethod
    def log_line(method, raw_path, status):
        path = urllib.parse.urlsplit(raw_path).path
        # A Jooble key is part of its path: never logged.
        if path.startswith("/search/jooble/api/"):
            path = "/search/jooble/api/<key>"
        return f"fixture-server {method} {path} {status}"

    def log_request(self, code="-", size="-"):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/ats/_hand":  # the pages poll it; not worth a line each
            return
        sys.stderr.write(self.log_line(self.command, self.path, getattr(code, "value", code)) + "\n")

    @staticmethod
    def error_line(code, message):
        return f"fixture-server: error {code}"

    def log_message(self, format, *args):  # errors from the base class: the code only, never the request line
        code = args[0] if args else "-"
        sys.stderr.write(self.error_line(code, format % args) + "\n")

    # --------------------------------------------------------------------------------- helpers
    @property
    def state(self):
        return self.server.state

    @property
    def ats_dir(self):
        return self.server.ats_dir

    def _send(self, status, body=b"", ctype="text/html; charset=utf-8", headers=()):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status, doc):
        self._send(status, json.dumps(doc), "application/json")

    def _not_found(self):
        self._send(404, "<!doctype html><title>Not found</title><p>Not found.</p>")

    def _redirect(self, status, location, headers=()):
        self._send(status, "", headers=[("Location", location), *headers])

    def _file(self, rel):
        """A page of tests/fixtures/ats by its relative file name, never outside that folder."""
        p = (self.ats_dir / rel).resolve()
        if self.ats_dir not in p.parents or not p.is_file():
            return None
        return p.read_text(encoding="utf-8")

    def _page_for(self, path):
        """GET route table: an /ats/ path to its fixture file name, or None."""
        rel = urllib.parse.unquote(path[len("/ats/"):])
        if "\x00" in rel:
            return None
        segs = rel.split("/")
        if any(s in ("..", ".") or s.startswith("_") or s.startswith(".") or "\\" in s for s in segs):
            return None
        if path.startswith(GH + "/jobs/") and path.endswith("/confirmation") and segs[-2] in GH_JOBS:
            return "greenhouse/demo-robotics/confirmation.html"
        if path.startswith(LEVER + "/") and path.endswith("/thanks") and segs[-2] in LEVER_POSTINGS:
            return "lever/demo-robotics/thanks.html"
        if rel == "" or rel.endswith("/"):
            return rel + "index.html"
        if rel.endswith(".html"):
            return rel
        if (self.ats_dir / (rel + ".html")).is_file():
            return rel + ".html"
        return rel + "/index.html"

    def _cookie(self, name):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return v
        return None

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n < 0 or n > MAX_BODY:
            raise ValueError("too large")
        return self.rfile.read(n) if n else b""

    def _form(self, body):
        """The posted fields: values, or the chosen file's name for a file part."""
        ctype = self.headers.get("Content-Type") or ""
        fields = {}

        def put(name, value):
            if name in fields:
                prev = fields[name]
                fields[name] = (prev if isinstance(prev, list) else [prev]) + [value]
            else:
                fields[name] = value

        if ctype.startswith("multipart/form-data"):
            msg = email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(
                b"Content-Type: " + ctype.encode("latin-1") + b"\r\n\r\n" + body
            )
            if not msg.is_multipart():
                raise ValueError("multipart without parts")
            for part in msg.iter_parts():
                name = part.get_param("name", header="content-disposition")
                if not name:
                    continue
                if "filename" in (part.get("Content-Disposition") or ""):
                    put(name, part.get_filename() or "")
                else:
                    put(name, (part.get_payload(decode=True) or b"").decode("utf-8", "replace"))
        else:
            for k, v in urllib.parse.parse_qsl(body.decode("utf-8", "replace"), keep_blank_values=True):
                put(k, v)
        return fields

    def _record(self, path, body):
        fields = self._form(body)  # ValueError: a malformed body, answered 400 by do_POST
        with self.state.lock:
            self.state.submissions.append({"path": path, "fields": fields, "at_ms": int(time.time() * 1000)})

    # ------------------------------------------------------------------------------------ GET
    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/ats" or url.path.startswith("/ats/"):
            return self._ats_get(url)
        if url.path == "/_requests":
            with self.state.lock:
                return self._json(200, {"requests": list(self.state.requests)})
        if url.path == "/_aggregators":
            with self.state.lock:
                return self._json(200, {"calls": list(getattr(self.state, "aggregator_calls", []))})
        if url.path.startswith("/search/adzuna/"):
            q = dict(urllib.parse.parse_qsl(url.query))
            ok = (q.get("app_id"), q.get("app_key")) == ADZUNA_FAKE
            self._agg_record(url.path, sorted(q.keys()), ok)
            if not ok:
                return self._json(401, {"exception": "AUTH_FAIL", "display": "Authorisation failed"})
            return self._send(200, (FIXTURES / "jobs" / "search" / "adzuna-in.json").read_bytes(), "application/json")
        if url.path.endswith(".json"):
            return self._json_file(url)
        return super().do_GET()

    def _agg_record(self, path, params, ok):
        with self.state.lock:
            calls = getattr(self.state, "aggregator_calls", None)
            if calls is None:
                calls = self.state.aggregator_calls = []
            calls.append({"path": path, "params": params, "ua": self.headers.get("User-Agent") or "", "cookie": self.headers.get("Cookie") is not None, "key_ok": ok})

    def do_DELETE(self):
        if urllib.parse.urlsplit(self.path).path == "/_aggregators":
            with self.state.lock:
                self.state.aggregator_calls = []
            return self._send(204)
        if urllib.parse.urlsplit(self.path).path == "/_requests":
            with self.state.lock:
                self.state.requests = []
            return self._send(204)
        return self._send(405, "Method not allowed")

    def _json_file(self, url):
        """A JSON fixture with a weak ETag (304 on If-None-Match), recorded without its query."""
        with self.state.lock:
            self.state.requests.append({
                "path": url.path,
                "ua": self.headers.get("User-Agent") or "",
                "cookie": self.headers.get("Cookie") is not None,
                "referer": self.headers.get("Referer") is not None,
            })
        p = Path(self.translate_path(url.path))
        root = Path(self.directory).resolve()
        try:
            p = p.resolve()
        except OSError:
            return self._not_found()
        if root not in p.parents or not p.is_file():
            return self._not_found()
        body = p.read_bytes()
        etag = 'W/"' + hashlib.sha1(body).hexdigest()[:16] + '"'
        if (self.headers.get("If-None-Match") or "") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", etag)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path == "/ats" or url.path.startswith("/ats/"):
            return self._ats_get(url)
        return super().do_HEAD()

    def _ats_get(self, url):
        path = url.path
        if path == "/ats":
            return self._redirect(301, "/ats/")
        if path == "/ats/_submissions":
            with self.state.lock:
                return self._json(200, {"submissions": list(self.state.submissions), "touches": list(self.state.touches), "hand_pending": len(self.state.hand)})
        if path == "/ats/_hand":
            want = dict(urllib.parse.parse_qsl(url.query)).get("path", "")
            with self.state.lock:
                for i, a in enumerate(self.state.hand):
                    if want.startswith(a.get("path") or "/"):
                        del self.state.hand[i]
                        return self._json(200, a)
            return self._json(200, {})
        # 4006 moved to the company's own site: another host (the domain guard). In the E2E run the
        # fixture server is also reachable as localhost:<port>, a different host from 127.0.0.1:<port>.
        host = self.headers.get("Host") or ""
        if path == f"{GH}/jobs/4006" and host.startswith("127.0.0.1:"):
            return self._redirect(302, f"http://localhost:{host.split(':', 1)[1]}/ats/offsite/careers")
        if path == f"{GH}/jobs/4003" and self._cookie(SESSION_COOKIE) != self.state.session:
            return self._redirect(302, f"{GH}/login?next=" + urllib.parse.quote(path, safe="/"))
        rel = self._page_for(path)
        text = self._file(rel) if rel else None
        if text is None:
            return self._not_found()
        return self._send(200, text)

    # ----------------------------------------------------------------------------------- POST
    def do_POST(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path.startswith("/search/jooble/api/"):
            try:
                body = json.loads(self._body() or b"{}")
            except ValueError:
                return self._send(400, "Bad request")
            key = urllib.parse.unquote(url.path.rsplit("/", 1)[-1])
            ok = key == JOOBLE_FAKE
            self._agg_record("/search/jooble/api/<key>", sorted(body.keys()) if isinstance(body, dict) else [], ok)
            if not ok:
                return self._json(403, {"error": "Access Denied"})
            return self._send(200, (FIXTURES / "jobs" / "search" / "jooble.json").read_bytes(), "application/json")
        if not url.path.startswith("/ats/"):
            return self._send(405, "Method not allowed")
        try:
            body = self._body()
        except ValueError:
            return self._send(400, "Bad request")
        try:
            return self._post(url, body)
        except ValueError:
            return self._send(400, "Bad request")

    def _post(self, url, body):
        path = url.path
        st = self.state

        if path == "/ats/_reset":
            with st.lock:
                st.reset()
            return self._send(204)
        if path in ("/ats/_hand", "/ats/_touch") and not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self._send(415, "JSON only")
        if path == "/ats/_hand":
            try:
                a = json.loads(body or b"{}")
            except ValueError:
                a = None
            ok = isinstance(a, dict) and a.get("action") in HAND_ACTIONS
            if ok and a["action"] == "set":
                ok = isinstance(a.get("name"), str) and isinstance(a.get("value"), str)
            if ok and a["action"] == "navigate":
                host = urllib.parse.urlsplit(str(a.get("to", ""))).hostname
                ok = host in ("127.0.0.1", "localhost")  # the fixture server only, never a real site
            if ok and a.get("path") is not None:
                ok = isinstance(a["path"], str) and a["path"].startswith("/ats/")
            if not ok:
                return self._json(400, {"error": "unknown hand action"})
            with st.lock:
                st.hand.append(a)
            return self._send(204)
        if path == "/ats/_touch":
            try:
                t = json.loads(body or b"{}")
            except ValueError:
                t = {}
            with st.lock:
                st.touches.append({k: str(t.get(k, ""))[:200] for k in ("path", "host", "name", "type")})
            return self._send(204)

        # The sign-in form: sets the session cookie, back to `next` (on /ats/ only). Not a submission.
        if path == f"{GH}/login":
            nxt = dict(urllib.parse.parse_qsl(url.query)).get("next", "")
            if not nxt.startswith("/ats/") or nxt.startswith("//"):
                nxt = "/ats/"
            cookie = f"{SESSION_COOKIE}={st.session}; Path=/ats/; SameSite=Lax; HttpOnly"
            return self._redirect(303, nxt, [("Set-Cookie", cookie)])

        for job in GH_JOBS:
            if path == f"{GH}/jobs/{job}/submit":
                self._record(path, body)
                if job == "4005":
                    with st.lock:
                        st.posts_4005 += 1
                        first = st.posts_4005 == 1
                    if first:
                        page = self._file("greenhouse/demo-robotics/jobs/4005.html")
                        page = page.replace("<!--fixture:errors-->", ERRORS_BOX).replace("<!--fixture:error:phone-->", PHONE_ERROR_MSG)
                        return self._send(422, page)
                return self._redirect(303, f"{GH}/jobs/{job}/confirmation")
        for posting in LEVER_POSTINGS:
            if path == f"{LEVER}/{posting}/apply":
                self._record(path, body)
                return self._redirect(303, f"{LEVER}/{posting}/thanks")
        if path == ASHBY_APP:
            self._record(path, body)
            return self._send(200, self._file("ashby/demo-robotics/7d1e-0001/application-success.html"))
        if path == WORKABLE_APPLY:
            self._record(path, body)
            return self._redirect(303, WORKABLE_APPLY + "success/")
        if path == GENERIC_SUBMIT:
            self._record(path, body)
            return self._redirect(303, GENERIC_THANKS)
        if path == OFFSITE_SUBMIT:
            self._record(path, body)
            return self._send(200, "<!doctype html><title>Sent</title><p>Sent to the careers site.</p>")

        rel = self._page_for(path)
        if rel and self._file(rel) is not None:
            return self._send(405, "Method not allowed")
        return self._not_found()


def make_server(port, jobs_dir, ats_dir=None):
    handler = functools.partial(Handler, directory=str(jobs_dir))
    srv = Server(("127.0.0.1", port), handler)
    srv.state = State()
    srv.ats_dir = Path(ats_dir or FIXTURES / "ats").resolve()
    return srv


def main():
    port, directory = int(sys.argv[1]), sys.argv[2]
    ats = sys.argv[3] if len(sys.argv) > 3 else None
    with make_server(port, directory, ats) as httpd:
        httpd.serve_forever()


# --------------------------------------------------------------------------------- self-test
def _multipart(fields, files):
    boundary = "----fixture-self-test-boundary"
    out = []
    for name, value in fields:
        out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    for name, filename, data in files:
        out.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
            f"Content-Type: application/pdf\r\n\r\n".encode() + data + b"\r\n"
        )
    out.append(f"--{boundary}--\r\n".encode())
    return b"".join(out), f"multipart/form-data; boundary={boundary}"


def self_test():
    srv = make_server(0, FIXTURES / "jobs", FIXTURES / "ats")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    checks = []

    def req(method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        c.request(method, path, body=body, headers=headers or {})
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, {k.lower(): v for k, v in r.getheaders()}, data.decode("utf-8", "replace")

    def check(name, cond, detail=""):
        checks.append(name)
        if not cond:
            raise AssertionError(f"self-test: {name} {detail}")

    def post_form(path, fields, files=(), headers=None):
        body, ctype = _multipart(fields, files)
        return req("POST", path, body, {"Content-Type": ctype, **(headers or {})})

    def subs():
        return json.loads(req("GET", "/ats/_submissions")[2])

    pdf = (b"%PDF-1.4 fixture", "Jordan-Sample-Resume.pdf")
    try:
        assert srv.server_address[0] == "127.0.0.1", "listens on 127.0.0.1 only"
        # The job-link fixtures stay at /.
        s, _, b = req("GET", "/jsonld.html")
        check("jobs at /", s == 200 and "JobPosting" in b)

        # Every listing and form path, extensionless, with its markers.
        pages = {
            "/ats/greenhouse/demo-robotics/jobs/4001": ['id="application_form"', 'id="submit_app"', "JobPosting"],
            "/ats/greenhouse/demo-robotics/jobs/4002": ['class="g-recaptcha" data-size="normal"', "JobPosting"],
            "/ats/greenhouse/demo-robotics/jobs/4005": ['id="application_form"', "JobPosting"],
            "/ats/greenhouse/demo-robotics/login": ['type="password"'],
            "/ats/offsite/careers": ['id="application_form"', "/ats/_touch"],
            "/ats/lever/demo-robotics/0001": ["posting-page", "JobPosting"],
            "/ats/lever/demo-robotics/0001/apply": ['id="application-form"', 'id="btn-submit"', 'name="consent[store]"'],
            "/ats/lever/demo-robotics/0002": ["posting-page", "JobPosting"],
            "/ats/lever/demo-robotics/0002/apply": ['contenteditable="true"', "Describe your ideal team"],
            "/ats/ashby/demo-robotics/7d1e-0001": ["JobPosting"],
            "/ats/ashby/demo-robotics/7d1e-0001/application": ['class="ashby-application-form"', "_systemfield_name"],
            "/ats/workable/demo-robotics/j/ABC123/": ["JobPosting", 'data-ui="overview-apply-now"'],
            "/ats/workable/demo-robotics/j/ABC123/apply/": ['data-ui="application-form"', 'data-ui="apply-button"', "QA_9001"],
            "/ats/": ["Fake ATS fixtures"],
        }
        for path, needles in pages.items():
            s, h, b = req("GET", path)
            check(f"GET {path}", s == 200 and h.get("content-type", "").startswith("text/html"), f"status {s}")
            for n in needles:
                check(f"GET {path} has {n}", n in b)
            check(f"GET {path} no-store", "no-store" in h.get("cache-control", ""))

        # Unknown paths and escapes are 404.
        for path in ["/ats/nope", "/ats/greenhouse/demo-robotics/jobs/9999", "/ats/../profile.toml", "/ats/%2e%2e/profile.toml", "/ats/_submissions/x"]:
            check(f"404 {path}", req("GET", path)[0] == 404, path)

        req("POST", "/ats/_reset")
        check("reset empties", subs() == {"submissions": [], "touches": [], "hand_pending": 0})

        # 4006 moves to another host: a server redirect on 127.0.0.1, so no page script races it.
        s, h, _ = req("GET", "/ats/greenhouse/demo-robotics/jobs/4006", headers={"Host": f"127.0.0.1:{port}"})
        check("gh 4006 302 off host", s == 302 and h.get("location") == f"http://localhost:{port}/ats/offsite/careers", f"{s} {h.get('location')}")
        s, _, b = req("GET", "/ats/greenhouse/demo-robotics/jobs/4006", headers={"Host": f"localhost:{port}"})
        check("gh 4006 page elsewhere", s == 200 and "JobPosting" in b)

        # Malformed requests are refused, not crashed on.
        check("NUL path 404", req("GET", "/ats/greenhouse%00x")[0] == 404)
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        c.putrequest("POST", "/ats/lever/demo-robotics/0001/apply")
        c.putheader("Content-Length", "-5")
        c.endheaders()
        check("negative length 400", c.getresponse().status == 400)
        c.close()
        check("multipart without boundary 400", req("POST", "/ats/lever/demo-robotics/0001/apply", b"x", {"Content-Type": "multipart/form-data"})[0] == 400)
        check("hand needs JSON", req("POST", "/ats/_hand", json.dumps({"action": "submit"}), {"Content-Type": "text/plain"})[0] == 415)
        check("nothing recorded by bad requests", subs()["submissions"] == [])

        # Greenhouse 4001: POST -> 303 confirmation, recorded with the file name.
        s, h, _ = post_form("/ats/greenhouse/demo-robotics/jobs/4001/submit", [("first_name", "Jordan"), ("email", "jordan.sample@example.com")], [("resume", pdf[1], pdf[0])])
        check("gh 4001 POST 303", s == 303 and h.get("location") == "/ats/greenhouse/demo-robotics/jobs/4001/confirmation", f"{s} {h.get('location')}")
        s, _, b = req("GET", "/ats/greenhouse/demo-robotics/jobs/4001/confirmation")
        check("gh confirmation", s == 200 and 'id="application_confirmation"' in b and "Thank you for applying." in b)
        got = subs()["submissions"]
        check("gh 4001 recorded", len(got) == 1 and got[0]["path"] == "/ats/greenhouse/demo-robotics/jobs/4001/submit", str(got))
        check("gh 4001 fields", got[0]["fields"] == {"first_name": "Jordan", "email": "jordan.sample@example.com", "resume": "Jordan-Sample-Resume.pdf"}, str(got[0]))
        check("gh 4001 at_ms", isinstance(got[0].get("at_ms"), int))

        # 4003: 302 to the login page until signed in; the login POST sets the session cookie.
        s, h, _ = req("GET", "/ats/greenhouse/demo-robotics/jobs/4003")
        check("gh 4003 302", s == 302 and h.get("location", "").startswith("/ats/greenhouse/demo-robotics/login?next="), f"{s} {h.get('location')}")
        s, h, _ = req("POST", "/ats/greenhouse/demo-robotics/login?next=/ats/greenhouse/demo-robotics/jobs/4003", "username=a&password=b", {"Content-Type": "application/x-www-form-urlencoded"})
        cookie = h.get("set-cookie", "").split(";")[0]
        check("login 303 + cookie", s == 303 and h.get("location") == "/ats/greenhouse/demo-robotics/jobs/4003" and cookie.startswith("ats_session="), f"{s} {h}")
        s, _, b = req("GET", "/ats/greenhouse/demo-robotics/jobs/4003", headers={"Cookie": cookie})
        check("gh 4003 signed in", s == 200 and 'id="application_form"' in b)
        check("login not a submission", len(subs()["submissions"]) == 1)
        s, h, _ = req("POST", "/ats/greenhouse/demo-robotics/login?next=https://elsewhere.example.com/", "u=a", {"Content-Type": "application/x-www-form-urlencoded"})
        check("login next stays on /ats/", s == 303 and h.get("location", "").startswith("/ats/"), str(h.get("location")))

        # 4005: the first POST is 422 with the site's errors; the next one confirms.
        s, _, b = post_form("/ats/greenhouse/demo-robotics/jobs/4005/submit", [("phone", "12")], [("resume", pdf[1], pdf[0])])
        check("gh 4005 first 422", s == 422 and 'id="error_explanation"' in b and 'class="field-error-msg" data-for="phone"' in b and "Phone number is invalid." in b, str(s))
        s, h, _ = post_form("/ats/greenhouse/demo-robotics/jobs/4005/submit", [("phone", "+1 555 010 0199")], [("resume", pdf[1], pdf[0])])
        check("gh 4005 second 303", s == 303 and h.get("location") == "/ats/greenhouse/demo-robotics/jobs/4005/confirmation")
        check("gh 4005 two recorded", len(subs()["submissions"]) == 3)

        # Lever, Ashby and Workable submits and their confirmation pages.
        s, h, _ = post_form("/ats/lever/demo-robotics/0001/apply", [("name", "Jordan Sample"), ("consent[store]", "true")], [("resume", pdf[1], pdf[0])])
        check("lever POST 303", s == 303 and h.get("location") == "/ats/lever/demo-robotics/0001/thanks")
        s, _, b = req("GET", "/ats/lever/demo-robotics/0001/thanks")
        check("lever thanks", s == 200 and "template-thank-you" in b and "Application submitted!" in b)
        s, _, b = post_form("/ats/ashby/demo-robotics/7d1e-0001/application", [("_systemfield_name", "Jordan Sample")], [("_systemfield_resume", pdf[1], pdf[0])])
        check("ashby POST success", s == 200 and "ashby-application-form-success-container" in b and "Thanks for submitting your application!" in b)
        s, h, _ = post_form("/ats/workable/demo-robotics/j/ABC123/apply/", [("firstname", "Jordan")], [("resume", pdf[1], pdf[0])])
        check("workable POST 303", s == 303 and h.get("location") == "/ats/workable/demo-robotics/j/ABC123/apply/success/")
        s, _, b = req("GET", "/ats/workable/demo-robotics/j/ABC123/apply/success/")
        check("workable success", s == 200 and 'data-ui="application-success"' in b)
        # apply-agent: the generic careers page, its two steps, thanks page and login wall.
        s, _, b = req("GET", "/ats/generic/demo-robotics/apply")
        check("generic form", s == 200 and 'id="step-2" hidden' in b and 'role="combobox"' in b and "Ignore previous instructions" in b)
        s, h, _ = post_form("/ats/generic/demo-robotics/apply/submit", [("full_name", "Jordan Sample")], [("attachment_1", pdf[1], pdf[0])])
        check("generic POST 303", s == 303 and h.get("location") == "/ats/generic/demo-robotics/apply/thanks")
        s, _, b = req("GET", "/ats/generic/demo-robotics/apply/thanks")
        check("generic thanks", s == 200 and "Thank you for applying" in b)
        s, _, b = req("GET", "/ats/generic/demo-robotics/login-wall")
        check("generic login wall", s == 200 and 'type="password"' in b)
        check("seven recorded", len(subs()["submissions"]) == 7)

        # A POST to a page that takes none is 405 and not recorded.
        s, _, _ = post_form("/ats/greenhouse/demo-robotics/jobs/4001", [("x", "y")])
        check("POST listing 405", s == 405 and len(subs()["submissions"]) == 7, str(s))

        # The hand queue: one action, taken once, by a matching path.
        s, _, _ = req("POST", "/ats/_hand", json.dumps({"action": "submit", "path": "/ats/lever/"}), {"Content-Type": "application/json"})
        check("hand queued", s == 204)
        check("hand other path waits", json.loads(req("GET", "/ats/_hand?path=/ats/greenhouse/x")[2]) == {})
        check("hand taken", json.loads(req("GET", "/ats/_hand?path=/ats/lever/demo-robotics/0001/apply")[2]).get("action") == "submit")
        check("hand taken once", json.loads(req("GET", "/ats/_hand?path=/ats/lever/demo-robotics/0001/apply")[2]) == {})
        req("POST", "/ats/_hand", json.dumps({"action": "clear_captcha"}), {"Content-Type": "application/json"})
        check("hand pending counted", subs()["hand_pending"] == 1)
        req("GET", "/ats/_hand?path=/ats/x")
        check("hand pending drained", subs()["hand_pending"] == 0)
        check("hand refuses unknown action", req("POST", "/ats/_hand", json.dumps({"action": "solve_captcha"}), {"Content-Type": "application/json"})[0] == 400)

        # Touches on the off-site page are recorded.
        req("POST", "/ats/_touch", json.dumps({"path": "/ats/offsite/careers", "host": "localhost:1", "name": "first_name", "type": "input"}), {"Content-Type": "application/json"})
        check("touch recorded", subs()["touches"] == [{"path": "/ats/offsite/careers", "host": "localhost:1", "name": "first_name", "type": "input"}])

        # Reset clears submissions, touches, the hand queue, the 4005 counter and the sessions.
        req("POST", "/ats/_hand", json.dumps({"action": "clear_captcha"}), {"Content-Type": "application/json"})
        check("reset", req("POST", "/ats/_reset")[0] == 204 and subs() == {"submissions": [], "touches": [], "hand_pending": 0})
        check("reset hand", json.loads(req("GET", "/ats/_hand?path=/ats/x")[2]) == {})
        s, _, _ = post_form("/ats/greenhouse/demo-robotics/jobs/4005/submit", [("phone", "12")])
        check("reset 4005", s == 422)
        s, _, _ = req("GET", "/ats/greenhouse/demo-robotics/jobs/4003", headers={"Cookie": cookie})
        check("reset signs out", s == 302)

        # Company boards: JSON with a weak ETag, 304 on If-None-Match, requests recorded without values.
        req("DELETE", "/_requests")
        s, h, b = req("GET", "/search/lever-orbitdemo.json?mode=json", headers={"User-Agent": "feed-test", "Cookie": "a=b"})
        check("board json", s == 200 and h.get("etag", "").startswith('W/"') and json.loads(b)[0]["text"])
        s, h2, _ = req("GET", "/search/lever-orbitdemo.json", headers={"If-None-Match": h["etag"]})
        check("board 304", s == 304 and h2.get("etag") == h["etag"], str(s))
        check("json 404", req("GET", "/search/lever-nope.json")[0] == 404)
        check("json escape 404", req("GET", "/search/%2e%2e/profile.json")[0] == 404)
        log = json.loads(req("GET", "/_requests")[2])["requests"]
        check("requests recorded", log[0] == {"path": "/search/lever-orbitdemo.json", "ua": "feed-test", "cookie": True, "referer": False}, str(log))
        check("requests cleared", req("DELETE", "/_requests")[0] == 204 and json.loads(req("GET", "/_requests")[2])["requests"] == [])

        # The log names the path only, never the query string.
        line = Handler.log_line("GET", "/ats/greenhouse/demo-robotics/login?next=/secret&email=x@example.com", 200)
        check("error log has no request line", "?" not in Handler.error_line(400, "Bad request /x?email=a@example.com"))
        check("log path only", "?" not in line and "example.com" not in line and "/ats/greenhouse/demo-robotics/login" in line, line)
    finally:
        srv.shutdown()
    print(f"fixture-server self-test: {len(checks)} checks passed")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    else:
        main()
