#!/usr/bin/env node
// El servidor de verdad con el plugin de la VM web: abrir, escribir, teclas,
// tamaño, historial y fin; las páginas, y lo que se rechaza (clave, origen, Host).
//
// uso: node run_terminal.js [kintsugictl]   (con el plugin terminal instalado)

import { spawn } from "node:child_process";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { RemoteView } from "../../screen/src/html.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KDict, toPlain, toValue } from "../../vm/src/values.js";
import plugin from "../src/index.js";
import { chunks, message } from "../../screen/src/page.js";

const cli = process.argv[2] || "kintsugictl";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-test-"));
mkdirSync(join(work, "apps"));
mkdirSync(join(work, "run"), { mode: 0o700 });
writeFileSync(join(work, "apps", "hello.pz"), 'console.log("hi");\n');
writeFileSync(join(work, "apps", "broken.pz"), "var = ;\n");
writeFileSync(join(work, "apps", "data.txt"), "data");
writeFileSync(join(work, "apps", ".hidden"), "secret");
writeFileSync(join(work, "outside.txt"), "secret");
// Una app instalada de mentira: habla como Trama con TRAMA_REMOTE_FD, repite lo
// que le llega y apunta con qué la llaman y cuándo se va la página.
mkdirSync(join(work, "share/applications"), { recursive: true });
mkdirSync(join(work, "share/kintsugi/icons"), { recursive: true });
const program = join(work, "fakectl");
mkdirSync(join(work, "share/kintsugi/apps/notes"), { recursive: true });
writeFileSync(join(work, "share/kintsugi/apps/notes/folder"), "/sub");
writeFileSync(program, `#!${process.execPath}
const fs = require("node:fs"), net = require("node:net"), e = process.env;
fs.writeFileSync("${work}/ran", JSON.stringify([process.argv.slice(2), e.KINTSUGI_REMOTE ?? "", e.KINTSUGI_APP_DIR ?? "", e.TRAMA_REMOTE_FD]));
if (process.argv[3] === "broken") { console.error("no font"); process.exit(1); }
const s = new net.Socket({ fd: 3 });
const put = (b) => { const n = Buffer.alloc(4); n.writeUInt32LE(b.length); s.write(n); s.write(b); };
put(Buffer.from("THello ñ"));
put(Buffer.concat([Buffer.from("F"), Buffer.alloc(300000, 7)]));
let all = Buffer.alloc(0);
s.on("data", (d) => {
    all = Buffer.concat([all, d]);
    while (all.length >= 4 && all.length >= 4 + all.readUInt32LE()) { const n = all.readUInt32LE(); if (all[4] === 81) process.exit(0); put(all.subarray(4, 4 + n)); all = all.subarray(4 + n); }
});
s.on("close", () => { fs.writeFileSync("${work}/left", ""); process.exit(0); });
`, { mode: 0o755 });
const entry = (name, icon) => writeFileSync(join(work, `share/applications/kintsugi-${name}.desktop`),
    `[Desktop Entry]\nName=My <b>${name}</b>\nExec="${program}" run ${name}\nIcon=${icon}\n`);
writeFileSync(join(work, "share/kintsugi/icons/a.svg"), "<svg/>");
entry("notes", join(work, "share/kintsugi/icons/a.svg"));
entry("spy", join(work, "outside.txt"));
entry("broken", "");   // se llama como un programa
const server = spawn(process.execPath, [fileURLToPath(new URL("../../bin/kintsugi-web.js", import.meta.url)), join(work, "apps"), "--port", "0", "--terminal", "--apps", "--kintsugictl", cli],
                     { env: { ...process.env, XDG_DATA_HOME: join(work, "share"), XDG_RUNTIME_DIR: join(work, "run"), KINTSUGI_REMOTE: "ws://x/" }, stdio: ["ignore", "pipe", "inherit"] });
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const finish = () => { server.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 30000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 250; i++) { if (f()) return true; await sleep(20); } return false; };

