#!/usr/bin/env node
// Ejecuta tests/lenguaje/*.pz de Kintsugi y tests/scripts/*.pz de aquí con la
// VM en JavaScript y compara la salida con su .esperado (lo mismo que
// run_lenguaje.sh con la VM en C), y que rechaza un .kbc
// de otra versión de bytecode. kintsugictl compila cada .pz; la VM web lo
// ejecuta en este proceso.
//
// uso: node run_lenguaje.js [kintsugictl] [nombre...]
//
// Sin kintsugictl, el de la carpeta de Kintsugi (KINTSUGI_DIR, ver paths.js).
// Se saltan las pruebas de lo que la VM web no tiene: los archivos del disco
// (fs), varias VMs en hilos (vm.run) y esperas que bloquean (await dentro
// de map: el código nativo no se puede suspender).

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BYTECODE_VERSION, KbcError, VM, loadKbc } from "../src/index.js";
import { KINTSUGI_DIR, kintsugictl } from "./paths.js";

const SKIP = new Map([
    ["archivos", "fs plugin (files on disk)"],
    ["big_ints", "numbers are doubles: exact up to 2^53"],
    ["vm_run", "vm.run (VMs in other threads)"],
    ["vm_module", "vm.run and vm.state (VMs in other threads)"],
    ["cycles", "counts the live objects of the C VM (vm.state); here JavaScript frees them"],
    ["waiters", "await inside map blocks the thread"],
]);

const here = dirname(fileURLToPath(import.meta.url));
const [cliArg, ...only] = process.argv.slice(2);
const cli = kintsugictl(cliArg);
const language = join(KINTSUGI_DIR, "tests/lenguaje"), own = join(here, "scripts");
const work = mkdtempSync(join(tmpdir(), "kvmjs-"));

// Lo justo de fs, en memoria, para las pruebas de otra cosa que lo usan de paso.
function memoryFs() {
    const files = new Map();
    return {
        name: "fs",
        functions: {
            exists: (ctx, [path]) => path === "/" || files.has(path),
            read: (ctx, [path]) => files.get(path) ?? null,
            write: (ctx, [path, text]) => { files.set(path, text); return true; },
            append: (ctx, [path, text]) => { files.set(path, (files.get(path) ?? "") + text); return true; },
            remove: (ctx, [path]) => files.delete(path),
        },
    };
}

// Como limpiar() de run_lenguaje.sh: sin colores ni líneas vacías.
const clean = (text) => text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").filter((l) => l.trim() !== "");

const compile = (name) => {
    execFileSync(cli, ["-i", `${name}.pz`], { cwd: work, stdio: "pipe" });
    const kbc = join(work, `${name}.pz.kbc`);
    return [readFileSync(kbc), existsSync(`${kbc}.map`) ? readFileSync(`${kbc}.map`, "utf8") : null];
};

async function runOne([kbc, debugMap], expected) {
    let out = "", errors = "";
    const vm = new VM({
        write: (text) => { out += text; },
        log: (level, text) => { errors += `[${level}] ${text}\n`; },
        host: { env: process.env },
        plugins: { fs: memoryFs() },
    });
    vm.load(kbc, { debugMap });
    await vm.run();
    const got = clean(out), want = clean(readFileSync(expected, "utf8"));
    const problems = [];
    for (let i = 0; i < Math.max(got.length, want.length); i++) {
        if (got[i] !== want[i]) {
            problems.push(`  line ${i + 1}:\n    want: ${want[i] ?? "(nothing)"}\n    got:  ${got[i] ?? "(nothing)"}`);
            if (problems.length >= 5) break;
        }
    }
    if (/ERROR/.test(errors) || /ERROR/.test(out)) problems.push("  errors in the log:\n" + errors.trimEnd());
    return problems;
}

// La versión es el byte 4 (tras el número mágico).
async function rejectsOtherVersions(kbc) {
    if (loadKbc(kbc).version !== BYTECODE_VERSION) return ["  kintsugictl writes another version"];
    const problems = [];
    for (const version of [BYTECODE_VERSION - 1, BYTECODE_VERSION + 1]) {
        const other = Uint8Array.from(kbc);
        other[4] = version;
        try {
            loadKbc(other);
            problems.push(`  version ${version} is loaded`);
        } catch (e) {
            if (!(e instanceof KbcError) || !/compile its \.pz again/.test(e.message)) problems.push(`  version ${version}: ${e}`);
        }
    }
    return problems;
}

const names = (dir, extension) => (existsSync(dir) ? readdirSync(dir) : [])
    .filter((f) => f.endsWith(extension)).map((f) => basename(f, extension)).sort();

let failed = 0, passed = 0, skipped = 0;
try {
    cpSync(language, work, { recursive: true });
    const tests = names(language, ".pz").map((n) => [n, () => runOne(compile(n), join(language, `${n}.esperado`))]);
    if (existsSync(own)) cpSync(own, work, { recursive: true });
    for (const n of names(own, ".pz")) tests.push([n, () => runOne(compile(n), join(own, `${n}.esperado`))]);
    tests.push(["other_version", () => rejectsOtherVersions(compile(names(language, ".pz")[0])[0])]);
    for (const [name, test] of tests) {
        if (only.length && !only.includes(name)) continue;
        if (SKIP.has(name) && !only.includes(name)) {
            console.log(`skip: ${name} (${SKIP.get(name)})`);
            skipped++;
            continue;
        }
        let problems;
        try {
            problems = await test();
        } catch (e) {
            problems = [`  ${e.stack || e}`];
        }
        if (problems.length) {
            console.log(`FAIL: ${name}\n${problems.join("\n")}`);
            failed++;
        } else {
            console.log(`ok: ${name}`);
            passed++;
        }
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
process.exit(failed ? 1 : 0);
