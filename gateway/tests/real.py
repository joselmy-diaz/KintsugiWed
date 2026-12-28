#!/usr/bin/env python3
"""La pasarela con lo de verdad: el demonio, kintsugictl y el instalador de Kintsugi. Se pone con `gateway setup`,
otro equipo se empareja, entran casi 200 conexiones y el certificado se renueva desde los dos.

Todo en una red y con usuarios propios (unshare): no toca nada del sistema. Lo único de mentira es
dinitctl, que manda la señal a la pasarela.

uso: real.py RUTA/kintsugi-gateway RUTA/openssl RUTA/kintsugictl"""
import json, os, re, shutil, signal, socket, stat, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from gateway import GATEWAY, Client, certificate, check, main, running, start, until

CTL = os.path.abspath(sys.argv[3])
PLACE = os.path.dirname(CTL)
KINTSUGID, INSTALLER = os.path.join(PLACE, "kit/vm/kintsugid"), os.path.join(PLACE, "kit/vm/kintsugi-installer")
PLUGINS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(GATEWAY))), "plugins")   # la orden gateway
INSIDE = "GATEWAY_INSIDE"
HOST = "192.0.2.1"
UNSHARE = ["unshare", "--map-root-user", "--map-auto", "--net"]
NETWORK = f"ip link set lo up && ip link add d0 type dummy && ip addr add {HOST}/24 dev d0 && ip link set d0 up"
DINITCTL = """#!/bin/sh
R=$(cd "$(dirname "$0")/../.." && pwd)
[ "$*" != "signal HUP kintsugi-gateway" ] || kill -HUP "$(cat "$R/pid")"
"""


def skip(why):
    print("skipped:", why)
    sys.exit(77)


def words(text):
    return re.sub(r"\x1b\[[0-9;]*m", "", text)


class Computer:
    """El equipo del demonio."""

    def __init__(self, work):
        self.work, self.data, self.root = work, os.path.join(work, "data"), os.path.join(work, "data", "root")
        # Con su socket: sin decirlo, kintsugictl hablaría con el demonio del sistema.
        self.env = dict(os.environ, KINTSUGI_DATA=self.data, KINTSUGI_SOCKET=os.path.join(self.data, "kintsugi.sock"), KINTSUGI_INSTALLER=INSTALLER, NO_COLOR="1", KINTSUGI_PLUGIN_PATH=PLUGINS,
                        XDG_CONFIG_HOME=os.path.join(work, "here"), XDG_CACHE_HOME=os.path.join(work, "cache"))
        for name in ("KINTSUGI_REMOTE", "KINTSUGI_REMOTE_TOKEN", "KINTSUGI_REMOTE_CA"):
            self.env.pop(name, None)
        os.chmod(work, 0o755)
        for folder in ("usr/bin", "etc", "run", "proc/77", "usr/local/lib/dinit.d"):
            os.makedirs(os.path.join(self.root, folder))
        self.write("run/dinitctl", "")
        self.write("usr/local/lib/dinit.d/kintsugi-gateway", "")
        self.write("etc/passwd", "kintsugi-gateway:x:1:1::/:/usr/bin/nologin\n")
        self.write("proc/77/comm", "kintsugi-gatewa\n")
        os.chown(os.path.join(self.root, "proc/77/comm"), 1, 1)
        self.write("usr/bin/dinitctl", DINITCTL)
        os.chmod(os.path.join(self.root, "usr/bin/dinitctl"), 0o755)
        self.daemon = None

    def write(self, name, text):
        with open(os.path.join(self.root, name), "w") as f:
            f.write(text)

    def ctl(self, *args, env=None, input=None):
        r = subprocess.run([CTL, *args], env=env or self.env, input=input, stdin=None if input else subprocess.DEVNULL,
                           capture_output=True, text=True, timeout=90, cwd=self.work)
        return r.returncode, words(r.stdout + r.stderr)

    def start(self):
        self.log = open(os.path.join(self.work, "daemon.log"), "a+")
        self.daemon = subprocess.Popen([KINTSUGID, "--data", self.data, "--test-permissions", "yes", "--gateway-user", "1"],
                                       env=self.env, stdout=self.log, stderr=self.log)
        if not until(lambda: self.ctl("status")[0] == 0):
            raise RuntimeError("the daemon did not start: " + open(self.log.name).read())

    def stop(self):
        self.daemon.terminate()
        code = self.daemon.wait(30)
        text = open(self.log.name).read()
        check(code == 0 and "Sanitizer" not in text, f"the daemon ends well ({code})\n{text[-3000:]}")

    def token(self, name, *permissions):
        code, out = self.ctl("remote", "add", name, *[w for p in permissions for w in ("--allow", p)], "--yes")
        found = re.search(r"^\s*([A-Za-z0-9+/=]{100,})\s*$", out, re.M)
        if code or not found:
            raise RuntimeError(out)
        return found[1]


