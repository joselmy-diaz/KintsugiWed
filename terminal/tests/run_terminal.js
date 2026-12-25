#!/usr/bin/env node
// El servidor de verdad con el plugin de la VM web: abrir, escribir, teclas,
// tamaño, historial y fin; las páginas, y lo que se rechaza (clave, origen, Host).
//
// uso: node run_terminal.js [kintsugictl] [kintsugi-web]   (con el plugin terminal instalado)

import { spawn } from "node:child_process";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { RemoteView } from "../../screen/src/html.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toPlain, toValue } from "../../vm/src/values.js";
import plugin from "../src/index.js";
import { chunks, message } from "../../screen/src/page.js";

const cli = process.argv[2] || "kintsugictl";
// El servidor que se prueba: el de Node o, si se da, el nativo (host/).
const web = process.argv[3] || process.execPath, webArgs = process.argv[3] ? [] : [fileURLToPath(new URL("../../bin/kintsugi-web.js", import.meta.url))];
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
const server = spawn(web, [...webArgs, join(work, "apps"), "--port", "0", "--terminal", "--apps", "--kintsugictl", cli],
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
    // U+2028 dentro de una respuesta, y el token del demonio, que no es para la terminal.
    const strange = p.call("open", { command: "printf 'a\\342\\200\\250b\\342\\200\\251c\\n'; echo \"tok[$KINTSUGI_REMOTE_TOKEN$KINTSUGI_REMOTE]\"; sleep 60" });
    check(await until(() => p.screen(strange).includes("tok[]")) && server.exitCode === null, "odd line breaks do not stop the server, and the daemon token is not in the shell");
    p.call("close", strange);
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

        // Cada menú, a quien lo pidió, aunque uno venga vacío.
        view.receive({ rev: 3, seen: 0, menu: true, values: { name: "ZOE", age: "30" } });
        const one = view.openMenu(null), firstSeq = last().seq, two = view.openMenu(null);
        view.showMenu({ seq: last().seq, items: [{ label: "two" }] });
        view.showMenu({ seq: firstSeq, items: [] });
        check((await one).length === 0 && (await two)[0].label === "two", "each menu goes to who asked for it");
        const three = view.openMenu(null);
        view.dispatch("input", [index(3)], "typed");
        view.another();
        check((await three).length === 0 && view.bindValue("name") === "ZOE", "another window: what was pending is dropped");

        // Una imagen que no llegó se vuelve a pedir con otro documento, no antes.
        const asked = () => sent.filter(([type, src]) => type === "I" && src === "a.png").length, before = asked();
        view.image("a.png", new Uint8Array());
        view.paint();
        check(asked() === before, "an image that did not come is not asked again and again");
        view.receive({ rev: 4, seen: 0, values: { name: "", age: "" }, doc, points: {}, files: { "a.png": "1" } });
        check(asked() === before + 1, "but it is with the next document");

        // Lo que no cabe en un mensaje no se manda ni se da por guardado.
        const full = new RemoteView((type) => type !== "E", () => {});
        full.receive({ rev: 1, seen: 0, values: { name: "", age: "" }, doc, points: {}, files: {}, theme: { colors: {}, sizes: {} } });
        let refused = "";
        try { full.dispatch("input", [full.nodes.findIndex((x) => x?.index === 3)], "long"); } catch (e) { refused = e.message; }
        check(refused.includes("4 MB") && full.bindValue("name") === "", "a text too long is told");
        view.close();
    }

    // Trama de verdad al otro lado, con el código de la página (si está su plugin).
    {
        writeFileSync(join(work, "real.pz"), `!# import "trama"
let n = 0;
let name = "";
function add() { n = n + 1; }
function menu(e) { return [{label: "Reset", onselect: () => { n = 0; }}]; }
function App() { return <ui><column><button onClick={add}>Add</button><text>count {n} {name}</text><input bind={name}/></column></ui>; }
trama.window(App, {title: "Real", menu: menu});
console.log("closed", n, name);
`);
        const child = spawn(cli, [join(work, "real.pz")], { env: { ...process.env, TRAMA_REMOTE_FD: "3", TRAMA_REMOTE_HTML: "1" }, stdio: ["ignore", "pipe", "pipe", "pipe"] });
        let said = "", ended = false, all = Buffer.alloc(0);
        for (const o of [child.stdout, child.stderr]) o.on("data", (d) => { said += d; });
        child.on("close", () => { ended = true; });
        const put = (...m) => { const body = Buffer.from(message(...m)), head = Buffer.alloc(4); head.writeUInt32LE(body.length); child.stdio[3].write(Buffer.concat([head, body])); };
        const view = new RemoteView((...m) => { put(...m); return true; }, () => {});
        child.stdio[3].on("error", () => {}).on("data", (d) => {
            all = Buffer.concat([all, d]);
            for (let n; all.length >= 4 && all.length >= 4 + (n = all.readUInt32LE()); all = all.subarray(4 + n)) {
                const type = String.fromCharCode(all[4]), body = all.subarray(5, 4 + n).toString();
                if (type === "J") { view.receive(JSON.parse(body)); put("A"); } else if (type === "O") view.showMenu(JSON.parse(body));
            }
        });
        const opened = await until(() => view.root || ended);
        if (ended && /trama/.test(said) && !view.root) console.log("skip: no trama plugin (KINTSUGI_PLUGIN_PATH)");
        else {
            const at = (tag) => view.nodes.findIndex((n) => n.name === tag);
            check(opened && view.html.includes("count 0"), `a real app opens: ${said}`);
            view.dispatch("onClick", [at("button")]);
            view.dispatch("input", [at("input")], "Zoe \u2028ñ");
            check(await until(() => view.html.includes("count 1Zoe \u2028ñ") || view.html.includes("count 1 Zoe \u2028ñ")), "a click and a text reach it: " + view.html.slice(-300));
            const long = "x".repeat(2 << 20);
            view.dispatch("input", [at("input")], long);
            check(await until(() => view.values.name === long), "a text of 2 MB too");
            const items = await view.openMenu(null);
            check(items[0]?.label === "Reset", "its menu");
            view.chooseMenu(0);
            check(await until(() => view.html.includes("count 0")), "and what is chosen in it");
            put("Q");
            check(await until(() => ended) && said.includes("closed 0"), "it closes well");
        }
        child.kill();
    }

    // --server: un programa que corre en este equipo.
    {
        writeFileSync(join(work, "here.pz"), 'console.error("no window");\nexit(1);\n');
        const other = spawn(web, [...webArgs, join(work, "apps"), "--server", join(work, "here.pz"), "--port", "0", "--kintsugictl", program],
            { env: { ...process.env, XDG_RUNTIME_DIR: join(work, "run"), KINTSUGI_REMOTE: "ws://x/" }, stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        other.stdout.on("data", (d) => { out += d; });
        await until(() => /key=[\w-]+\n/.test(out));
        const [, at, own] = /(http:\/\/[\d.:]+)\/\?key=([\w-]+)/.exec(out);
        const inside = { cookie: (await fetch(`${at}/?key=${own}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0] };
        const get = async (path, headers = inside) => { const r = await fetch(at + path, { headers }); return [r.status, await r.text()]; };
        const home = await get("/"), shown = await get("/here");
        check(home[1].includes("runs on this computer") && home[1].includes('href="/hello"') && !home[1].includes("Installed apps"), "--server: in the list, without the installed apps");
        check(shown[0] === 200 && shown[1].includes("/_screen/_run/here") && !shown[1].includes("_app.kbc"), "its page shows what runs here");
        check((await get("/here/here.pz"))[0] === 404 && (await get("/here/_app.kbc"))[0] === 404 && (await get("/here", {}))[0] === 403, "its files are not given, and without a session nothing is");
        const dial = (headers, path = "/_screen/_run/here") => new Promise((r) => { const s = new WebSocket(at.replace("http", "ws") + path, { headers }); s.onopen = () => { s.close(); r(true); }; s.onerror = () => r(false); });
        rmSync(join(work, "ran"), { force: true });
        check(!await dial({ origin: at }) && !await dial({ origin: "http://evil.example", ...inside }) && !await dial({ origin: at, ...inside }, "/_screen/_run/hello"), "nor from another page, nor a program that was not given");
        check(!existsSync(join(work, "ran")), "and nothing ran");
        check(await dial({ origin: at, ...inside }) && await until(() => existsSync(join(work, "ran"))), "with the session it runs");
        const [ran, passedOn] = JSON.parse(readFileSync(join(work, "ran"), "utf8"));
        check(ran.length === 1 && ran[0].endsWith("/here.pz") && passedOn === "", `only that program, without the daemon of the pages: ${ran}`);
        rmSync(join(work, "ran"));
        other.kill();
    }

    // --open: la clave no va en los argumentos, que los ve cualquier usuario del equipo.
    {
        mkdirSync(join(work, "bin"));
        writeFileSync(join(work, "bin/xdg-open"), `#!/bin/sh\nprintf '%s ' "$@" > "${work}/opened.tmp"; env | grep -c KINTSUGI_REMOTE >> "${work}/opened.tmp"; mv "${work}/opened.tmp" "${work}/opened"\n`, { mode: 0o755 });
        const other = spawn(web, [...webArgs, join(work, "apps"), "--port", "0", "--open", "--kintsugictl", cli],
            { env: { ...process.env, PATH: `${join(work, "bin")}:${process.env.PATH}`, XDG_RUNTIME_DIR: join(work, "run"), KINTSUGI_REMOTE: "ws://x/", KINTSUGI_REMOTE_TOKEN: "secret-token" }, stdio: ["ignore", "pipe", "inherit"] });
        let out = "";
        other.stdout.on("data", (d) => { out += d; });
        await until(() => existsSync(join(work, "opened")) && /key=/.test(out));
        const [file, remotes] = readFileSync(join(work, "opened"), "utf8").trim().split(" "), link = /Open: (\S+)/.exec(out)[1];
        check(!file.includes("key=") && remotes === "0" && (statSync(file).mode & 0o077) === 0 && readFileSync(file, "utf8").includes(link), `--open gives a private file, not the key: ${file}`);
        other.kill();
        check(await until(() => !existsSync(file)), "and it goes away with the server");
    }

    // Lo que hay junto a un programa no se abre como una página de este servidor.
    writeFileSync(join(work, "apps", "x.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
    writeFileSync(join(work, "apps", "x.html"), "<script>1</script>");
    for (const f of ["x.svg", "x.html"]) {
        const r = await fetch(`${ORIGIN}/hello/${f}`, { headers: { cookie } });
        check(r.status === 200 && /^sandbox; default-src 'none'/.test(r.headers.get("content-security-policy")), `${f} is boxed`);
    }
    const crossed = await fetch(`${ORIGIN}/?key=${key}`, { redirect: "manual", headers: { "sec-fetch-site": "cross-site", cookie } });
    check(crossed.status === 200 && crossed.headers.get("set-cookie") && (await crossed.text()).includes('content="0;url=/"'), "from another page, the key enters without a redirect");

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
