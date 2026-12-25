// Una app de esta máquina, en la página (bin/kintsugi-web.js --apps y --server): corre aquí
// sin abrir ventana (el backend por un socket de Trama, TRAMA_REMOTE_FD) y por el
// WebSocket va su documento (o sus fotogramas, si solo pinta) y vuelven los eventos.
//
// QUIEN ENTRE AQUÍ USA TUS APPS COMO TÚ: quien llama comprueba antes la sesión,
// el Host y el Origin, y que la app sea de las instaladas o de las de --server.
//
// Un mensaje de Trama (bindings/kintsugi/include/tk_remote.h o src/backend_remote.c) es un mensaje binario
// del WebSocket; aquí solo se pone y se quita la longitud. De más salen E (texto:
// por qué no se pudo) y no hace falta comprimir: es la propia máquina.

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { BINARY, openWebSocket, refuse } from "../../bin/websocket.js";

const MAX_MESSAGE = 4 << 20;             // de la página: un campo entero (lo mismo en page.js y en tk_remote.c)
const MAX_FRAME = 8192 * 8192 * 4 + 64;  // de la app
const MAX_CONNECTIONS = 8;
const START_MS = 10000;                  // hasta el primer mensaje de la app
const STOP_MS = 5000;                    // para que termine sola al cerrar la página

function serve(req, socket, { program, args, env, cwd = homedir() }, expires, onEnd) {
    let child = null, ended = false, started = false, said = "";
    const stop = () => {   // la app ve que se fue la página y cierra su ventana
        if (!child || ended) return;
        child.stdio[3].destroy();
        setTimeout(() => { if (!ended) child.kill("SIGTERM"); }, STOP_MS).unref();
        setTimeout(() => { if (!ended) child.kill("SIGKILL"); }, 2 * STOP_MS).unref();
    };
    const web = openWebSocket(req, socket, {
        accept: BINARY, max: MAX_MESSAGE,
        onMessage(body) {
            if (!body.length || ended || !child) return;
            const length = Buffer.alloc(4);
            length.writeUInt32LE(body.length);
            child.stdio[3].write(Buffer.concat([length, body]));
        },
        onClose: () => { onEnd(); stop(); },
    });
    if (!web) { onEnd(); return; }
    setTimeout(() => web.close(1008, "the session expired"), Math.max(0, expires - Date.now())).unref();
    const failed = (why) => { web.send(Buffer.from(`E${why}`)); web.close(1011, "the app could not start"); };

    child = spawn(program, args, { cwd, env: { ...env, TRAMA_REMOTE_FD: "3", TRAMA_REMOTE_HTML: "1" }, stdio: ["ignore", "pipe", "pipe", "pipe"] });
    const late = setTimeout(() => { if (!started) failed("It did not send its window: it needs a Trama with TRAMA_REMOTE_FD"); }, START_MS);
    late.unref();
    // Lo que escribe la app, a la salida de errores; el final, por si no arranca.
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { process.stderr.write(d); said = (said + d).slice(-2000); });
    child.on("error", (e) => { ended = true; clearTimeout(late); failed(`${program}: ${e.message}`); });
    child.on("close", () => {
        ended = true;
        clearTimeout(late);
        if (started) web.close(1000, "the app closed"); else failed(said.trim() || "It ended without opening a window");
    });

    let parts = [], size = 0, need = 4, length = -1;
    const app = child.stdio[3];
    app?.on("error", () => {});
    app?.on("data", (data) => {
        parts.push(data);
        size += data.length;
        while (size >= need) {
            const all = parts.length === 1 ? parts[0] : Buffer.concat(parts), taken = all.subarray(0, need), rest = all.subarray(need);
            parts = rest.length ? [rest] : [];
            size = rest.length;
            if (length < 0) {
                length = need = taken.readUInt32LE();
                if (length < 1 || length > MAX_FRAME) { web.close(1011, "bad message from the app"); return; }
            } else {
                started = true;
                web.send(taken);
                length = -1;
                need = 4;
            }
        }
    });
}

/** Atiende los WebSocket: function (req, socket, {program, args, env, cwd}, cuándo caduca), para peticiones ya comprobadas. */
export function screenServer() {
    let connections = 0;
    return (req, socket, launch, expires) => {
        if (connections >= MAX_CONNECTIONS) return refuse(socket, "503 Service Unavailable");
        connections++;
        serve(req, socket, launch, expires, () => { connections--; });
    };
}