class Another:
    """El otro equipo: su carpeta de ajustes, y ningún demonio propio."""

    def __init__(self, computer, name):
        self.computer = computer
        self.env = dict(computer.env, XDG_CONFIG_HOME=os.path.join(computer.work, name), KINTSUGI_SOCKET=os.path.join(computer.work, "none.sock"))
        del self.env["KINTSUGI_DATA"]

    def ctl(self, *args, **more):
        return self.computer.ctl(*args, env=self.env, **more)


def as_gateway():
    os.setgroups([])
    os.setgid(1)
    os.setuid(1)


def gateway(computer, folder, *options):
    """La pasarela con su usuario y su certificado."""
    port, log = start(computer.work, os.path.join(computer.data, "kintsugi.sock"), "--cert", os.path.join(folder, "cert.pem"),
                      "--key", os.path.join(folder, "key.pem"), *options, listen="*", before=as_gateway)
    computer.write("pid", str(running[-1][0].pid))
    return port, log


def many(computer, port):
    """Doce equipos con 16 conexiones cada uno, el tope: todas a la vez, y ninguna ve lo de otra."""
    names = [f"pc{i}" for i in range(12)]
    tokens = [computer.token(n, "state.read home.*", "state.write home.*") for n in names]

    def enter(i):
        c = Client(port, ip=f"127.0.1.{i // 16 + 1}")
        return c, json.loads(c.ask(tokens[i // 16]))
    with ThreadPoolExecutor(12) as pool:
        got = list(pool.map(enter, range(192)))
        check(all(a.get("remote") == names[i // 16] for i, (_, a) in enumerate(got)), "192 connections, each with its name")
        c = Client(port, ip="127.0.2.1")
        answer = json.loads(c.ask(tokens[0]))
        check(answer.get("code") == "limit" and "at most 16" in answer["error"] and c.next() == 1008, f"one more of the same computer: {answer}")

        def use(i):
            c = got[i][0]
            return json.loads(c.ask(f"write home.k{i} {i}"))["ok"] and json.loads(c.ask(f"read home.k{i}"))["value"] == i
        check(all(pool.map(use, range(192))), "all of them write and read their own")

        def hurry(i):
            c = got[i][0]
            c.send(*["hello"] * 20)
            return [json.loads(c.next()).get("code") for _ in range(20)]
        time.sleep(1.1)
        codes = sum(pool.map(hurry, range(16)), [])
        check("limit" in codes and codes.count(None) >= 100, f"16 connections do not get 16 times the orders: {codes.count(None)}")
    for c, _ in got[1:16]:
        c.sock.close()

    def again():
        c = Client(port, ip="127.0.2.1")
        good = json.loads(c.ask(tokens[0])).get("remote") == "pc0"
        c.sock.close()
        return good
    check(until(again), "there is room when some leave")
    code, out = computer.ctl("access", "disable", "pc1", "--yes")
    said = json.loads(got[16][0].ask("read home.a"))
    check(code == 0 and not said["ok"], f"who is turned off is out at once: {said}")
    for c, _ in got:
        c.sock.close()


def renewals(computer, port, log):
    folder = os.path.join(computer.data, "gateway")
    cert, key = os.path.join(folder, "cert.pem"), os.path.join(folder, "key.pem")
    read = lambda path: open(path, "rb").read()
    laptop = Another(computer, "laptop")
    place = f"{HOST}:{port}"
    code, out = computer.ctl("remote", "pair", "laptop", "--allow", "admin", "--allow", "state.read home.*", "--yes")
    secret = re.search(r"\b(\w{4}-\w{4}-\w{4}-\w{4})\b", out)
    check(code == 0 and secret is not None, f"a code: {out}")
    code, out = laptop.ctl("remote", "connect", place, "--name", "far", input=secret[1] + "\n")
    check(code == 0 and 'saved as "far"' in out, f"the other computer pairs: {out}")
    works = lambda: laptop.ctl("remote", "check", "far")
    check(works()[0] == 0, "and it connects")

    # En su equipo: el mismo sitio, la misma clave, y nadie se entera.
    inside = Client(port, ip="127.0.3.1")
    inside.ask(computer.token("steady", "state.read home.*"))
    before, same = read(cert), read(key)
    code, out = computer.ctl("gateway", "renew", "--yes")
    check(code == 0 and read(cert) != before and read(key) == same, f"gateway renew keeps the key: {out}")
    check(stat.S_IMODE(os.stat(key).st_mode) == 0o600 and os.stat(key).st_uid == 1, "the key is only for the gateway")
    check(until(lambda: open(log).read().count("certificate read again") == 1), "the gateway reads it")
    check(json.loads(inside.ask("read home.a"))["ok"], "the open connections go on")
    code, out = works()
    check(code == 0, f"the paired computer goes on without pairing: {out}")

    # Desde el otro equipo, sin permiso y con él.
    code, out = laptop.ctl("remote", "renew", "far")
    check(code == 1 and "access admin on" in out, f"not until it is allowed there: {out}")
    code, out = computer.ctl("access", "admin", "on", "--yes")
    computer.stop()
    computer.start()
    before = read(cert)
    code, out = laptop.ctl("remote", "renew", "far")
    check(code == 0 and "Renewed the certificate" in out and read(cert) != before and read(key) == same, f"remote renew: {out}")
    check(works()[0] == 0, "and it connects with the new one")
    log_of = computer.ctl("access", "log", "--json")[1]
    check("gateway-renew" in log_of, f"it is written down who did it: {log_of[-500:]}")

    # Caducado: no se puede usar, pero sí renovar.
    def expired():
        old, _ = certificate(computer.work, "expired", days=-1, key=key, names=f"IP:{HOST}")
        shutil.copyfile(old, cert)
        seen = open(log).read().count("certificate read again")
        running[0][0].send_signal(signal.SIGHUP)
        until(lambda: open(log).read().count("certificate read again") > seen)
    expired()
    code, out = works()
    check(code == 1 and "expired" in out and "remote renew" in out, f"an expired certificate is not used: {out}")
    code, out = computer.ctl("gateway", "status")
    check("expired" in out and "gateway renew" in out, f"status says it: {out}")
    code, out = laptop.ctl("remote", "renew", "far")
    check(code == 0 and works()[0] == 0, f"but it can be renewed from there: {out}")
    expired()
    code, out = computer.ctl("gateway", "renew", "--yes")
    check(code == 0 and until(lambda: works()[0] == 0), f"and from here: {out}")

    # Quien no administra no puede, y con otra clave hay que emparejar otra vez.
    guest = Another(computer, "guest")
    code, out = computer.ctl("remote", "pair", "guest", "--allow", "state.read home.*", "--yes")
    guest.ctl("remote", "connect", place, "--name", "far", input=re.search(r"\b(\w{4}-\w{4}-\w{4}-\w{4})\b", out)[1] + "\n")
    before = read(cert)
    code, out = guest.ctl("remote", "renew", "far")
    check(code == 1 and "admin" in out and "with its gateway" in out and read(cert) == before, f"without the permission, no: {out}")
    code, out = computer.ctl("gateway", "renew", "--new-key", "--yes")
    check(code == 0 and "pair again" in out and read(key) != same, f"--new-key: {out}")
    check(until(lambda: works()[0] == 1), "another key is another computer")
    code, out = works()
    check("connect again with a new code" in out, f"and it says so: {out}")
    code, out = laptop.ctl("remote", "renew", "far")
    check(code == 1, "nor can it be renewed from there")


def tests(work):
    computer = Computer(work)
    computer.start()
    try:
        code, out = computer.ctl("gateway", "setup", "--yes")
        folder = os.path.join(computer.data, "gateway")
        check(os.path.exists(os.path.join(folder, "cert.pem")) and "Created a certificate" in out, f"setup makes the certificate: {code} {out}")
        port, log = gateway(computer, folder)
        renewals(computer, port, log)
        many(computer, port)
    finally:
        computer.stop()


if INSIDE not in os.environ:
    if not all(map(os.path.exists, (CTL, KINTSUGID, INSTALLER))):
        skip(f"there is no Kintsugi in {PLACE}")
    if not all(map(shutil.which, ("unshare", "ip"))) or subprocess.run([*UNSHARE, "sh", "-c", NETWORK], capture_output=True).returncode:
        skip("a network and users of its own are not possible here (unshare)")
    os.execvpe("unshare", [*UNSHARE, sys.executable, *sys.argv], dict(os.environ, **{INSIDE: "1"}))
subprocess.run(["sh", "-c", NETWORK], check=True)
main(tests)
