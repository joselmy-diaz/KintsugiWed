#!/usr/bin/env node
// kintsugi-web no tiene WebSocket: el servidor no lo acepta, ninguna página lo abre y lo
// que lo necesita lo dice.   uso: node no_sockets.js [kintsugictl] [kintsugi-web]
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import terminal from "../../terminal/src/index.js";
import { VM } from "../../vm/src/index.js";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-off-"));
const app = (name, code) => {
    const dir = join(work, "share/kintsugi/apps", name, "files");
    mkdirSync(dir, { recursive: true });
    if (code) { writeFileSync(join(dir, "main.pz"), code); writeFileSync(join(dir, "../main"), "main.pz"); }
    writeFileSync(join(work, `share/applications/kintsugi-${name}.desktop`), `[Desktop Entry]\nName=${name}\nExec="${cli}" run ${name}\n`);
};
mkdirSync(join(work, "share/applications"), { recursive: true });
mkdirSync(join(work, "run"), { mode: 0o700 });
writeFileSync(join(work, "hello.pz"), 'console.log("hi");\n');
app("good", '!# app\nconsole.log("hi");\n');
app("files", '!# app\n!# import "fs"\nconsole.log(fs.dir());\n');
app("old", null);
const env = { ...process.env, XDG_DATA_HOME: join(work, "share"), XDG_RUNTIME_DIR: join(work, "run"), KINTSUGI_REMOTE: "ws://x/", KINTSUGI_REMOTE_TOKEN: "secret-token" };
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

const server = spawn(web, [join(work, "hello.pz"), "--apps", "--port", "0", "--kintsugictl", cli], { env, stdio: ["ignore", "pipe", "pipe"] });
let out = "", err = "";
server.stdout.on("data", (d) => { out += d; });
server.stderr.on("data", (d) => { err += d; });
try {
    for (let i = 0; i < 250 && !/key=[\w-]+\n/.test(out); i++) await new Promise((r) => setTimeout(r, 20));
    const [, at, key] = /(http:\/\/[\d.:]+)\/\w*\?key=([\w-]+)/.exec(out);
    const cookie = (await fetch(`${at}/?key=${key}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    const get = async (path) => { const r = await fetch(at + path, { headers: { cookie } }); return { status: r.status, csp: r.headers.get("content-security-policy") ?? "", body: await r.text() }; };
    const upgrade = (path) => new Promise((done, fail) => {
        const r = request(at + path, { headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==", Origin: at, Cookie: cookie } });
        r.on("response", (a) => { a.resume(); done(a.statusCode); });
        r.on("upgrade", (a, s) => { s.destroy(); done(101); });
        r.on("error", fail);
        r.end();
    });
    check(err.includes("KINTSUGI_REMOTE is not used"), "it says that the daemon is not used");
    for (const path of ["/hello", "/good"]) {
        const p = await get(path);
        check(p.status === 200 && p.body.includes("_app.kbc") && !/wss?:|secret-token/.test(p.body), `${path}: runs in the browser, without sockets`);
        check(p.csp.includes("connect-src http: https:") && !p.csp.includes("ws"), `${path}: the browser does not let it open one`);
    }
    for (const path of ["/", "/hello", "/good"]) check(await upgrade(path) === 403, `${path}: refused`);
    const files = await get("/files"), old = await get("/old");
    check(files.status === 500 && files.body.includes("cannot run in the browser") && files.body.includes("fs"), "an app that uses the computer says why it does not open");
    check(old.status === 500 && old.body.includes("Install it again"), "one installed before, to install it again");
} catch (e) {
    check(false, e.stack);
}
server.kill();

// Un programa que conecta con otro demonio en una página: lo dice y no abre nada.
writeFileSync(join(work, "far.pz"), '!# import "daemon"\nconsole.log(daemon.connect("ws://127.0.0.1:1/", "t"));\n');
const built = spawnSync(cli, ["-i", join(work, "far.pz")], { encoding: "utf8" });
let text = "", opened = false;
const vm = new VM({ write: (t) => { text += t; }, log: (l, t) => { text += t; }, host: { daemon: { off: true }, WebSocket: class { constructor() { opened = true; } } } });
try {
    vm.load(readFileSync(join(work, "far.pz.kbc")));
    await vm.run();
} catch (e) { text += e.message + built.stdout + built.stderr; }
check(!opened && text.includes("WebSockets are off"), `daemon.connect says it: ${text}`);

// Lo mismo con el plugin terminal: el programa sigue.
writeFileSync(join(work, "shell.pz"), '!# import "terminal"\nvar t = terminal.open({});\nconsole.log("open", t == null, terminal.write(t, "ls"), terminal.screen(t) == null, terminal.info(t) == null, terminal.close(t));\n');
spawnSync(cli, ["-i", join(work, "shell.pz")], { env: { ...env, KINTSUGI_PLUGIN_PATH: [env.KINTSUGI_PLUGIN_PATH, fileURLToPath(new URL("../../site/plugin", import.meta.url))].filter(Boolean).join(":") } });
text = "";
try {
    const page = new VM({ plugins: { terminal }, write: (t) => { text += t; }, log: (l, t) => { text += `${t}\n`; } });
    page.load(readFileSync(join(work, "shell.pz.kbc")));
    await page.run();
} catch (e) { text += e.message; }
check(text.includes("there is no terminal in a page") && text.includes("open true false true true false"), `a program with a terminal goes on without it: ${text}`);

rmSync(work, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
