#!/usr/bin/env node
// La portada: es un programa, el código de las páginas se guarda con su marca en la dirección,
// y al abrirla queda compilado lo que enseña.   uso: node home.js
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../../../vm/src/index.js";
import trama from "../../../trama/src/index.js";
import webModule from "../../../site/src/web.js";
import { CLI, NEW, ask, setup, sleep, start, stop } from "./lib.js";

const place = setup(), log = join(place.work, "orders"), tool = join(place.work, "tool"), web = join(place.work, "web");
const real = CLI.includes("/") ? CLI : execFileSync("sh", ["-c", `command -v ${CLI}`]).toString().trim();
writeFileSync(tool, `#!/bin/sh\necho "$1 $2 $4" >> '${log}'\nexec '${real}' "$@"\n`);
chmodSync(tool, 0o755);
writeFileSync(log, "");
// Una copia del código de las páginas, para cambiarla.
const wed = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
for (const part of ["vm", "trama", "terminal", "site", "karakuri"]) { mkdirSync(join(web, part), { recursive: true }); cpSync(join(wed, part, "src"), join(web, part, "src"), { recursive: true }); }
cpSync(join(wed, "site/plugin"), join(web, "site/plugin"), { recursive: true });
place.env.KINTSUGI_WEB_DIR = web;

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); if (!ok) failed++; };
const s = await start(NEW, place, ["--apps", "--kintsugictl", tool]);
try {
    const get = (path, headers) => ask(s, "GET", path, headers), code = (html) => /from "(\/_web\/~[^/]+)\//.exec(html)?.[1];
    const home = (await get("/")).body.toString(), at = code(home);
    check(at && home.includes('"/_home/_app.kbc"'), "the home page runs its program");
    check((await get("/_home/_app.kbc")).body.length > 500 && (await get("/_home/_app.kbc.map")).status === 200, "and gives its code");
    // Ejecutado, con lo que le da la página y buscando.
    const { args } = JSON.parse(/start\((\{.*\})\);<\/script>/.exec(home)[1]), said = [];
    let view = null, went = null;
    const vm = new VM({ plugins: { trama, web: webModule }, write: (t) => said.push(t), log: (level, t) => said.push(t),
        host: { args, location: { href: "http://x/" }, url: (u) => u, leave: (to) => { went = to.pathname; }, onView: (v) => { view = v; v.measure = (t, size) => ({ width: t.length * size * 0.6, height: size * 1.2 }); } } });
    vm.load(new Uint8Array((await get("/_home/_app.kbc")).body));
    vm.run();
    for (let i = 0; i < 100 && !view?.html; i++) await sleep(20);
    const links = () => { view.update(); return [...view.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]); };
    check(said.length === 0 && ["/hello", "/uses", "/a%C3%B1o%20nuevo", "/_app/hello", "/good"].every((h) => links().includes(h)), `it shows the programs and the apps ${said.join(" ")}`);
    check(!view.html.includes("<script") && view.html.includes("&lt;/title&gt;"), "a title is only text");
    const search = view.nodes.findIndex((n) => n.attrs.some((a) => a.name === "id" && a.value === "search"));
    view.dispatch("input", [search], "USES");
    check(links().includes("/uses") && !links().includes("/hello"), "the search");
    view.dispatch("submit", [search]);
    check(went === "/uses", `and Enter opens the first: ${went}`);
    check((await get("/_home")).status === 404 && (await get("/_home/home.pz")).status === 404, "and nothing else of its folder");
    check((await get("/_home/_app.kbc", { Cookie: null })).status === 403, "only with a session");

    const file = await get(`${at}/vm/src/vm.js`), stale = await get("/_web/~1-2-3/vm/src/vm.js"), plain = await get("/_web/vm/src/vm.js");
    check(file.headers["cache-control"].includes("immutable") && file.body.equals(readFileSync(join(web, "vm/src/vm.js"))), "the code with its mark is kept forever");
    check(!stale.headers["cache-control"].includes("immutable") && !plain.headers["cache-control"].includes("immutable") && stale.status === 200, "with another mark, or without it, it is not");
    check((await get("/hello")).body.toString().includes(`${at}/trama/src/page.js`), "the programs use the same address: nothing is downloaded twice");
    for (const bad of [`${at}/host/src/main.c`, `${at}/vm/package.json`, `${at}/vm/src/../package.json`, `${at}/vm/src/%2e%2e/package.json`, `${at}`, `${at}/`, `/_web/~/../vm/src/vm.js`, `${at}/~1/vm/src/vm.js`])
        check([400, 404].includes((await get(bad)).status), `not given: ${bad.replace(at, "/_web/~")}`);

    // Lo que enseña queda compilado sin abrirlo.
    const orders = () => readFileSync(log, "utf8");
    for (let i = 0; i < 600 && !/-i -o .*good/.test(orders()); i++) await sleep(50);
    check(/-i -o .*hello\.pz/.test(orders()) && /-i -o .*good/.test(orders()), "what it shows is compiled ahead");
    for (let n = -1; n !== orders().length;) { n = orders().length; await sleep(3000); }   // con TSan cada orden tarda más de un segundo
    writeFileSync(log, "");
    check((await get("/hello")).status === 200 && (await get("/good")).status === 200 && !orders().includes("-i -o"), "and opening it does not compile");

    await sleep(20);
    writeFileSync(join(web, "vm/src/new.js"), "export const x = 1;\n");
    const after = code((await get("/")).body.toString());
    check(after && after !== at && !(await get(`${at}/vm/src/vm.js`)).headers["cache-control"].includes("immutable"), "the code changes: another mark");
} finally {
    check(await stop(s), "it stops");
    check(!existsSync(join(place.env.XDG_RUNTIME_DIR, `kintsugi-web/${s.port}.json`)), "and leaves nothing");
    place.clean();
}
process.exit(failed ? 1 : 0);   // la portada ejecutada sigue abierta
