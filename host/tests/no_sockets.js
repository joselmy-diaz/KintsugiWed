#!/usr/bin/env node
// Una página no abre WebSockets: lo que los necesita lo dice, y el programa sigue.
// uso: node no_sockets.js [kintsugictl]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import terminal from "../../terminal/src/index.js";
import { VM } from "../../vm/src/index.js";

const cli = process.argv[2] || "kintsugictl";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-off-"));
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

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
spawnSync(cli, ["-i", join(work, "shell.pz")], { env: { ...process.env, KINTSUGI_PLUGIN_PATH: [process.env.KINTSUGI_PLUGIN_PATH, fileURLToPath(new URL("../../site/plugin", import.meta.url))].filter(Boolean).join(":") } });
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
