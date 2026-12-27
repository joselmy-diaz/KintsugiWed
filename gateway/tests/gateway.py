"""Lo que comparten las pruebas de la pasarela: arrancarla de verdad, un demonio de mentira, un
WebSocket de cliente y un certificado temporal. No toca el demonio del sistema."""
import base64, json, os, re, signal, socket, ssl, struct, subprocess, sys, tempfile, threading, time, traceback

GATEWAY, OPENSSL = sys.argv[1], sys.argv[2]
TOKEN = base64.b64encode(b"a good token").decode()
passed = failed = 0
running = []


def check(cond, what):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print("FAIL:", what, flush=True)


class Client:
    """Un WebSocket: `next()` da el texto de cada mensaje, y al cerrar, el código."""

    def __init__(self, port, tls=True, ip="127.0.0.1", small=False):
        raw = socket.socket()
        raw.settimeout(30)
        if small:   # que lo que no se lee se note pronto al otro lado
            raw.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        raw.bind((ip, 0))
        raw.connect(("127.0.0.1", port))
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
        elif size == 127:
            size = struct.unpack(">Q", self.take(8))[0]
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


def start(work, daemon, *options, before=None, listen="127.0.0.1"):
    log = open(os.path.join(work, f"gateway-{len(running)}.log"), "w+")
    process = subprocess.Popen([GATEWAY, "--listen", listen + ":0", "--socket", daemon, *options], stdout=log, stderr=log, preexec_fn=before)
    running.append((process, log))
    for _ in range(500):
        log.flush()
        match = re.search(r"listening on [^ ]*:(\d+) ", open(log.name).read())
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


def certificate(work, name="cert", days=2, key=None, names="IP:127.0.0.1"):
    """Un certificado para `names`; con `key`, para esa clave en vez de una nueva."""
    cert, own = os.path.join(work, name + ".pem"), key or os.path.join(work, name + ".key")
    if not key:
        subprocess.run([OPENSSL, "genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-384", "-out", own], check=True, capture_output=True)
    ends = time.strftime("%Y%m%d%H%M%SZ", time.gmtime(time.time() + days * 86400))
    subprocess.run([OPENSSL, "req", "-x509", "-new", "-key", own, "-subj", "/CN=gateway test", "-addext", "subjectAltName=" + names,
                    "-not_before", "20200101000000Z", "-not_after", ends, "-out", cert], check=True, capture_output=True)
    return cert, own


def main(tests):
    """Las pruebas en una carpeta temporal; toda pasarela tiene que acabar bien y sin avisos de un sanitizer."""
    with tempfile.TemporaryDirectory(prefix="gateway-") as work:
        try:
            tests(work)
        except Exception:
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
