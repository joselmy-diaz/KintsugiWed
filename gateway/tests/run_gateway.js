#!/usr/bin/env node
// La pasarela de verdad con un demonio de mentira (un socket que contesta
// líneas JSON): el token, las órdenes, lo que se rechaza y /health. No toca el
// demonio del sistema.
//
// uso: node run_gateway.js RUTA/kintsugi-gateway

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const program = process.argv[2];
if (!program) { process.stderr.write("usage: run_gateway.js PATH/kintsugi-gateway\n"); process.exit(2); }
const work = mkdtempSync(join(tmpdir(), "gateway-")), path = join(work, "daemon.sock");
const TOKEN = Buffer.from("a good token").toString("base64");
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

const seen = [];
const daemon = createServer((socket) => {
    let text = "";
    socket.on("error", () => {});
    socket.on("data", (d) => {
        text += d;
        for (let i; (i = text.indexOf("\n")) >= 0; text = text.slice(i + 1)) {
            const line = text.slice(0, i);
            seen.push(line);
            const answer = line.startsWith("remote ")
                ? line === `remote ${TOKEN}` ? { version: 1, ok: true, remote: "phone", expires: 0 } : { version: 1, ok: false, code: "denied" }
                : { version: 1, ok: true, echo: line };
            socket.write(JSON.stringify(answer) + "\n");
        }
    });
});

const until = async (f) => { for (let i = 0; i < 100; i++) { if (await f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

/** Un WebSocket con sus mensajes y su cierre. */
function open(port) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`), queue = [], waiting = [];
    const give = (v) => (waiting.length ? waiting.shift()(v) : queue.push(v));
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => give(JSON.parse(e.data));
    ws.onclose = (e) => give({ closed: e.code });
    const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiting.push(r)));
    return new Promise((resolve, reject) => {
        ws.onopen = () => resolve({ ws, next, ask: (t) => { ws.send(t); return next(); } });
        ws.onerror = () => reject(new Error("could not connect"));
    });
}

const timer = setTimeout(() => { console.log("FAIL: timeout"); finish(1); }, 20000);
let gateway;
function finish(code) {
    clearTimeout(timer);
    gateway?.kill();
    daemon.close();
    rmSync(work, { recursive: true, force: true });
    process.exit(code);
}

try {
    await new Promise((r) => daemon.listen(path, r));
    gateway = spawn(program, ["--listen", "127.0.0.1:0", "--socket", path, "--max-per-ip", "4"], { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    const port = await new Promise((resolve, reject) => {
        const read = (d) => { log += d; const m = /127\.0\.0\.1:(\d+)/.exec(log); if (m && m[1] !== "0") resolve(Number(m[1])); };
        gateway.stdout.on("data", read);
        gateway.stderr.on("data", read);
        gateway.on("exit", () => reject(new Error(`the gateway ended: ${log}`)));
    });
    gateway.removeAllListeners("exit");

    check(await (await fetch(`http://127.0.0.1:${port}/health`)).text().then((t) => t.trim()) === "ok", "/health");

    const good = await open(port);
    check((await good.ask(TOKEN)).remote === "phone", "a good token is accepted");
    check((await good.ask("read home.light")).echo === "read home.light", "a command goes to the daemon and back");
    check((await good.ask("read a\nread b")).code === "usage", "one command per message");
    check(!seen.some((l) => l === "read b"), "the second line does not reach the daemon");
    good.ws.send(new Uint8Array([1, 2]));
    check((await good.next()).closed === 1003, "binary messages are refused");

    const bad = await open(port);
    check((await bad.ask(Buffer.from("no").toString("base64"))).ok === false, "a bad token is denied");
    check((await bad.next()).closed === 1008, "and the connection is closed");

    const big = await open(port);
    await big.ask(TOKEN);
    check((await big.ask("x".repeat(70000))).closed === 1009, "a message over 64 KiB");

    const many = await open(port);
    await many.ask(TOKEN);
    for (let i = 0; i < 130; i++) many.ws.send("hello");
    const answers = [];
    for (let i = 0; i < 130; i++) answers.push(await many.next());
    check(answers.some((a) => a.code === "limit"), "at most 100 messages per second");
    many.ws.close();
    good.ws.close();

    // Las conexiones que no dicen nada cuentan: una dirección no ocupa todo.
    await until(async () => { const r = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null); return r?.ok; });
    // Si las de antes aún no se cerraron, alguna se rechaza: se abre otra vez.
    const quiet = () => { const s = connect(port, "127.0.0.1"); s.on("error", () => {}); s.on("close", () => { s.gone = true; }); s.resume(); return s; };
    const silent = Array.from({ length: 4 }, quiet);
    const health = async () => (await fetch(`http://127.0.0.1:${port}/health`, { headers: { connection: "close" } }).catch(() => null))?.status;
    check(await until(async () => { silent.forEach((s, i) => { if (s.gone) silent[i] = quiet(); }); return (await health()) === 429; }), "silent connections count for --max-per-ip");
    for (const s of silent) s.destroy();
    check(await until(async () => (await health()) === 200), "and leave their place when they close");
} catch (e) {
    check(false, e.stack || String(e));
}
console.log(`${passed} passed, ${failed} failed`);
finish(failed ? 1 : 0);
