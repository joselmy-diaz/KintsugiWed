#!/usr/bin/env node
// Un programa con un módulo: el servidor de verdad (host/) y la VM web, que lo llama. El
// ejemplo entero (subir un archivo incluido), el permiso y lo que se rechaza. Que el
// módulo no salga de sus carpetas lo prueba Kintsugi (tests/modules).
//
// uso: node run_modules.js [kintsugictl] [kintsugi-web]   (con el plugin trama)

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../vm/src/index.js";
import { kintsugictl } from "../../vm/tests/paths.js";
import trama from "../../trama/src/index.js";

const cli = kintsugictl(process.argv[2]), web = process.argv[3] || "kintsugi-web", path = (p) => fileURLToPath(new URL(p, import.meta.url));
const work = mkdtempSync(join(tmpdir(), "kintsugi-modules-")), home = join(work, "home"), dir = join(work, "app");
cpSync(path("../example"), dir, { recursive: true });
mkdirSync(join(work, "run"), { mode: 0o700 });
mkdirSync(join(home, "KintsugiFiles"), { recursive: true });
writeFileSync(join(home, "KintsugiFiles/note.txt"), "hello from the server");
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_RUNTIME_DIR: join(work, "run") };
let passed = 0, failed = 0, server = null;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 500; i++) { if (await f()) return true; await sleep(20); } return false; };
const finish = () => { server?.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 80000);

