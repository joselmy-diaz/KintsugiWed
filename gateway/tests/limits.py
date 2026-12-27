#!/usr/bin/env python3
"""Lo que la pasarela no deja hacer: mensajes que no valen, demasiadas conexiones, y mandar o leer
a goteo para quedarse con un sitio. Y el certificado: se renueva sin cortar a nadie.

uso: limits.py RUTA/kintsugi-gateway RUTA/openssl"""
import base64, json, os, resource, signal, socket, ssl, subprocess, threading, time
from gateway import GATEWAY, TOKEN, Client, certificate, check, main, running, start, until

BIG = 1 << 20


class Daemon:
    """`big` contesta 1 MiB; `long`, una línea sin fin; lo demás, su eco."""

    def __init__(self, path):
        self.path, self.seen, self.open = path, [], 0
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(path)
        self.server.listen(256)
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            conn, _ = self.server.accept()
            threading.Thread(target=self.serve, args=(conn,), daemon=True).start()

    def serve(self, conn):
        self.open += 1
        try:
            with conn, conn.makefile("r") as file:
                for line in file:
                    line = line.rstrip("\n")
                    self.seen.append(line)
                    if line == "big":
                        answer = json.dumps({"ok": True, "big": "x" * BIG})
                    elif line == "long":
                        conn.sendall(b"x" * (3 << 20))
                        return
                    elif line.startswith("remote "):
                        answer = '{"version":1,"ok":true,"remote":"phone","expires":0}' if line == f"remote {TOKEN}" else '{"version":1,"ok":false,"code":"denied"}'
                    else:
                        answer = json.dumps({"version": 1, "ok": True, "echo": line})
                    conn.sendall(answer.encode() + b"\n")
        except OSError:
            pass
        finally:
            self.open -= 1


