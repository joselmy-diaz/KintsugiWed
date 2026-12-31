#!/usr/bin/env node
// Pruebas de Trama en un navegador de verdad (Chromium o Brave sin ventana):
// lo que solo se ve con un DOM, los campos, la rueda, el teclado, cuándo se
// dibuja y que el DOM parcheado sea igual al dibujado de cero (dom_cases.js).
//
// uso: node run_dom.js [kintsugictl] [segundos del dibujo al azar] [kintsugi-web]
// Con kintsugi-web prueba también una app exportada (`kintsugictl web --export`).
// El navegador: TRAMA_BROWSER (la orden), o chromium, google-chrome, brave o el
// flatpak com.brave.Browser. Sin ninguno sale con 77 (ctest: prueba saltada).

import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kintsugictl } from "../../vm/tests/paths.js";

const SKIP = 77;
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, "../..");
const cli = kintsugictl(process.argv[2]);
const seconds = Number(process.argv[3]) || 8;
const work = mkdtempSync(join(tmpdir(), "tramadom-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** La orden del navegador: [programa, ...argumentos antes de los suyos]. */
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

const TYPES = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".svg": "image/svg+xml" };

/** Sirve KintsugiWed en / y los programas compilados en /work/. */
function serve() {
    const server = createServer((req, res) => {
        const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
        const file = path.startsWith("/work/") ? join(work, path.slice(6)) : join(web, path);
        if (!file.startsWith(work) && !file.startsWith(web)) { res.statusCode = 403; res.end(); return; }
        try {
            const data = readFileSync(file);
            res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
            res.end(data);
        } catch { res.statusCode = 404; res.end(); }
    });
    return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

/** Una conexión de DevTools: send(método, parámetros). */
async function devtools(url) {
    const ws = new WebSocket(url);
    await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
    let n = 0;
    const waiting = new Map(), log = [];
    // La página pide ratón y teclado de verdad: devtools({n, method, params}) (dom_cases.js).
    const ask = async ({ n: asked, method, params }) => {
        await send(method, params);
        await send("Runtime.evaluate", { expression: `devtoolsDone(${Number(asked)})` });
    };
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.id) waiting.get(d.id)?.(d);
        else if (d.method === "Runtime.bindingCalled") ask(JSON.parse(d.params.payload));
        else if (d.method === "Runtime.consoleAPICalled") log.push(d.params.args.map((a) => a.value ?? a.description).join(" "));
        else if (d.method === "Runtime.exceptionThrown") log.push(`exception: ${d.params.exceptionDetails.exception?.description}`);
    };
    const send = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })); });
    return { send, log, close: () => ws.close() };
}

const browser = findBrowser();
if (!browser) {
    console.log("skipped: no browser (set TRAMA_BROWSER)");
    process.exit(SKIP);
}

let child = null, server = null, failed = true;
const timer = setTimeout(() => { console.log("FAIL: timeout"); finish(1); }, 55000);
async function finish(code) {
    clearTimeout(timer);
    if (child) {
        try { process.kill(-child.pid, "SIGTERM"); } catch { /* ya no está */ }
        await sleep(300);
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* ya no está */ }
    }
    server?.close();
    rmSync(work, { recursive: true, force: true });
    process.exit(code);
}

try {
    // Los programas de las pruebas, compilados.
    cpSync(join(here, "dom"), work, { recursive: true });
    for (const name of ["fields", "clicks", "wheel", "mouse", "keys", "frames", "rows", "layout", "scrolls", "wrap", "lazy"]) execFileSync(cli, ["-i", `${name}.pz`], { cwd: work, stdio: "pipe" });
    // Una app exportada (kintsugictl web --export), en una subcarpeta y con un archivo suyo.
    const host = process.argv[4];
    if (host) {
        mkdirSync(join(work, "exported"));
        mkdirSync(join(work, "site"));
        writeFileSync(join(work, "exported/dot.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
        writeFileSync(join(work, "exported/app.pz"), readFileSync(join(work, "clicks.pz"), "utf8").replace("<button", '<image src="dot.svg"/>\n            <button'));
        execFileSync(host, [join(work, "exported/app.pz"), "--export", join(work, "site/app")], { stdio: "pipe", env: { ...process.env, KINTSUGI_CLI: cli } });
    }
    server = await serve();
    const page = `http://127.0.0.1:${server.address().port}/trama/tests/dom/page.html`;
    const profile = join(work, "profile");
    child = spawn(browser[0], [...browser.slice(1), "--headless=new", "--no-first-run", "--no-default-browser-check",
        "--use-angle=swiftshader", "--enable-unsafe-swiftshader", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"],
    { stdio: "ignore", detached: true });
    let port = null;
    for (let i = 0; i < 150 && !port; i++) {
        await sleep(100);
        try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { /* aún no */ }
    }
    if (!port) { console.log("skipped: the browser did not start"); await finish(SKIP); }
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const tab = await devtools(target.webSocketDebuggerUrl);
    await tab.send("Runtime.enable");
    await tab.send("Runtime.addBinding", { name: "devtools" });
    await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
    await tab.send("Page.enable");
    await tab.send("Page.navigate", { url: page });
    await sleep(500);
    const run = await tab.send("Runtime.evaluate", {
        expression: `import("/trama/tests/dom/dom_cases.js").then((m) => m.run(${seconds}))`, awaitPromise: true, returnByValue: true,
    });
    const results = run.result?.result?.value;
    if (!Array.isArray(results)) {
        console.log("FAIL: the page did not answer", JSON.stringify(run.result ?? run).slice(0, 600));
        if (tab.log.length) console.log(tab.log.slice(0, 10).join("\n"));
    } else {
        let bad = 0;
        for (const [name, problems] of results) {
            if (problems.length) { bad++; console.log(`FAIL: ${name}\n${problems.map((p) => `  ${p}`).join("\n")}`); } else console.log(`ok: ${name}`);
        }
        if (host) {
            const from = tab.log.length;
            await tab.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/work/site/app/index.html` });
            const click = `(async () => {
                const wait = async (good) => { for (let i = 0; i < 100 && !good(); i++) await new Promise((r) => setTimeout(r, 50)); };
                const count = () => [...document.querySelectorAll("*")].some((e) => !e.children.length && e.textContent.trim() === "1");
                await wait(() => document.querySelector("img")?.naturalWidth > 0 && document.querySelector("[role=button],button"));
                const drawn = document.querySelector("img")?.naturalWidth > 0;
                document.querySelector("[role=button],button")?.click();
                await wait(count);
                return JSON.stringify([drawn, count(), document.getElementById("kintsugi-output")?.textContent ?? ""]);
            })()`;
            await sleep(500);
            const got = (await tab.send("Runtime.evaluate", { expression: click, awaitPromise: true, returnByValue: true })).result?.result?.value;
            const good = got === '[true,true,""]' && tab.log.length === from;
            console.log(`${good ? "ok" : "FAIL"}: an exported app, its image and a click${good ? "" : ` ${got} ${tab.log.slice(from).join(" ")}`}`);
            results.push(["exported", []]);
            bad += !good;
        }
        console.log(`\n${results.length - bad} passed, ${bad} failed`);
        failed = bad > 0;
    }
    tab.close();
} catch (e) {
    console.log(`FAIL: ${e.stack || e}`);
}
await finish(failed ? 1 : 0);
