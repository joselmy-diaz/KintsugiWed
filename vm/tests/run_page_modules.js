#!/usr/bin/env node
// Respuestas de los módulos de página (daemon.js con host.daemon.modules), con
// un servidor de mentira: una llamada que no cambia las variables leídas no
// redibuja (vm.touch); una que sí las cambia, sí, y la vista ve el valor nuevo.
//
// uso: node run_page_modules.js [kintsugictl]

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VM } from "../src/index.js";
import { kintsugictl } from "./paths.js";

const cli = kintsugictl(process.argv[2]), work = mkdtempSync(join(tmpdir(), "pagemodjs-"));
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
    writeFileSync(join(work, "counter.pz"), "!# module\n!# export count, bump, same, pause\nvar count = 0;\n" +
        "function bump() { count += 1; return count; }\nfunction same() { return 7; }\nfunction pause() { return 0; }\n");
    // seen() lee counter.count desde código nativo (map): no espera, da lo guardado.
    // pause(): el servidor apunta cuántas veces se ha redibujado hasta entonces.
    writeFileSync(join(work, "app.pz"), `!# connect "./counter.pz" in counter
function seen() { return [1].map((x) => counter.count)[0]; }
console.log("first", await counter.count);
console.log("nested", seen());
await counter.pause();
console.log("same", await counter.same(), seen());
await counter.pause();
console.log("bump", await counter.bump());
await counter.pause();
console.log("seen", seen());
await counter.pause();
`);
    execFileSync(cli, ["-i", join(work, "app.pz")], { cwd: work, stdio: "pipe" });

    let count = 0, touches = 0;
    const asked = [], marks = [];
    const fetch = async (url, options) => {
        const { name } = JSON.parse(options.body);
        asked.push(name);
        if (name === "pause") { await sleep(30); marks.push(touches); }   // deja acabar lo pendiente
        const value = name === "count" ? count : name === "bump" ? ++count : name === "same" ? 7 : 0;
        return { ok: true, status: 200, text: async () => JSON.stringify({ value }) };
    };
    let out = "", errors = "";
    const vm = new VM({ write: (t) => { out += t; }, log: (l, t) => { errors += `${t}\n`; }, host: {
        fetch, location: new URL("http://page.test/app"), daemon: { modules: { counter: "/app/_module/counter" } } } });
    vm.load(readFileSync(join(work, "app.pz.kbc")));
    vm.stateListeners.add(() => { touches++; });
    await vm.run();
    await sleep(50);
    out = out.trim();
    check(out === "first 0\nnested 0\nsame 7 0\nbump 1\nseen 1" && !errors, `what it prints: ${JSON.stringify(out)} ${errors}`);
    // Las pausas: tras leer, tras same() (no cambia count: no se redibuja), tras
    // bump() (sí: un redibujo, y seen() ya ve 1) y al final (quieto).
    check(JSON.stringify(marks) === JSON.stringify([marks[0], marks[0], marks[0] + 1, marks[0] + 1]), `redraws at each pause: ${JSON.stringify(marks)}`);
    check(touches === marks[3], `no redraw after the last call: ${touches} ${JSON.stringify(marks)}`);
    // La variable leída se pide al leerla (4) y tras cada llamada (6), no más.
    check(asked.filter((n) => n === "count").length <= 10, `requests: ${asked.join(",")}`);

    // Sin variables leídas, una llamada no pide nada más ni redibuja.
    writeFileSync(join(work, "calls.pz"), `!# connect "./counter.pz" in counter\nconsole.log(await counter.bump(), await counter.same());\n`);
    execFileSync(cli, ["-i", join(work, "calls.pz")], { cwd: work, stdio: "pipe" });
    asked.length = 0; out = ""; touches = 0;
    const plain = new VM({ write: (t) => { out += t; }, log: (l, t) => { errors += `${t}\n`; }, host: {
        fetch, location: new URL("http://page.test/app"), daemon: { modules: { counter: "/app/_module/counter" } } } });
    plain.load(readFileSync(join(work, "calls.pz.kbc")));
    plain.stateListeners.add(() => { touches++; });
    await plain.run();
    await sleep(30);
    check(out.trim() === "2 7" && asked.join(",") === "bump,same" && touches === 0 && !errors, `only calls: ${out} ${asked} ${touches} ${errors}`);

    // Los fallos llegan al catch, como en una ventana: el throw del módulo con su valor, un
    // error con su mensaje y sin conexión; en una función y sin catch.
    writeFileSync(join(work, "fails.pz"), `!# connect "./counter.pz" in counter
function t(f) { try { return f(); } catch (e) { return e; } }
console.log(t(() => counter.bump("text")).message, t(() => counter.bump("text")).value);
console.log(t(() => counter.bump("object")).code, t(() => counter.bump("error")).message, t(() => counter.bump("lost")).message);
function inner() { try { counter.bump("text"); } catch (e) { throw "again: " + e.message; } }
console.log(t(inner).message, counter.bump("fine"));
console.log("before");
counter.bump("text");
console.log("never");
`);
    execFileSync(cli, ["-i", join(work, "fails.pz")], { cwd: work, stdio: "pipe" });
    out = ""; errors = "";
    const answers = { text: { thrown: "it broke" }, object: { thrown: { code: 7 } }, error: { error: "The server failed" }, fine: { value: 1 } };
    const failing = new VM({ write: (t) => { out += t; }, log: (l, t) => { errors += `${t}\n`; }, host: {
        fetch: async (url, options) => {
            const what = JSON.parse(options.body).args[0];
            if (what === "lost") throw new TypeError("failed to fetch");
            return { ok: true, status: 200, text: async () => JSON.stringify(answers[what]) };
        }, location: new URL("http://page.test/app"), daemon: { modules: { counter: "/app/_module/counter" } } } });
    failing.load(readFileSync(join(work, "fails.pz.kbc")));
    await failing.run().catch((e) => { errors += e.message; });
    check(out.trim() === "it broke it broke\n7 The server failed No connection with the server\nagain: it broke 1\nbefore" && errors.includes("it broke"), `failures: ${JSON.stringify(out)} ${errors}`);
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
