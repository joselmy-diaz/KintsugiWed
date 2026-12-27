#!/usr/bin/env python3
"""La pasarela de verdad, con TLS y un certificado temporal, y un demonio de mentira:
emparejar con un código (`pair NONCE PROOF_C`) y que `remote` sigue igual. No toca el
demonio del sistema.

uso: pair.py RUTA/kintsugi-gateway RUTA/openssl"""
import base64, hashlib, json, os, re, signal, socket, ssl, struct, subprocess, sys, tempfile, threading, time

GATEWAY, OPENSSL = sys.argv[1], sys.argv[2]
TOKEN = base64.b64encode(b"a good token").decode()
PAIRED = base64.b64encode(b"the new token").decode()
NONCE = "0123456789abcdef" * 4
GOOD, WRONG, HANG, SLOW = "a" * 64, "b" * 64, "c" * 64, "d" * 64   # lo que hace el demonio con cada prueba
REFUSED = '{"ok":false,"code":"pair","error":"the code is wrong, was already used or expired"}'
ACCEPTED = '{"version":1,"ok":true,"pair":"laptop","token":"%s","proof":"%s","expires":1800000000}' % (PAIRED, "e" * 64)
passed = failed = 0


def check(cond, what):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print("FAIL:", what)


class Daemon:
    """Contesta líneas JSON y apunta, por conexión, lo que le llegó y si se la cerraron."""

    def __init__(self, path):
        self.path, self.seen, self.closed, self.stop = path, [], [], threading.Event()
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(path)
        self.server.listen(32)
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                conn, _ = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self.serve, args=(conn,), daemon=True).start()

    def serve(self, conn):
        lines = []
        self.seen.append(lines)
        with conn, conn.makefile("r") as file:
            for line in file:
                line = line.rstrip("\n")
                lines.append(line)
                if line.startswith("pair ") and len(lines) == 1:   # solo vale como primera orden
                    proof = line.split(" ")[3]
                    if proof == HANG:
                        return
                    if proof == SLOW:
                        self.stop.wait(30)
                        return
                    answer = ACCEPTED if proof == GOOD else REFUSED
                elif line.startswith("remote "):
                    answer = '{"version":1,"ok":true,"remote":"phone","expires":0}' if line == f"remote {TOKEN}" else '{"version":1,"ok":false,"code":"denied"}'
                else:
                    answer = json.dumps({"version": 1, "ok": True, "echo": line})
                conn.sendall(answer.encode() + b"\n")
        self.closed.append(lines)

    def pairs(self):
        return [lines for lines in self.seen if any(line.startswith("pair") for line in lines)]


class Client:
    """Un WebSocket: `next()` da el texto de cada mensaje, y al cerrar, el código."""

    def __init__(self, port, tls=True, ip="127.0.0.1"):
        raw = socket.create_connection(("127.0.0.1", port), timeout=30, source_address=(ip, 0))
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        if tls:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
            raw = context.wrap_socket(raw)
        self.sock, self.data = raw, b""
        raw.sendall(b"GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                    b"Sec-WebSocket-Key: " + base64.b64encode(os.urandom(16)) + b"\r\n\r\n")
        while b"\r\n\r\n" not in self.data:
            self.more()
        head, self.data = self.data.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise OSError(head.decode())

    def more(self):
        got = self.sock.recv(65536)
        if not got:
            raise EOFError
        self.data += got

    @staticmethod
    def frame(text, opcode=1, fin=True):
        body, mask = text.encode() if isinstance(text, str) else text, os.urandom(4)
        size = bytes([0x80 | len(body)]) if len(body) < 126 else b"\xfe" + struct.pack(">H", len(body))
        return bytes([(0x80 if fin else 0) | opcode]) + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(body))

    def send(self, *texts):
        self.sock.sendall(b"".join(map(self.frame, texts)))   # en un solo envío

    def take(self, n):
        while len(self.data) < n:
            self.more()
        got, self.data = self.data[:n], self.data[n:]
        return got

    def next(self):
        opcode, size = self.take(2)
        if size == 126:
            size = struct.unpack(">H", self.take(2))[0]
        body = self.take(size)
        return struct.unpack(">H", body[:2])[0] if opcode & 15 == 8 else body.decode()

    def ask(self, *texts):
        self.send(*texts)
        return self.next()

    def ended(self):
        """Tras el cierre no llega nada más."""
        try:
            self.more()
        except (EOFError, OSError):
            return True
        return False


