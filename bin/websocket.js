// El lado del servidor de un WebSocket, para la terminal y las apps instaladas:
// mensajes enteros, sin extensiones. Quien llama comprueba antes la sesión, el
// Host y el Origin.

import { createHash } from "node:crypto";

export const TEXT = 1, BINARY = 2;

function frame(op, data) {
    const n = data.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    if (n >= 126) {
        head[0] = 0x80 | op;
        if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); } else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    }
    return Buffer.concat([head, data]);
}

/** Contesta a la petición sin abrirlo. */
export const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);

/** Lo abre, o contesta el error y da null. `accept` es TEXT o BINARY: lo único que
 *  puede mandar la página. Da {send(datos), close(código, motivo), pending()}. */
export function openWebSocket(req, socket, { accept, max, onMessage, onClose }) {
    const key = req.headers["sec-websocket-key"];
    if (!key || req.headers["sec-websocket-version"] !== "13") { refuse(socket, "400 Bad Request"); return null; }
    const hash = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${hash}\r\n\r\n`);
    socket.setNoDelay(true);

    let buffer = Buffer.alloc(0), closed = false;
    const close = (code, reason = "") => {
        if (closed) return;
        closed = true;
        onClose();
        const text = Buffer.from(reason).subarray(0, 120), body = Buffer.alloc(2 + text.length);
        body.writeUInt16BE(code);
        text.copy(body, 2);
        socket.end(frame(8, body));
        setTimeout(() => socket.destroy(), 1000).unref();
    };
    socket.on("error", () => close(1006));
    socket.on("close", () => close(1006));
    socket.on("data", (data) => {
        buffer = Buffer.concat([buffer, data]);
        while (!closed && buffer.length >= 2) {
            const op = buffer[0] & 15;
            let n = buffer[1] & 127, at = 2;
            // Una página manda mensajes enteros y con máscara.
            if (!(buffer[0] & 0x80) || !(buffer[1] & 0x80)) { close(1002, "bad frame"); return; }
            if (n === 126) { if (buffer.length < 4) return; n = buffer.readUInt16BE(2); at = 4; }
            else if (n === 127) { if (buffer.length < 10) return; n = Number(buffer.readBigUInt64BE(2)); at = 10; }
            if (n > max) { close(1009, "message too long"); return; }
            if (buffer.length < at + 4 + n) return;
            const mask = buffer.subarray(at, at + 4), body = Buffer.from(buffer.subarray(at + 4, at + 4 + n));
            for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
            buffer = buffer.subarray(at + 4 + n);
            if (op === 8) close(1000);
            else if (op === 9) socket.write(frame(10, body));
            else if (op === accept) onMessage(body);
            else if (op !== 10) close(1003, accept === TEXT ? "text only" : "binary only");
        }
    });
    return {
        send: (data) => { if (!closed) socket.write(frame(typeof data === "string" ? TEXT : BINARY, Buffer.from(data))); },
        close,
        pending: () => socket.writableLength,
    };
}