def http(port, path="/health"):
    """El estado y el cuerpo, o None si no contestó."""
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
            s.sendall(f"GET {path} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
            data = b""
            while part := s.recv(4096):
                data += part
        return int(data.split()[1]), data.split(b"\r\n\r\n", 1)[1].decode().strip()
    except (OSError, IndexError):
        return None


def gone(sock, seconds):
    """Cuánto tarda en cerrarse, sin leer lo que llegue más que para verlo; None si no se cerró."""
    began = time.monotonic()
    sock.settimeout(0.5)
    while time.monotonic() - began < seconds:
        try:
            if not sock.recv(65536):
                return time.monotonic() - began
        except socket.timeout:
            continue
        except OSError:
            return time.monotonic() - began
    return None


def rss(process):
    with open(f"/proc/{process.pid}/status") as status:
        return next(int(line.split()[1]) for line in status if line.startswith("VmRSS")) // 1024


def cpu(process):
    fields = open(f"/proc/{process.pid}/stat").read().rsplit(")", 1)[1].split()
    return (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")


def messages(work, daemon):
    port, _ = start(work, daemon.path, "--max-per-ip", "4")
    check(http(port) == (200, "ok"), "/health")
    c = Client(port, tls=False)
    check(json.loads(c.ask(TOKEN))["remote"] == "phone", "a token")
    c.sock.sendall(c.frame(b"\x01\x02", opcode=2))
    check(c.next() == 1003, "binary messages are refused")
    c = Client(port, tls=False)
    check(json.loads(c.ask(base64.b64encode(b"no").decode()))["ok"] is False and c.next() == 1008, "a bad token, and the connection is closed")
    c = Client(port, tls=False)
    c.ask(TOKEN)
    check(json.loads(c.ask("read a\nread b"))["code"] == "usage" and "read b" not in daemon.seen, "one command per message")
    check(json.loads(c.ask("read home.light"))["echo"] == "read home.light", "a command goes to the daemon and back")
    c.sock.close()
    c = Client(port, tls=False)
    c.ask(TOKEN)
    body = b"x" * 70000
    c.sock.sendall(b"\x81\xff" + len(body).to_bytes(8, "big") + b"\0\0\0\0" + body[:1000])
    check(c.next() == 1009, "a message over 64 KiB")
    c = Client(port, tls=False)
    c.ask(TOKEN)
    c.send(*["hello"] * 130)
    codes = [json.loads(c.next()).get("code") for _ in range(130)]
    check("limit" in codes and codes.count(None) >= 100, "at most 100 messages per second")
    c.sock.close()
    c = Client(port, tls=False)
    check(json.loads(c.ask(base64.b64encode(b"y" * 3100).decode()))["code"] == "invalid_token", "a token over 4096 letters")
    c = Client(port, tls=False)
    c.ask(TOKEN)
    check(c.ask("long") == 1009, "an answer without end is cut")
    # Las que no dicen nada también ocupan el sitio de su dirección.
    quiet = []

    def full():
        quiet.append(socket.create_connection(("127.0.0.1", port)))
        return http(port) and http(port)[0] == 429
    check(until(full), "silent connections count for --max-per-ip")
    for s in quiet:
        s.close()
    check(until(lambda: http(port) == (200, "ok")), "and leave their place when they close")


def names():
    """Un nombre que empieza por 127. no es esta máquina."""
    for host in ("127.example.invalid", "127.0.0.1.example.invalid", "0.0.0.0", "*"):
        r = subprocess.run([GATEWAY, "--listen", host + ":0"], capture_output=True, text=True, timeout=20)
        check(r.returncode == 2 and "only listens on 127.0.0.1" in r.stderr, f"without TLS it does not listen on {host}: {r}")


def drip(waiting, results, what, limit):
    """Tras el saludo TLS, un registro de 16 KiB que llega byte a byte."""
    waiting.sock.setblocking(True)
    raw = socket.socket(fileno=os.dup(waiting.sock.fileno()))
    began = time.monotonic()
    raw.sendall(b"\x17\x03\x03\x40\x00")
    while time.monotonic() - began < limit + 10:
        try:
            raw.sendall(b"\0")
        except OSError:
            break
        time.sleep(1)
    results[what] = time.monotonic() - began


class Hello:
    """Solo el saludo TLS."""

    def __init__(self, port):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
        self.sock = context.wrap_socket(socket.create_connection(("127.0.0.1", port)))


def deadlines(work, cert, key):
    """A goteo no se gana tiempo: ni en el saludo, ni en la cabecera, ni antes del token, ni al leer.
    Todo a la vez, y mientras siguen las demás pruebas. Devuelve cómo recoger el resultado."""
    results, threads = {}, []

    def gateway(name):
        daemon = Daemon(os.path.join(work, name + ".sock"))
        return daemon, start(work, daemon.path, "--cert", cert, "--key", key)[0]

    def run(f, *args):
        threads.append(threading.Thread(target=f, args=args))
        threads[-1].start()

    def handshake():
        with socket.create_connection(("127.0.0.1", port)) as s:
            s.sendall(b"\x16\x03\x01\x02\x00\x01")
            results["handshake"] = gone(s, 20)

    def reader(what, daemon, port, step):
        c = Client(port, small=True)
        c.ask(TOKEN)
        c.send(*["big"] * 4)
        began = time.monotonic()
        while time.monotonic() - began < 50 and daemon.open:
            if step:
                try:
                    c.sock.recv(step)
                except OSError:
                    break
            time.sleep(1)
        results[what] = time.monotonic() - began
    _, port = gateway("silent")
    slow, none = gateway("slow"), gateway("none")
    run(handshake)
    run(drip, Hello(port), results, "header", 20)
    run(drip, Client(port), results, "token", 30)
    run(reader, "slow reader", *slow, 2048)
    run(reader, "no reader", *none, 0)

    def finish():
        for t in threads:
            t.join()
        for what, least, most in (("handshake", 8, 12), ("header", 18, 23), ("token", 28, 33), ("slow reader", 5, 36), ("no reader", 28, 36)):
            check(least < (results.get(what) or 0) < most, f"{what}: closed in time ({results.get(what)})")
    return finish


def places(work, daemon, cert, key):
    """Los que no dicen quiénes son no llenan la pasarela, y los que ya entraron siguen."""
    port, _ = start(work, daemon.path, "--cert", cert, "--key", key, "--max-per-ip", "200")
    inside = Client(port)
    inside.ask(TOKEN)
    quiet = [socket.create_connection(("127.0.0.1", port)) for _ in range(64)]
    time.sleep(0.5)
    with socket.create_connection(("127.0.0.1", port)) as s:
        s.settimeout(5)
        check(s.recv(100) == b"", "with 64 without a token, one more is closed, with nothing in clear")
    check(json.loads(inside.ask("hi"))["echo"] == "hi", "who is inside goes on")
    for s in quiet:
        s.close()
    many = []
    check(until(lambda: enter(many, port)), "and there is room again")
    while len(many) < 150:
        many.append(Client(port))
        many[-1].ask(TOKEN)
    check(all(json.loads(c.ask("hi"))["echo"] == "hi" for c in many), "150 at once, with a token")
    for c in many:
        c.sock.close()


def enter(many, port):
    try:
        c = Client(port)
        c.ask(TOKEN)
    except (OSError, EOFError):
        return False
    many.append(c)
    return True


def memory(work, daemon, cert, key):
    """Una respuesta grande no se queda con su memoria."""
    port, _ = start(work, daemon.path, "--cert", cert, "--key", key, "--max-per-ip", "200")
    process, clients = running[-1][0], [Client(port) for _ in range(40)]
    for c in clients:
        c.ask(TOKEN)
    before = rss(process)
    for c in clients:
        check(len(c.ask("big")) > BIG, "a big answer, whole")
    time.sleep(0.5)
    if not os.environ.get("GATEWAY_SANITIZER"):   # un sanitizer guarda lo que se suelta
        check(rss(process) - before < 20, f"40 answers of 1 MiB leave {rss(process) - before} MiB more")


def descriptors(work, daemon):
    """Sin descriptores libres espera, no gasta un núcleo."""
    port, _ = start(work, daemon.path, before=lambda: resource.setrlimit(resource.RLIMIT_NOFILE, (16, 16)))
    process, held = running[-1][0], [socket.create_connection(("127.0.0.1", port)) for _ in range(15)]
    time.sleep(0.5)
    before = cpu(process)
    time.sleep(3)
    check(cpu(process) - before < 0.3, f"{cpu(process) - before} s of CPU in 3 s")
    for s in held:
        s.close()
    check(until(lambda: http(port) == (200, "ok")), "and it goes on when there are")


def renewal(work, daemon):
    cert, key = certificate(work, "renew", days=2)
    port, log = start(work, daemon.path, "--cert", cert, "--key", key)
    process = running[-1][0]
    check("the certificate expires in 1 days" in open(log).read() or "expires in 2 days" in open(log).read(), "it warns before it expires")
    inside = Client(port)
    inside.ask(TOKEN)
    old = inside.sock.getpeercert(True)
    certificate(work, "renew", days=300, key=key)
    process.send_signal(signal.SIGHUP)
    check(until(lambda: "certificate read again" in open(log).read()), "SIGHUP reads it again")
    check(json.loads(inside.ask("hi"))["echo"] == "hi", "the open connections go on")
    check(Client(port).sock.getpeercert(True) != old, "the new ones see the new one")
    new = Client(port).sock.getpeercert(True)
    open(cert, "w").write("nothing")
    process.send_signal(signal.SIGHUP)
    check(until(lambda: "it goes on with the one it had" in open(log).read()), "one that is not valid is not used")
    check(Client(port).sock.getpeercert(True) == new, "and the one before stays")
    cert, key = certificate(work, "old", days=-1)
    _, log = start(work, daemon.path, "--cert", cert, "--key", key)
    check("the certificate EXPIRED" in open(log).read(), "it says that it expired")


def everywhere(work, daemon, cert, key):
    port, _ = start(work, daemon.path, "--cert", cert, "--key", key, listen="*")
    check(json.loads(Client(port).ask(TOKEN))["remote"] == "phone", "* listens on IPv4")
    try:
        socket.create_connection(("::1", port), timeout=5).close()
    except OSError as e:
        check(not os.path.exists("/proc/net/if_inet6") or not open("/proc/net/if_inet6").read(), f"* listens on IPv6: {e}")


def tests(work):
    daemon = Daemon(os.path.join(work, "daemon.sock"))
    cert, key = certificate(work)
    finish = deadlines(work, cert, key)
    names()
    messages(work, daemon)
    descriptors(work, daemon)
    renewal(work, daemon)
    everywhere(work, daemon, cert, key)
    places(work, daemon, cert, key)
    memory(work, daemon, cert, key)
    finish()


main(tests)
