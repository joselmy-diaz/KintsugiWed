// Una shell de esta máquina para la página (bin/kintsugi-web.js --terminal).
//
// QUIEN ENTRE AQUÍ EJECUTA LO QUE QUIERA CON TU USUARIO: quien llama comprueba
// antes la sesión, el Host y el Origin.
//
// Cada conexión tiene su proceso (kintsugictl src/bridge.pz, con el plugin
// terminal de C); al cerrarse la página se cierran sus terminales.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { TEXT, openWebSocket, refuse } from "../../bin/websocket.js";

const bridge = fileURLToPath(new URL("./bridge.pz", import.meta.url));

const MAX_MESSAGE = 1 << 20;     // lo que se pega puede ser largo
const MAX_CONNECTIONS = 8;
const MAX_TERMINALS = 16;        // por conexión
const POLL_MS = 33;
const OPS = { key: ["key"], write: ["text"], paste: ["text"], resize: ["cols", "rows"] };

/** El proceso con el plugin: call(orden) da su respuesta, en orden. */
function startBridge(cli, onExit) {
    const child = spawn(cli, [bridge], { cwd: homedir(), stdio: ["pipe", "pipe", "inherit"] });
    const waiting = [];
    let dead = false;
    const end = () => { if (dead) return; dead = true; for (const f of waiting.splice(0)) f(null); onExit(); };
    child.on("error", (e) => { process.stderr.write(`terminal: ${cli}: ${e.message}\n`); end(); });
    child.on("exit", end);
    child.stdin.on("error", end);
    createInterface({ input: child.stdout }).on("line", (line) => {
        if (!line.startsWith("=")) { process.stderr.write(`${line}\n`); return; }
        waiting.shift()?.(JSON.parse(line.slice(1)).value ?? null);
    });
    return {
        call: (request) => new Promise((resolve) => {
            if (dead) { resolve(null); return; }
            waiting.push(resolve);
            child.stdin.write(`${JSON.stringify(request)}\n`);
        }),
        stop: () => { child.stdin.end(); setTimeout(() => child.kill(), 2000).unref(); },
    };
}

function serve(req, socket, cli, expires, onEnd) {
    let timer = null, run = null;
    const terminals = new Map();   // id de la página -> {id, scroll, force}
    const web = openWebSocket(req, socket, {
        accept: TEXT, max: MAX_MESSAGE,
        onMessage: (body) => message(body.toString()).catch(() => web.close(1008, "bad message")),
        onClose: () => { clearInterval(timer); onEnd(); run?.stop(); },
    });
    if (!web) { onEnd(); return; }
    const send = (message) => web.send(JSON.stringify(message));
    run = startBridge(cli, () => web.close(1011, "the terminal program ended"));
    setTimeout(() => web.close(1008, "the session expired"), Math.max(0, expires - Date.now())).unref();

    const poll = async () => {
        if (web.pending() > MAX_MESSAGE) return;   // la página no da abasto
        for (const [page, t] of terminals) {
            if (t.id === null || t.busy) continue;
            t.busy = true;
            const force = t.force;
            t.force = false;
            const r = await run.call({ op: "poll", id: t.id, scroll: t.scroll, force });
            t.busy = false;
            if (!terminals.has(page) || !r?.info) continue;
            const info = JSON.stringify(r.info);
            const screen = r.screen ?? null;   // to_json no escribe los null
            if (screen !== null || info !== t.info) send({ id: page, info: r.info, screen });
            t.info = info;
        }
    };

    timer = setInterval(poll, POLL_MS);

    const message = async (text) => {
        const m = JSON.parse(text);
        const t = terminals.get(m.id);
        if (m.op === "open") {
            if (t || !Number.isInteger(m.id) || terminals.size >= MAX_TERMINALS) { send({ id: m.id, failed: true }); return; }
            const added = { id: null, scroll: 0, force: true, info: "" };
            terminals.set(m.id, added);
            const id = await run.call({ op: "open", options: m.options ?? {} });
            if (id === null) { terminals.delete(m.id); send({ id: m.id, failed: true }); return; }
            added.id = id;
            for (const f of added.later ?? []) f();
            return;
        }
        if (!t) return;
        // Lo que llega antes de que se abra, después y en orden.
        if (t.id === null) await new Promise((r) => { (t.later ??= []).push(r); });
        if (m.op === "scroll") { t.scroll = Math.max(0, Math.trunc(Number(m.lines)) || 0); t.force = true; return; }
        if (m.op === "close") { terminals.delete(m.id); await run.call({ op: "close", id: t.id }); return; }
        const fields = Object.hasOwn(OPS, m.op) ? OPS[m.op] : null;
        if (!fields) return;
        if (m.op === "resize") t.force = true;
        await run.call({ op: m.op, id: t.id, ...Object.fromEntries(fields.map((f) => [f, m[f] ?? null])) });
    };
}

/** Atiende los WebSocket: function (req, socket, cuándo caduca), para peticiones ya comprobadas. */
export function terminalServer({ cli }) {
    let connections = 0;
    return (req, socket, expires) => {
        if (connections >= MAX_CONNECTIONS) return refuse(socket, "503 Service Unavailable");
        connections++;
        serve(req, socket, cli, expires, () => { connections--; });
    };
}
