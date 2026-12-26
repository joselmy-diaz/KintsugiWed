#!/usr/bin/env node
// El plugin pick de la VM web, con una página de mentira que «elige» archivos:
// lo mismo que KintsugiPlugins/pick/tests, que prueba el de C.
//
// uso: node run_pick.js [kintsugictl]

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VM } from "../src/index.js";
import { kintsugictl } from "./paths.js";

const cli = kintsugictl(process.argv[2]), work = mkdtempSync(join(tmpdir(), "pickjs-"));
const plugins = [process.env.KINTSUGI_PLUGIN_PATH, fileURLToPath(new URL("../../site/plugin", import.meta.url))].filter(Boolean).join(":");
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };

/** Ejecuta `code`; en cada diálogo se elige `files` ([]: se cierra sin elegir). */
async function run(code, files) {
    const file = join(work, "app.pz"), asked = [], saved = [];
    writeFileSync(file, `!# import "pick"\n${code}`);
    execFileSync(cli, ["-i", file], { cwd: work, stdio: "pipe", env: { ...process.env, KINTSUGI_PLUGIN_PATH: plugins } });
    let out = "", errors = "";
    const document = { createElement: (tag) => {
        const on = {};
        const element = { addEventListener: (name, f) => { on[name] = f; }, click: () => {
            if (tag === "a") { saved.push(element.download, element.href); return; }
            asked.push([element.accept, element.multiple]);
            element.files = files;
            setTimeout(() => on[files.length ? "change" : "cancel"]());
        } };
        return element;
    } };
    const vm = new VM({ write: (t) => { out += t; }, log: (l, t) => { errors += `${t}\n`; }, host: { document } });
    vm.load(readFileSync(join(work, "app.pz.kbc")));
    await vm.run();
    return { out: out.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trimEnd()).join("\n").trimEnd(), errors, asked, saved };
}

try {
    const big = new Uint8Array(100000).fill(200);
    const files = [new File(["hola"], "a b.txt"), new File([big], "photo.png")];
    let r = await run(`var f = await pick.file({title: "A file", types: [".txt", ".md"]});
console.log(f.name, f.size, await pick.text(f));
console.log(await pick.base64(f), await pick.base64(f, 1, 2), await pick.base64(f, 99) == "");`, files);
    check(r.out === "a b.txt 4 hola\naG9sYQ== b2w= true" && !r.errors, `a file: ${r.out} ${r.errors}`);
    check(JSON.stringify(r.asked) === '[[".txt,.md",false]]', `the options: ${JSON.stringify(r.asked)}`);
    r = await run('var all = await pick.files(); var b = await pick.base64(all[1]); console.log(all.map(x => x.name).join(","), b.length, b.slice(0, 4));', files);
    check(r.out === "a b.txt,photo.png 133336 yMjI" && r.asked[0][1] === true, `several: ${r.out} ${r.errors}`);
    r = await run('console.log((await pick.file()) == null, (await pick.files()).length);', []);
    check(r.out === "true 0", `choosing nothing: ${r.out} ${r.errors}`);
    r = await run('console.log(await pick.save("copy.txt", "saved ñ"));', []);
    check(r.out === "true" && r.saved[0] === "copy.txt" && await (await fetch(r.saved[1])).text() === "saved ñ", `saving: ${r.out} ${r.errors}`);
    r = await run('pick.file({types: "png"}); pick.file({typo: 1}); pick.text("/etc/passwd"); pick.base64({id: "file-1"}); pick.save("../x", "a"); pick.save("x", null);', files);
    for (const want of ["pick.file: types must be a list of extensions", 'pick.file: unknown option "typo" (there are: title, types)', "pick.text: give a file from pick.file or pick.files",
        "pick.base64: give a file from pick.file or pick.files", "pick.save: give a name for the file, without folders", "pick.save: give the text to save"]) check(r.errors.includes(want), `no message: ${want}`);
    check(!r.asked.length && !r.saved.length, "a wrong call asks for nothing");
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
