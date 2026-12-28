#!/usr/bin/env node
// La página que se carga sola al guardar un .pz: quién puede esperar el cambio, que nadie
// se quede esperando de más y, en un navegador de verdad, qué se ve al guardar.
//
// uso: node reload.js [kintsugictl] [kintsugi-web]
// El navegador, como en trama/tests/run_dom.js; sin ninguno sale con 77 si lo demás va bien.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-reload-"));
const put = (path, text) => { mkdirSync(join(work, path, ".."), { recursive: true }); writeFileSync(join(work, path), text); };
const env = { ...process.env, XDG_RUNTIME_DIR: join(work, "run"), XDG_CONFIG_HOME: join(work, "config"), XDG_DATA_HOME: join(work, "share"), NO_COLOR: "1" };
mkdirSync(join(work, "run"), { mode: 0o700 });
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await f()) return true; return false; };

const servers = [], said = [];
async function serve(...args) {
    const child = spawn(web, [...args, "--port", "0", "--kintsugictl", cli], { env });
    const s = { out: "", child };
    servers.push(child);
    said.push(s);
    for (const o of [child.stdout, child.stderr]) o.on("data", (d) => { s.out += d; });
    if (!await until(() => s.out.includes("Ctrl+C") || child.exitCode !== null) || child.exitCode !== null) throw new Error(`the server did not start: ${s.out}`);
    s.link = /http:\S+/.exec(s.out)[0];
    s.origin = new URL(s.link).origin;
    s.threads = () => readdirSync(`/proc/${child.pid}/task`).length;
    s.cookie = s.link.includes("key=") ? (await fetch(s.link, { redirect: "manual" })).headers.get("set-cookie").split(";")[0] : "";
    /** {status, type, text (lo que va llegando), leave}: sin esperar a que acabe. */
    s.open = (path, headers = {}) => new Promise((resolve, reject) => {
        const r = request(s.origin + path, { headers: { cookie: s.cookie, ...headers } }, (res) => {
            const a = { status: res.statusCode, type: res.headers["content-type"], text: "", ended: false, leave: () => r.destroy() };
            res.on("data", (d) => { a.text += d; }).on("end", () => { a.ended = true; }).on("error", () => {});
            resolve(a);
        });
        r.on("error", reject);
        r.end();
    });
    s.page = async (path) => { const a = await s.open(path); await until(() => a.ended); return a; };
    return s;
}
/** Dónde espera esa página, con su hora. */
const waits = (page) => { const m = /reload\("([^"]+)", "(\d+)"\)/.exec(page.text); return m && `${m[1]}?since=${m[2]}`; };

const app = (text, more = "") => `!# import "trama"\n${more}function App() { return <ui><text>${text}</text></ui>; }\nawait trama.window(App);\n`;
const lib = (text) => `function word() { return "${text}"; }\n`;
const module = (text) => `!# module\n!# export said for everyone\nfunction said() { return "${text}"; }\n`;
const main = (text) => app(`${text} {word()} {p.word()} {told}`, '!# include "../shared/one.pz"\n!# import "./parts/two.pz" in p\n!# connect "./mod.pz" in m\nvar told = m.said();\n');
put("shared/one.pz", lib("one"));
put("apps/parts/two.pz", lib("two"));
put("apps/mod.pz", module("mod"));
put("apps/main.pz", main("main"));
put("apps/other.pz", app("other"));
const site = (more) => `!# import "./words.pz" in w\n!# export site\nvar site = {title: w.word(), port: 0, pages: {"/": "home.pz", "/notes/:id": "note.pz"}, theme: "theme.conf"${more}};\n`;
for (const at of ["site", "open"]) {
    put(`${at}/site.pz`, site(at === "open" ? ", public: true" : ""));
    put(`${at}/words.pz`, lib("Title"));
    put(`${at}/home.pz`, app("home"));
    put(`${at}/note.pz`, app("note {word()}", '!# include "../shared/one.pz"\n'));
    put(`${at}/theme.conf`, "canvas=#102030\n");
}

function findBrowser() {
    if (process.env.TRAMA_BROWSER) return process.env.TRAMA_BROWSER.split(" ").filter(Boolean);
    for (const name of ["chromium", "chromium-browser", "google-chrome", "brave", "brave-browser"]) {
        try { return [execFileSync("which", [name], { stdio: "pipe" }).toString().trim()]; } catch { /* el siguiente */ }
    }
    try {
        execFileSync("flatpak", ["info", "com.brave.Browser"], { stdio: "pipe" });
        return ["flatpak", "run", `--filesystem=${work}`, "com.brave.Browser"];
    } catch { return null; }
}
const found = findBrowser();
let browser = null;