def start(work, daemon, *options):
    log = open(os.path.join(work, f"gateway-{len(running)}.log"), "w+")
    process = subprocess.Popen([GATEWAY, "--listen", "127.0.0.1:0", "--socket", daemon, *options], stdout=log, stderr=log)
    running.append((process, log))
    for _ in range(500):
        log.flush()
        match = re.search(r"127\.0\.0\.1:(\d+)", open(log.name).read())
        if match:
            return int(match[1]), log.name
        if process.poll() is not None:
            break
        time.sleep(0.02)
    raise RuntimeError("the gateway did not start: " + open(log.name).read())


def until(f):
    for _ in range(250):
        if f():
            return True
        time.sleep(0.02)
    return False


def pair(proof=GOOD, nonce=NONCE):
    return f"pair {nonce} {proof}"


running = []


def tests(work):
    cert, key = os.path.join(work, "cert.pem"), os.path.join(work, "key.pem")
    subprocess.run([OPENSSL, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
                    "-subj", "/CN=gateway test", "-keyout", key, "-out", cert], check=True, capture_output=True)
    leaf = hashlib.sha256(ssl.PEM_cert_to_DER_cert(open(cert).read())).hexdigest()
    # Otro certificado detrás, como los de una autoridad: la huella es la del primero.
    subprocess.run([OPENSSL, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
                    "-subj", "/CN=another", "-keyout", os.path.join(work, "other.key"), "-out", os.path.join(work, "other.pem")],
                   check=True, capture_output=True)
    with open(cert, "a") as chain:
        chain.write(open(os.path.join(work, "other.pem")).read())

    daemon = Daemon(os.path.join(work, "daemon.sock"))
    port, log = start(work, daemon.path, "--cert", cert, "--key", key)

    # Bueno: la línea del demonio tal cual, con la huella del certificado de la pasarela.
    c = Client(port)
    check(hashlib.sha256(c.sock.getpeercert(True)).hexdigest() == leaf, "the client sees that certificate")
    check(c.ask(pair()) == ACCEPTED, "the answer of the daemon, as it came")
    check(c.next() == 1000, "and it closes")
    check(c.ended(), "nothing after closing")
    check(daemon.pairs() == [[f"pair {leaf} {NONCE} {GOOD}"]], f"what reaches the daemon: {daemon.pairs()}")
    check(until(lambda: len(daemon.closed) == 1), "no connection to the daemon stays open")

    # Solo TLS 1.3 con acuerdo híbrido; lo más débil no conecta.
    def s_client(*options):
        r = subprocess.run([OPENSSL, "s_client", "-connect", f"127.0.0.1:{port}", *options], input=b"", capture_output=True, timeout=30)
        return r.returncode, (r.stdout + r.stderr).decode(errors="replace")
    for group in ("SecP384r1MLKEM1024", "X25519MLKEM768"):
        code, out = s_client("-groups", group)
        check(code == 0 and "TLSv1.3" in out and group in out and "TLS_AES_256_GCM_SHA384" in out, f"it accepts {group}: {out[-600:]}")
    for weak in (("-tls1_2",), ("-groups", "X25519"), ("-groups", "P-384"), ("-ciphersuites", "TLS_AES_128_GCM_SHA256")):
        code, out = s_client(*weak)
        check(code != 0 and "alert" in out, f"it refuses {' '.join(weak)}: {out[-600:]}")

    # Emparejar bien no gasta intentos.
    for _ in range(6):
        c = Client(port)
        check(c.ask(pair()) == ACCEPTED, "pairing well does not use up the attempts")

    # Lo mal formado no llega al demonio.
    before = len(daemon.seen)
    for bad in ("pair", "pair ", f"pair {NONCE}", f"pair {NONCE} ", f"pair {NONCE} {GOOD[1:]}", f"pair {NONCE} {GOOD}a", f"pair {NONCE}  {GOOD}",
                f"pair {NONCE} {GOOD} ", f"pair {NONCE} {GOOD}\n", f"pair {NONCE.upper()} {GOOD}", f"pair {NONCE} {'g' * 64}",
                f"pair {NONCE}\n{GOOD}", f"pair {NONCE}\0{GOOD}", f"pair {leaf} {NONCE} {GOOD}", f"pair {NONCE} {GOOD}\nstatus"):
        c = Client(port)
        answer = json.loads(c.ask(bad))
        check(answer["ok"] is False and answer["code"] == "usage" and c.next() == 1008, f"badly formed: {bad!r}")
    check(len(daemon.seen) == before, "nothing badly formed reaches the daemon")

    # Un segundo mensaje, ya mandado, no pasa: ni una orden ni un token.
    for second in ("status", TOKEN, pair(WRONG)):
        before = len(daemon.seen)
        c = Client(port)
        check(c.ask(pair(), second) == ACCEPTED and c.next() == 1000 and c.ended(), "a second message has no answer")
        check(daemon.seen[before:] == [[f"pair {leaf} {NONCE} {GOOD}"]], "and does not reach the daemon")

    # En trozos vale igual, y `pair` después del token es una orden más, que decide el demonio.
    c = Client(port)
    c.sock.sendall(c.frame(pair()[:40], fin=False) + c.frame("x", opcode=9) + c.frame(pair()[40:], opcode=0))
    check(c.next() == "x" and c.next() == ACCEPTED, "a message in fragments")
    c = Client(port)
    c.ask(TOKEN)
    check(json.loads(c.ask(pair()))["echo"] == pair(), "after the token it is one more command")

    # Error del demonio: tal cual. Y el límite por dirección.
    before = len(daemon.pairs())
    for _ in range(4):
        c = Client(port, ip="127.0.0.2")
        check(c.ask(pair(WRONG)) == REFUSED and c.next() == 1008, "the error of the daemon, as it came")
    for proof in (WRONG, GOOD):
        c = Client(port, ip="127.0.0.2")
        check(json.loads(c.ask(pair(proof)))["code"] == "limit" and c.next() == 1008, "too many failed attempts")
    check(len(daemon.pairs()) == before + 4, "past the limit the daemon is not asked")
    check(Client(port, ip="127.0.0.3").ask(pair()) == ACCEPTED, "another address can still pair")
    check(json.loads(Client(port, ip="127.0.0.2").ask(TOKEN))["remote"] == "phone", "and that one can still use a token")

    # El demonio cierra sin contestar, tarda o no está.
    c = Client(port, ip="127.0.0.4")
    check(json.loads(c.ask(pair(HANG)))["code"] == "no_daemon" and c.next() == 1011, "the daemon closes without an answer")
    c, began = Client(port, ip="127.0.0.4"), time.monotonic()
    check(json.loads(c.ask(pair(SLOW)))["code"] == "no_daemon" and c.next() == 1011, "the daemon does not answer")
    check(8 < time.monotonic() - began < 20, "it waits 10 s")
    away, _ = start(work, os.path.join(work, "nobody.sock"), "--cert", cert, "--key", key)
    for _ in range(6):
        c = Client(away)
        check(json.loads(c.ask(pair()))["code"] == "no_daemon" and c.next() == 1011, "without a daemon, and it is not a failed attempt")

    # Sin TLS no hay certificado al que ligar la prueba.
    before = len(daemon.seen)
    plain, _ = start(work, daemon.path)
    c = Client(plain, tls=False)
    check(json.loads(c.ask(pair()))["code"] == "pair" and c.next() == 1008, "without TLS it is refused")
    check(len(daemon.seen) == before, "without asking the daemon")

    # `remote`, como siempre: con y sin TLS.
    for where, tls in ((port, True), (plain, False)):
        for first in (TOKEN, f"remote {TOKEN}"):
            before = len(daemon.seen)
            c = Client(where, tls)
            check(json.loads(c.ask(first))["remote"] == "phone", "a token")
            check(json.loads(c.ask("read home.light"))["echo"] == "read home.light", "and its commands")
            check(json.loads(c.ask("read a\nread b"))["code"] == "usage", "one command per message")
            check(daemon.seen[before] == [f"remote {TOKEN}", "read home.light"], "what reaches the daemon")
        c = Client(where, tls)
        check(json.loads(c.ask(base64.b64encode(b"no").decode()))["code"] == "denied" and c.next() == 1008, "a bad token")
        c = Client(where, tls)
        check(json.loads(c.ask("not a token"))["code"] == "invalid_token" and c.next() == 1008, "something that is not a token")
        c = Client(where, tls)
        check(json.loads(c.ask("pairABCD"))["code"] == "denied", "a token that starts with pair is a token")

    # El registro: quién y qué, nunca la prueba ni el token.
    text = open(log).read()
    check('127.0.0.1: paired "laptop"' in text and "127.0.0.2: pair: too many attempts" in text, "the log says what happened")
    check(not any(secret in text for secret in (PAIRED, TOKEN, GOOD, WRONG, NONCE, "e" * 64)), "the log has no proofs or tokens")
    daemon.stop.set()


with tempfile.TemporaryDirectory(prefix="gateway-") as work:
    try:
        tests(work)
    except Exception:
        import traceback
        traceback.print_exc()
        check(False, "exception")
    for process, log in running:
        process.send_signal(signal.SIGTERM)
        try:
            code = process.wait(20)
        except subprocess.TimeoutExpired:
            process.kill()
            code = "it did not stop"
        text = open(log.name).read()
        check(code == 0 and "Sanitizer" not in text, f"the gateway ends well ({code})\n{text}")
print(f"{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