try {
    let out = "";
    server = spawn(web, [join(dir, "files.pz"), "--port", "0", "--kintsugictl", cli], { env });
    for (const o of [server.stdout, server.stderr]) o.on("data", (d) => { out += d; });
    await until(() => out.includes("Ctrl+C") || server.exitCode !== null);
    const link = /Open: (\S+)/.exec(out)?.[1], at = new URL(link).origin;
    const enter = await fetch(link, { redirect: "manual" }), cookie = enter.headers.get("set-cookie").split(";")[0];
    const get = (to) => fetch(at + to, { headers: { cookie } });
    const post = (to, body, headers = {}) => fetch(at + to, { method: "POST", headers: { cookie, origin: at, "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

    let page = await get("/files"), text = await page.text();
    check(page.status === 403 && text.includes("needs your permission") && text.includes("KintsugiFiles") && text.includes("kintsugictl module allow"), `without permission it says how to give it: ${text.slice(-600)}`);
    check((await (await post("/files/_module/folder", { name: "list", args: [] })).json()).error?.includes("not allowed yet"), "and the module does not run");
    execFileSync(cli, ["module", "allow", join(dir, "folder.pz"), "--yes"], { env, stdio: "pipe" });
    page = await get("/files"); text = await page.text();
    check(page.status === 200 && text.includes('"/files/_module/folder"'), `allowed, it opens: ${text.slice(-400)}`);

    // Lo que se rechaza.
    const list = { name: "list", args: [] };
    // Un JSON roto por dentro da un error, y el módulo sigue sirviendo; dos llamadas a la vez también.
    const broken = await post("/files/_module/folder", '{"name":"list","args":[}');
    check(typeof (await broken.json()).error === "string", "broken arguments");
    const both = await Promise.all([1, 2, 3, 4].map(async () => (await post("/files/_module/folder", list)).json()));
    check(both.every((x) => Array.isArray(x.value)), `at the same time: ${JSON.stringify(both).slice(0, 300)}`);
    check((await post("/files/_module/folder", list, { cookie: "" })).status === 403, "without a session");
    check((await post("/files/_module/folder", list, { origin: "http://evil.example" })).status === 403, "from another page");
    check((await post("/files/_module/folder", list, { "content-type": "text/plain" })).status === 403, "from a form");
    // Otro programa de la misma dirección: el navegador pondría su cookie y su Origin buenos, pero
    // el plugin http marca lo que pide, y un programa no puede quitar la marca.
    writeFileSync(join(work, "nosy.pz"), `!# import "http"
var call = '{"name":"list","args":[]}';
for (more in [{}, {"X-Kintsugi-Http": ""}, {"x-kintsugi-http": "0"}]) {
    var r = await http.post("/files/_module/folder", call, {headers: {"Content-Type": "application/json", ...more}});
    console.log("status", r.status, r.body.includes("value"));
}
`);
    execFileSync(cli, ["-i", join(work, "nosy.pz")], { env, stdio: "pipe" });
    let nosy = "";
    const other = new VM({ write: (t) => { nosy += t; }, log: (l, t) => { nosy += t; }, host: { location: new URL(`${at}/nosy`),
        fetch: (to, o) => { const headers = new Headers(o.headers); headers.set("cookie", cookie); headers.set("origin", at); return fetch(to, { ...o, headers }); } } });
    other.load(readFileSync(join(work, "nosy.pz.kbc")));
    await other.run();
    check(nosy === "status 403 false\n".repeat(3), `another program with http.post: ${nosy}`);
    check((await post("/files/_module/other", list)).status === 404 && (await post("/nothing/_module/folder", list)).status === 404, "a module that it does not connect");
    check((await post("/files/_module/folder", "{")).status === 400 && (await post("/files/_module/folder", { name: 1 })).status === 400, "bad calls");
    check((await post("/files/_module/folder", { name: "list", args: ["x".repeat(33 << 20)] })).status === 413, "too long");
    check((await get("/files/_module/folder")).status === 404, "only POST");
    check((await (await post("/files/_module/folder", { name: "valid", args: ["a"] })).json()).thrown.includes("does not export"), "what it does not export");

    // El programa, en la VM web, con un archivo «elegido» de 700 kB: tres trozos.
    const big = new Uint8Array(700000).map((_, i) => i * 7), file = new File([big], "photo.png");
    const document = { createElement: () => { const on = {}; const e = { addEventListener: (n, f) => { on[n] = f; }, click: () => { e.files = [file]; setTimeout(() => on.change()); } }; return e; } };
    let view = null, errors = "";
    const vm = new VM({ plugins: { trama }, write: (t) => { errors += t; }, log: (l, t) => { errors += `${t}\n`; }, host: {
        document, onView: (v) => { view = v; }, location: new URL(`${at}/files`), daemon: { modules: { folder: "/files/_module/folder" } },
        fetch: (to, o) => fetch(to, { ...o, headers: { ...o.headers, cookie, origin: at } }) } });
    vm.load(Buffer.from(await (await get("/files/_app.kbc")).arrayBuffer()));
    const running = vm.run();
    await until(() => view);
    check(JSON.stringify(vm.globalGet("files")?.map((f) => [f.get("name"), f.get("size")])) === '[["note.txt",21]]', `the list of the folder: ${errors}`);
    const click = (id) => view.dispatch("onClick", [view.nodes.findIndex((n) => n.attrs.some((a) => a.name === "id" && a.value === id))]);
    click("open-note.txt");
    check(await until(() => vm.globalGet("shown") === "hello from the server"), `a file of the server: ${errors}`);
    click("upload");
    const saved = join(home, "KintsugiFiles/photo.png");
    check(await until(() => vm.globalGet("state") === "photo.png uploaded"), `uploading: ${vm.globalGet("state")} ${errors}`);
    check(existsSync(saved) && Buffer.compare(readFileSync(saved), Buffer.from(big)) === 0, "the file arrived as it was");
    check(await until(() => vm.globalGet("files")?.length === 2), "and it is in the list");

    // Al cambiar el módulo se usa el nuevo, sin reiniciar el servidor.
    const module = join(dir, "folder.pz");
    await sleep(20);
    writeFileSync(module, readFileSync(module, "utf8").replace("export list", "export extra, list") + 'function extra() { console.log("a message"); return "new"; }\n');
    await get("/files");
    check((await (await post("/files/_module/folder", { name: "extra", args: [] })).json()).value === "new", "a change in the module");
    check(out.includes("a message"), "what it prints goes to the terminal of the server");
    view.close();
    await running;
    check(!errors, `without errors: ${errors}`);

    // Un módulo con el equipo entero: aceptarlo no basta, hay que arrancar con --computer.
    // La página lo llama en cada fotograma (onframe), sin solapar las llamadas.
    writeFileSync(join(dir, "computer.pz"), `!# module\n!# export next\n!# permission computer\n!# import "vm"\nvar n = 0;\nfunction next() { n += 1; return n; }\n`);
    writeFileSync(join(dir, "panel.pz"), `!# import "trama"\n!# connect "./computer.pz" in computer\nvar seen = [];\nvar busy = 0;\nvar most = 0;\nfunction tick() { busy += 1; most = math.max(most, busy); var n = computer.next(); busy -= 1; if (seen.length < 5) { seen = [...seen, n]; } }\ntrama.window(() => <text>{seen.length}</text>, {title: "Panel", onframe: tick});\n`);
    execFileSync(cli, ["module", "allow", join(dir, "computer.pz"), "--yes"], { env, stdio: "pipe" });
    for (const whole of [false, true]) {
        server.kill();
        let said = "";
        server = spawn(web, [join(dir, "panel.pz"), "--port", "0", "--kintsugictl", cli, ...(whole ? ["--computer"] : [])], { env });
        for (const o of [server.stdout, server.stderr]) o.on("data", (d) => { said += d; });
        await until(() => said.includes("Ctrl+C") || server.exitCode !== null);
        const to = /Open: (\S+)/.exec(said)?.[1], base = new URL(to).origin;
        const own = (await fetch(to, { redirect: "manual" })).headers.get("set-cookie").split(";")[0], ask = { cookie: own, origin: base };
        const opened = await fetch(`${base}/panel`, { headers: ask }), html = await opened.text();
        if (!whole) {
            check(opened.status === 403 && html.includes("--computer"), `without --computer it says so: ${html.slice(-300)}`);
            const call = await fetch(`${base}/panel/_module/computer`, { method: "POST", headers: { ...ask, "content-type": "application/json" }, body: '{"name":"next","args":[]}' });
            check((await call.json()).error !== undefined, "and the module does not run");
            continue;
        }
        check(opened.status === 200, `with --computer it opens: ${html.slice(-300)}`);
        let shown = null, wrong = "";
        const panel = new VM({ plugins: { trama }, write: (t) => { wrong += t; }, log: (l, t) => { wrong += `${t}\n`; }, host: {
            onView: (v) => { shown = v; }, daemon: { modules: { computer: "/panel/_module/computer" } }, location: new URL(`${base}/panel`),
            fetch: (u, o) => fetch(u, { ...o, headers: { ...o.headers, ...ask } }) } });
        panel.load(Buffer.from(await (await fetch(`${base}/panel/_app.kbc`, { headers: ask })).arrayBuffer()));
        const ends = panel.run();
        check(await until(() => panel.globalGet("seen")?.length === 5), `onframe waits for the module: ${wrong}`);
        check(JSON.stringify(panel.globalGet("seen")) === "[1,2,3,4,5]" && panel.globalGet("most") === 1, `one call after another: ${JSON.stringify(panel.globalGet("seen"))} ${panel.globalGet("most")}`);
        shown.close();
        await ends;
        check(!wrong, `without errors: ${wrong}`);
    }
} catch (e) {
    check(false, e.stack);
}
finish();