async function openBrowser() {
    const profile = join(work, "profile");
    browser = spawn(found[0], [...found.slice(1), "--headless=new", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore", detached: true });
    let port;
    if (!await until(() => { try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* aún no */ } return port; }, 30000)) throw new Error("the browser did not open");
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok) => { ws.onopen = ok; });
    let n = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result ?? {}); };
    const send = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
    const js = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.value;
    return {
        js, go: (url) => send("Page.navigate", { url }), close: () => send("Page.close"),
        sees: (text) => until(async () => (await js("document.body?.innerText ?? ''"))?.replace(/\s+/g, "").includes(text.replace(/\s+/g, ""))),
    };
}

try {
    const s = await serve(join(work, "apps/main.pz"), join(work, "apps/other.pz"));
    const idle = s.threads(), at = waits(await s.page("/main"));
    check(at, "the page knows where to wait");
    if (at) {
        // Quién puede.
        check((await s.open(at, { cookie: "" })).type !== "text/event-stream", "not without a session");
        for (const [name, headers] of Object.entries({ Host: { host: "evil.example" }, Origin: { origin: "http://evil.example" }, "Sec-Fetch-Site": { "sec-fetch-site": "cross-site" } })) {
            check((await s.open(at, headers)).status === 403, `not with another ${name}`);
        }
        check((await s.open(at.split("?")[0])).status === 400, "without its time, no");
        // Espera sin decir nada, y acaba al cambiar un archivo.
        const one = await s.open(at, { origin: s.origin, "sec-fetch-site": "same-origin" });
        check(one.status === 200 && one.type === "text/event-stream", `it waits: ${one.status}`);
        await sleep(1500);
        check(!one.ended && !one.text.includes("reload"), "nothing changed: it says nothing");
        put("apps/other.pz", app("other 2"));
        await sleep(700);
        check(!one.ended, "nor when the file of another program changes");
        put("shared/one.pz", lib("uno"));
        check(await until(() => one.ended && one.text.includes("event: reload")), "a file that it includes, from another folder");
        const late = await s.open(at);
        check(await until(() => late.ended && late.text.includes("event: reload")), "a page of before finds out when it comes back");
        // Las que se van.
        const next = waits(await s.page("/main")), many = [];
        for (let i = 0; i < 60; i++) many.push(await s.open(next));
        check(many.filter((a) => a.status === 200).length === 48 && many.filter((a) => a.status === 503).length === 12, "a limit of pages waiting");
        check(s.threads() >= idle + 40, "each one has its thread");
        for (const a of many) a.leave();
        check(await until(() => s.threads() <= idle, 10000), `closed pages leave no threads: ${s.threads()} and there were ${idle}`);
    }

    // Un sitio público, solo si se pide.
    const quiet = await serve("--site", join(work, "open/site.pz"));
    check(!(await quiet.page("/")).text.includes("reload") && (await quiet.page("/_reload?since=1")).status === 404 && (await quiet.page("/_page/0/_reload?since=1")).status === 404, "a public site does not do it");
    put("open/home.pz", "var = 1;\n");
    check(!(await quiet.page("/")).text.includes("Syntax error"), "nor shows its errors");
    const loud = await serve("--site", join(work, "open/site.pz"), "--reload");
    const wrong = await loud.page("/");
    check(wrong.status === 500 && wrong.text.includes("Syntax error") && waits(wrong) && loud.out.includes("not for publishing"), "with --reload it does, and shows them");
    put("open/home.pz", app("home"));

    if (found) {
        const b = await openBrowser();
        await b.go(s.link);
        await sleep(300);
        await b.go(`${s.origin}/main?arg=1#/two/3`);
        check(await b.sees("main uno two mod"), `the program: ${await b.js("document.body.innerText")}`);
        const same = async (what) => check((await b.js("location.href")) === `${s.origin}/main?arg=1#/two/3`, `${what}: the same address`);
        await b.js("window.old = true");
        put("apps/main.pz", main("MAIN"));
        check(await b.sees("MAIN uno two mod") && !(await b.js("window.old")), "its file"); await same("its file");
        put("apps/parts/two.pz", lib("dos"));
        check(await b.sees("MAIN uno dos mod"), "what it imports");
        put("shared/one.pz", lib("1"));
        check(await b.sees("MAIN 1 dos mod"), "what it includes");
        put("apps/mod.pz", module("MOD"));
        check(await b.sees("MAIN 1 dos MOD"), "a module of it");
        // Como guardan muchos editores: otro archivo que toma su nombre.
        put("apps/main.pz~", main("Moved"));
        renameSync(join(work, "apps/main.pz~"), join(work, "apps/main.pz"));
        check(await b.sees("Moved 1 dos MOD"), "a file put on top of it");
        // Con un error, y otra vez bien.
        put("apps/parts/two.pz", "function word() { return 2 +; }\n");
        check(await b.sees("two.pz:1: Syntax error"), "an error is shown"); await same("with an error");
        put("apps/parts/two.pz", "function word() { return (; }\n// x\n");
        await sleep(800);
        put("apps/parts/two.pz", lib("three"));
        check(await b.sees("Moved 1 three MOD"), "and it comes back when it is right"); await same("after an error");
        rmSync(join(work, "apps/main.pz"));
        check(await b.sees("main.pz"), "without its file it says so");
        await b.js("window.old = true");
        await sleep(2500);
        check(await b.js("window.old"), "once, not again and again");
        put("apps/main.pz", main("Back"));
        check(await b.sees("Back 1 three MOD"), "and it comes back with it");
        // Una pestaña que no se ve no espera; al volver, se pone al día.
        await until(() => s.threads() > idle);
        await b.js("Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); window.old = true;");
        check(await until(() => s.threads() <= idle, 10000), "a hidden tab does not wait");
        put("apps/main.pz", main("Shown"));
        await sleep(1200);
        check(await b.js("window.old"), "nor loads again while it is hidden");
        await b.js("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'));");
        check(await b.sees("Shown 1 three MOD"), "it does when it is seen again");

        // Los sitios: con clave, y uno público con --reload.
        const closed = await serve("--site", join(work, "site/site.pz"));
        for (const [name, x] of [["site", closed], ["open", loud]]) {
            await b.go(x.link);   // la primera vez propone hacer una cuenta
            await sleep(300);
            await b.go(x.origin);
            check(await b.sees("home"), `${name}: its page: ${await b.js("document.body.innerText")}`);
            await b.go(`${x.origin}/notes/7`);
            check(await b.sees("note 1"), `${name}: a page with its include`);
            put("shared/one.pz", lib(`far ${name}`));
            check(await b.sees(`note far ${name}`), `${name}: a file out of its folder`);
            put(`${name}/words.pz`, lib("Changed"));
            check(await until(async () => (await b.js("document.title")) === "Changed"), `${name}: what site.pz imports`);
            await b.sees("note");
            const color = () => b.js("[...document.querySelectorAll('body, body *')].map((e) => getComputedStyle(e).backgroundColor).join()");
            put(`${name}/theme.conf`, "canvas=#405060\n");
            check(await until(async () => (await color())?.includes("rgb(64, 80, 96)")), `${name}: its theme: ${await color()}`);
            put(`${name}/site.pz`, "!# export site\nvar site = {pages: 5};\n");
            check(await b.sees("pages must be an object"), `${name}: an error of site.pz`);
            put(`${name}/site.pz`, site(name === "open" ? ", public: true" : ""));
            check(await b.sees(`note far ${name}`) && (await b.js("location.pathname")) === "/notes/7", `${name}: and back, in the same page`);
            put("shared/one.pz", lib("1"));
        }
        await b.close();
        for (const x of [s, closed, loud]) check(await until(() => x.threads() <= idle, 10000), `a closed tab leaves no threads: ${x.threads()}`);
    }
} catch (e) { check(false, e.stack); }

if (browser) {
    try { process.kill(-browser.pid, "SIGTERM"); } catch { /* ya no está */ }
    await sleep(1500);
    try { process.kill(-browser.pid, "SIGKILL"); } catch { /* ya no está */ }
}
for (const x of said) check(!/(Address|Thread|Leak)Sanitizer: |runtime error:/.test(x.out), x.out.slice(-3000));
for (const c of servers) c.kill();
await sleep(500);
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (!found) console.log("no browser: only the server was tested");
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : found ? 0 : 77);
