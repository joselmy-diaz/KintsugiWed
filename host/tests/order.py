# `kintsugictl web link`, contra un servidor que contesta como el control de kintsugi-web
# (src/sessions.c), y `kintsugictl web user`. uso: order.py <kintsugictl> <carpeta de plugins>
import json, os, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, HTTPServer

TOKEN = "secret_of-the-control"
fails = 0


class Control(BaseHTTPRequestHandler):
    key, expires, extra = "first", 0, ""

    def answer(self):
        good = self.headers.get("Authorization") == "Bearer " + TOKEN
        if good and self.command == "POST" and self.path == "/_control/link":
            Control.key, Control.expires = "second", time.time() + 60
        elif self.command != "GET" or self.path != "/_control":
            good = False
        body = {"link": f"http://127.0.0.1:{self.server.server_port}/?key={Control.key}",
                "link_expires": int(Control.expires), "sessions": [], "extra": Control.extra}
        self.send_response(200 if good else 403)
        self.end_headers()
        self.wfile.write(json.dumps(body if good else {"error": "forbidden"}).encode())

    do_GET = do_POST = answer

    def log_message(self, *a):
        pass


def check(name, good, r):
    global fails
    print(("  ok   " if good else "  MAL  ") + name + ("" if good else f" ({r.returncode}): {r.stdout}{r.stderr}"))
    fails += not good


with tempfile.TemporaryDirectory() as tmp:
    env = {**os.environ, "XDG_RUNTIME_DIR": tmp, "NO_COLOR": "1", "KINTSUGI_PLUGIN_PATH": sys.argv[2]}

    def web(*args):
        return subprocess.run([sys.argv[1], "web", *args], env=env, capture_output=True, text=True, timeout=30)

    r = web("link")
    check("sin ningún servidor", r.returncode == 1 and r.stdout == "" and "not running" in r.stderr, r)

    server = HTTPServer(("127.0.0.1", 0), Control)
    port = server.server_port
    threading.Thread(target=server.serve_forever, daemon=True).start()
    os.mkdir(tmp + "/kintsugi-web")

    def publish(p, token):
        with open(f"{tmp}/kintsugi-web/{p}.json", "w") as f:
            json.dump({"pid": 1, "port": p, "url": f"http://127.0.0.1:{p}/_control", "token": token}, f)

    first, second = (f"http://127.0.0.1:{port}/?key={k}\n" for k in ("first", "second"))
    publish(port, TOKEN)
    Control.expires = time.time() + 60
    r = web("link")
    check("solo el enlace en la salida", r.returncode == 0 and r.stdout == first and r.stderr == "", r)
    r = web("link", str(port))
    check("por puerto", r.returncode == 0 and r.stdout == first, r)
    r = web("link", "1")
    check("un puerto sin servidor", r.returncode == 1 and "port 1" in r.stderr, r)
    Control.extra = "x" * 50000
    r = web("link")
    check("una respuesta grande", r.returncode == 0 and r.stdout == first, r)
    Control.expires = 1
    r = web("link")
    check("caducado: no lo da", r.returncode == 1 and r.stdout == "" and "expired" in r.stderr, r)
    r = web("link", "--new")
    check("--new: uno nuevo", r.returncode == 0 and r.stdout == second, r)
    r = web("link", "--nope")
    check("un argumento que no existe", r.returncode == 1 and "--nope" in r.stderr, r)
    publish(port, "bad\r\nX: 1")
    r = web("link")
    check("un secreto que no vale", r.returncode == 1 and r.stdout == "" and "does not answer" in r.stderr, r)
    publish(port, TOKEN)
    server.shutdown()
    server.server_close()
    r = web("link")
    check("el archivo de uno que ya no está", r.returncode == 1 and "does not answer" in r.stderr, r)

# web user: las cuentas de kintsugi-web, en su propia carpeta.
with tempfile.TemporaryDirectory() as tmp:
    env = {**os.environ, "XDG_DATA_HOME": tmp, "NO_COLOR": "1", "KINTSUGI_PLUGIN_PATH": sys.argv[2]}

    def user(*args, given=""):
        return subprocess.run([sys.argv[1], "web", "user", *args], env=env, input=given, capture_output=True, text=True, timeout=30)

    r = user("list")
    check("sin cuentas", r.returncode == 0 and r.stdout == "", r)
    r = user("check", "--stdin", given="ana\nlong password\n")
    check("sin cuentas no entra nadie", r.returncode == 1, r)
    r = user("add", "Ana", given="short\n")
    check("una contraseña corta", r.returncode == 1 and "8 to 200" in r.stderr, r)
    r = user("add", "Ana", given="long password\n")
    check("una cuenta", r.returncode == 0 and "ana can log in" in r.stdout + r.stderr, r)
    r = user("add", "--stdin", given="ana\nanother password\n")
    check("el nombre cogido, dicho en la salida", r.returncode == 2 and r.stdout == "That name is taken\n", r)
    r = user("add", "--stdin", given="luis\n contraseña ñ \n")
    check("otra, por la entrada", r.returncode == 0 and r.stdout == "", r)
    r = user("list")
    check("las dos", r.returncode == 0 and r.stdout == "ana\nluis\n", r)
    path = tmp + "/kintsugi/accounts/kintsugi-web/users.json"
    text = open(path).read()
    check("solo el hash, y solo para ti", os.stat(path).st_mode & 0o777 == 0o600 and "password" not in text and '"$y$' in text, r)
    for name, password, code in (("ana", "long password", 0), ("ANA", "long password", 0), ("luis", " contraseña ñ ", 0),
                                 ("ana", "long passwor", 1), ("ana", "", 1), ("eva", "long password", 1), ("", "", 1), ("../ana", "x", 1)):
        r = user("check", "--stdin", given=f"{name}\n{password}\n")
        check(f"entrar: {name!r} {password!r}", r.returncode == code and r.stdout == "", r)
    r = user("remove", "ana")
    check("borrarla", r.returncode == 0 and user("list").stdout == "luis\n", r)
    r = user("check", "--stdin", given="ana\nlong password\n")
    check("ya no entra", r.returncode == 1, r)
    r = user("remove", "ana")
    check("borrarla dos veces", r.returncode == 1 and "no user" in r.stderr, r)
    for bad in ((), ("add",), ("nope", "x"), ("add", "--nope"), ("remove", "--stdin"), ("check", "ana"), ("list", "x")):
        r = user(*bad)
        check(f"mal escrito: {bad}", r.returncode == 1 and r.stderr != "", r)
    left = [f for f in os.listdir(tempfile.gettempdir()) if f.startswith("kintsugi-web-")] if "TMPDIR" in os.environ else []
    check("no deja nada en la carpeta temporal", left == [], r)
sys.exit(1 if fails else 0)