let text = "";
server.stdout.on("data", (d) => { text += d; });
await until(() => /key=[\w-]+\n/.test(text));
const [, ORIGIN, key] = /(http:\/\/[\d.:]+)\/\?key=([\w-]+)/.exec(text), port = new URL(ORIGIN).port;
const enter = await fetch(`${ORIGIN}/hello?key=${key}`, { redirect: "manual" });
const cookie = enter.headers.get("set-cookie")?.split(";")[0] ?? "";
const url = `ws://127.0.0.1:${port}/_terminal`;

class PageSocket extends WebSocket { constructor(to) { super(to, { headers: { origin: ORIGIN, cookie } }); } }
const page = (terminal) => {
    const log = [], f = plugin.functions({ host: { terminal }, log: (level, t) => log.push(t) });
    const call = (name, ...args) => toPlain(f[name](null, args.map(toValue)));
    return { log, call, screen: (id, o = {}) => call("screen", id, o).replace(/\x1b\[[0-9;]*m/g, ""), raw: (id) => call("screen", id, {}) };
};

try {
    const p = page({ url, WebSocket: PageSocket });
    const t = p.call("open", { command: "printf '\\033[31mrojo ñ\\033[0m\\n'; stty size; read x; echo \"leido $x\"; stty size; read y; seq 1 50; read z; exit 3", cols: 40, rows: 6 });
    check(await until(() => p.screen(t).includes("6 40")), "it runs in a terminal of that size");
    check(p.raw(t).includes("rojo ñ") && /\x1b\[0;31m/.test(p.raw(t)), "colors and UTF-8 arrive");
    p.call("resize", t, 50, 8);
    p.call("write", t, "ho");
    p.call("key", t, { key: "l", text: "l", ctrl: false, shift: false, alt: false });
    p.call("paste", t, "a");
    p.call("key", t, "Return");
    check(await until(() => p.screen(t).includes("leido hola")), "what is written arrives, in order");
    check(await until(() => p.screen(t).includes("8 50")), "resize reaches the program");
    p.call("key", t, "Return");
    check(await until(() => p.screen(t).includes("50") && p.call("info", t).history > 20), "there is history");
    p.screen(t, { scroll: 20 });
    check(await until(() => /^2\d$/m.test(p.screen(t, { scroll: 20 }))), "scroll shows older lines");
    const other = p.call("open", { command: "echo otra; sleep 60" });
    check(await until(() => p.screen(other).includes("otra")), "two terminals at once");
    // Info nueva sin pantalla nueva: la que había sigue.
    let lost = false;
    const quiet = p.call("open", { command: "printf fijo; sleep 60" });
    await until(() => p.screen(quiet).includes("fijo"));
    for (let i = 0; i < 20; i++) { await sleep(10); if (!p.call("screen", quiet)?.includes("fijo")) lost = true; }
    check(!lost, "the screen stays when only the info changes");
    p.call("close", quiet);
    p.call("key", t, "Return");
    check(await until(() => !p.call("info", t).alive) && p.call("info", t).exit_code === 3, "the exit code arrives");
    check(p.call("close", t) && p.call("close", other) && p.call("info", t) === null, "close");
    check(!p.log.length, "no errors: " + p.log);

    const bad = page({ url, WebSocket });
    const b = bad.call("open", { command: "echo no" });
    check(await until(() => !bad.call("info", b).alive) && bad.log[0]?.includes("could not connect"), "without the session it is refused: " + bad.log);
    const none = page(undefined);
    check(none.call("open", {}) === null && none.log.length === 1, "without a server open gives null and says why");

    const upgrade = (headers, path = "/_terminal") => new Promise((resolve) => {
        const r = request({ host: "127.0.0.1", port, path, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==", ...headers } });
        r.on("response", (res) => { res.resume(); resolve(res.statusCode); });
        r.on("upgrade", (res, s) => { s.destroy(); resolve(101); });
        r.on("error", () => resolve(0));
        r.end();
    });
    check(await upgrade({ Origin: ORIGIN, Cookie: cookie }) === 101, "the page gets in");
    check(await upgrade({ Origin: ORIGIN }) === 403, "without the cookie it is refused");
    check(await upgrade({ Origin: ORIGIN, Cookie: `${cookie}x` }) === 403, "a wrong cookie is refused");
    check(await upgrade({ Origin: "http://evil.example", Cookie: cookie }) === 403, "another origin is refused");
    check(await upgrade({ Origin: "http://127.0.0.1:1", Cookie: cookie }) === 403, "another port is another origin");
    check(await upgrade({ Cookie: cookie }) === 403, "without an origin it is refused");
    check(await upgrade({ Origin: ORIGIN, Cookie: cookie, Host: "evil.example" }) === 403, "another Host is refused");

    // Las páginas.
    check(enter.status === 303 && enter.headers.get("location") === "/hello" && /HttpOnly; SameSite=Strict/.test(enter.headers.get("set-cookie")), "the key gives the cookie and a clean address");
    const get = (path, headers = { cookie }) => new Promise((resolve) => request({ host: "127.0.0.1", port, path, headers }, (res) => {
        let body = ""; res.on("data", (d) => { body += d; }).on("end", () => resolve({ status: res.statusCode, body, to: res.headers.location }));
    }).end());
    const status = async (path, headers) => (await get(path, headers)).status;
    check(await status("/hello") === 200 && await status("/hello/_app.kbc") === 200, "a program has its short address");
    check((await get("/")).body.includes('href="/hello"'), "/ lists the programs");
    check((await get("/hello/data.txt")).body === "data", "the files next to it");
    check((await get("/broken")).status === 500, "a program with errors says so");
    for (const path of ["/hello/../outside.txt", "/hello/%2e%2e/outside.txt", "/hello/..%2foutside.txt", "/hello/.hidden", "/_web/bin/kintsugi-web.js", "/_web/vm/src/../package.json", "/nothing"]) {
        check(await status(path) === 404, `${path} is not served`);
    }
    // Una app como HTML: lo que manda se dibuja y lo que se hace vuelve.
    {
        const sent = [], view = new RemoteView((type, _, text) => sent.push([type, text]), () => {});
        const last = () => JSON.parse(sent.at(-1)[1]);
        const doc = { t: "ui", c: [{ t: "text", a: ["href", "/x"], c: ["Hi <b>"] }, { t: "button", a: ["onClick", "f"], c: ["Go"] }, { t: "input", a: ["bind", "name"] }, { t: "input", a: ["bind", "age", "type", "number", "max", "50"] }, { t: "image", a: ["src", "a.png"] }, { t: "image", a: ["src", "/etc/passwd"] }] };
        const themed = view.receive({ rev: 3, seen: 0, menu: false, values: { name: "Ana", age: "30" }, doc, points: {}, files: { "a.png": "1" }, theme: { colors: { canvas: [1, 2, 3, 255] }, sizes: {} } });
        check(themed && view.html.includes("Hi &lt;b") && view.html.includes("<button") && view.html.includes('value="Ana"') && !view.html.includes("etc/passwd") && !view.html.includes("href"), "an app is drawn with HTML: " + view.html.slice(0, 200));
        check(sent.length === 1 && sent[0][0] === "I" && sent[0][1] === "a.png", "it asks for the files of the document only");
        const index = (n) => view.nodes.findIndex((x) => x?.index === n);
        view.dispatch("onClick", [index(2)]);
        check(last().name === "onClick" && last().rev === 3 && last().nodes[0] === 2, "a click says which element of which document");
        view.dispatch("input", [index(3)], "Zoe");
        const typed = last().seq;
        view.receive({ rev: 3, seen: typed - 1, values: { name: "Ana", age: "30" } });
        check(view.bindValue("name") === "Zoe", "what is being written is not lost with an old answer");
        view.receive({ rev: 3, seen: typed, values: { name: "ZOE", age: "30" } });
        check(view.bindValue("name") === "ZOE", "and the program has the last word");
        check(view.dispatch("input", [index(4)], "99") === "50" && last().value === "50", "a number stays in its limits");
        check(view.openMenu(null).length === 0, "without a menu it asks nothing");
        view.close();
    }

    // Las apps instaladas.
    const home = (await get("/")).body;
    check(home.includes('href="/notes"') && home.includes('href="/_app/broken"') && home.includes("My &#60;b&#62;notes"), "/ lists the installed apps, escaped");
    check((await get("/_icon/notes")).body === "<svg/>" && await status("/_icon/spy") === 404, "only the icons kintsugictl copied");
    check((await get("/notes")).body.includes("/_screen/notes") && (await get("/_app/broken")).body.includes("/_screen/broken"), "an app has its page");
    check(await status("/broken") === 500 && await status("/_app/other") === 404, "a program with the same name goes first");
    check(await status("/_web/screen/src/page.js") === 200 && await status("/_web/bin/installed.js") === 404, "the code of the page, not the server's");
    for (const [headers, what] of [[{ Origin: ORIGIN }, "the session"], [{ Cookie: cookie }, "the origin"], [{ Origin: "http://127.0.0.1:1", Cookie: cookie }, "its own origin"], [{ Origin: ORIGIN, Cookie: cookie, Host: "evil.example" }, "the Host"]]) {
        check(await upgrade(headers, "/_screen/notes") === 403, `an app needs ${what}`);
    }
    check(await upgrade({ Origin: ORIGIN, Cookie: cookie }, "/_screen/other") === 404 && !existsSync(join(work, "ran")), "only what is installed runs");
    const open = (name) => {
        const s = new PageSocket(`ws://127.0.0.1:${port}/_screen/${name}`), got = [];
        s.binaryType = "arraybuffer";
        s.onmessage = ({ data }) => got.push(Buffer.from(data));
        s.onclose = (e) => { s.reason = e.reason; };
        return { s, got, has: (t) => got.some((m) => m.toString().startsWith(t)) };
    };
    const app = open("notes");
    check(await until(() => app.got.length >= 2) && app.has("THello ñ") && app.got[1].length === 300001 && app.got[1].at(-1) === 7, "its messages arrive whole");
    check(readFileSync(join(work, "ran"), "utf8") === JSON.stringify([["--app", "notes", "--"], "", join(work, "share/kintsugi/apps/notes/files/sub"), "3"]), "it runs as installed, with its own daemon");
    app.s.send(message("K", [1, 2], "Left"));
    app.s.send(message("V", [], "x".repeat(70000)));
    check(await until(() => app.got.length >= 4) && app.got[2].equals(Buffer.from(message("K", [1, 2], "Left"))) && app.got[3].length === 70001, "what the page sends reaches it, in order");
    app.s.close();
    check(await until(() => existsSync(join(work, "left"))), "closing the page closes the app");
    const ends = open("notes");
    await until(() => ends.got.length >= 2);
    ends.s.send(message("Q"));
    check(await until(() => ends.s.reason === "the app closed"), "the page knows when it closes");
    const bad2 = open("broken");
    check(await until(() => bad2.s.reason) && bad2.has("Eno font"), "why it did not open");
    check(chunks("a".repeat(30) + "ññ").join("|") === "a".repeat(30) + "|ññ", "long text in pieces, without breaking a character");
    // Las sesiones y su control.
    const record = join(work, "run/kintsugi-web", `${port}.json`), { url: at, token } = JSON.parse(readFileSync(record, "utf8"));
    check((statSync(record).mode & 0o777) === 0o600 && (statSync(join(work, "run/kintsugi-web")).mode & 0o777) === 0o700, "only the user can read the control");
    const order = async (path, method = "POST", headers = { authorization: `Bearer ${token}` }) => { const r2 = await fetch(at + path, { method, headers }); return { status: r2.status, body: await r2.json() }; };
    check((await order("", "GET", { cookie })).status === 403 && (await order("/stop", "POST", { cookie, origin: ORIGIN })).status === 403, "a page cannot use the control");
    check((await order("", "GET", { authorization: "Bearer x" })).status === 403 && (await order("/link", "POST", { authorization: `Bearer ${token}`, origin: ORIGIN })).status === 403, "nor with another secret or an origin");
    const login = async (k, headers = {}) => { const r2 = await fetch(`${ORIGIN}/?key=${k}`, { redirect: "manual", headers }); return r2.headers.get("set-cookie")?.split(";")[0] ?? null; };
    const second = await login(key, { "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" });
    const listed = (await order("", "GET")).body;
    check(second !== cookie && listed.sessions.length === 2 && listed.sessions[1].browser === "Firefox on Linux" && listed.terminal && listed.apps, "each browser has its session");
    check(!JSON.stringify(listed).includes(second.split("=")[1]), "the list does not carry the cookies");
    check(await login(key, { cookie: second }) === second && (await order("", "GET")).body.sessions.length === 2, "the same browser keeps its own");
    rmSync(join(work, "left"), { force: true });
    const live = new WebSocket(`ws://127.0.0.1:${port}/_screen/notes`, { headers: { origin: ORIGIN, cookie: second } });
    let cut = false, begun = false;
    live.onmessage = () => { begun = true; };
    live.onclose = () => { cut = true; };
    await until(() => begun);
    check((await order("", "GET")).body.sessions[1].using.length === 1, "what a session has open");
    // Los permisos de una sesión.
    const other2 = listed.sessions[1].id, shot = async (path) => (await get(path, { cookie: second })).body;
    check((await shot("/")).includes("/notes") && (await shot("/hello")).includes("/_terminal"), "a session starts with what the server gives");
    check((await order(`/allow/${other2}/apps/off`)).body.sessions[1].allow.apps === false && await until(() => cut && existsSync(join(work, "left"))), "without apps, the open ones are closed");
    check(!(await shot("/")).includes("/notes") && await status("/notes", { cookie: second }) === 404 && await status("/_icon/notes", { cookie: second }) === 404 && await upgrade({ Origin: ORIGIN, Cookie: second }, "/_screen/notes") === 403, "and it cannot open more");
    await order(`/allow/${other2}/terminal/off`);
    check(await upgrade({ Origin: ORIGIN, Cookie: second }) === 403 && !(await shot("/hello")).includes("/_terminal") && await upgrade({ Origin: ORIGIN, Cookie: cookie }) === 101, "nor a terminal; the other session can");
    check((await order(`/allow/${other2}/daemon/on`)).status === 409 && (await order(`/allow/${other2}/toString/on`)).status === 409 && (await order("/allow/abc/apps/on")).status === 409, "no more than the server gives");
    await order(`/allow/${other2}/apps/on`);
    await order("/allow/new/terminal/off");
    const third = await login(key), now3 = (await order("", "GET")).body;
    check(now3.sessions[2].allow.terminal === false && now3.sessions[0].allow.terminal && await upgrade({ Origin: ORIGIN, Cookie: third }) === 403, "what new sessions can do");
    await order(`/close/${now3.sessions[2].id}`);
    rmSync(join(work, "left"), { force: true });
    cut = begun = false;
    const again = new WebSocket(`ws://127.0.0.1:${port}/_screen/notes`, { headers: { origin: ORIGIN, cookie: second } });
    again.onmessage = () => { begun = true; };
    again.onclose = () => { cut = true; };
    await until(() => begun);
    check((await order(`/close/${listed.sessions[1].id}`)).status === 200 && await until(() => cut && existsSync(join(work, "left"))), "closing it closes its apps");
    check(await status("/", { cookie: second }) === 403 && await status("/") === 200, "and only that one");
    check((await order(`/close/${listed.sessions[1].id}`)).status === 404, "closed twice");
    const fresh = (await order("/link")).body.link;
    check(await login(key) === null && await login(new URL(fresh).searchParams.get("key")) !== null && await status("/") === 200, "a new link: the old one stops, the sessions stay");
    for (const path of ["/", "/hello", "/hello/data.txt", "/hello?key=wrong", "/_web/vm/src/vm.js"]) check(await status(path, {}) === 403, `${path} needs the session`);
    check(await status("/", { cookie, host: "evil.example" }) === 403, "pages: another Host is refused");
    check((await get(`//evil.example/?key=${new URL(fresh).searchParams.get("key")}`, {})).to?.startsWith("//") !== true, "the key does not lead to another site");
    const last = (await order("/close-all")).body;
    check(last.sessions.length === 0 && await status("/") === 403 && await login(new URL(fresh).searchParams.get("key")) === null, "close all: no session and no old link");
    check((await order("/stop")).body.stopping && await until(() => server.exitCode === 0 && !existsSync(record)), "stop: it ends and leaves nothing");
} catch (e) {
    check(false, e.stack);
}
finish();
