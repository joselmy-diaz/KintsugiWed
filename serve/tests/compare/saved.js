#!/usr/bin/env node
// Lo compilado vale para el siguiente arranque, y deja de valer si cambia algo de lo que salió
// o si está dañado.   uso: node saved.js
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { CLI, NEW, ask, setup, sleep, start, stop } from "./lib.js";

const place = setup(), log = join(place.work, "orders"), tool = join(place.work, "tool"), kept = join(place.share, "kintsugi/compiled");
const real = CLI.includes("/") ? CLI : execFileSync("sh", ["-c", `command -v ${CLI}`]).toString().trim();
writeFileSync(tool, `#!/bin/sh\necho "$1 $2" >> '${log}'\nexec '${real}' "$@"\n`);
chmodSync(tool, 0o755);
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); if (!ok) failed++; };
/** Un servidor nuevo abre /uses: qué órdenes dio, el programa que da, y si su módulo contesta. */
async function round() {
    writeFileSync(log, "");
    const s = await start(NEW, place, ["--kintsugictl", tool]);
    try {
        const page = await ask(s, "GET", "/uses"), code = await ask(s, "GET", "/uses/_app.kbc");
        const said = readFileSync(log, "utf8"), r = await ask(s, "POST", "/uses/_module/files", {}, '{"name":"echo","args":["hi"]}');
        return { status: page.status, page: page.body.toString(), code: code.body, compiled: said.includes("-i -o"), asked: said.includes("module of"), answer: r.body.toString() };
    } finally { await stop(s); }
}
try {
    await sleep(100);
    const first = await round(), second = await round();
    check(first.status === 200 && first.compiled && first.asked, "the first time it compiles");
    check(second.status === 200 && !second.compiled && !second.asked, "after a restart it does not");
    check(first.code.length > 50 && first.code.equals(second.code), "the same program");
    check(second.answer.includes('"value":"hi"'), `and its module answers: ${second.answer}`);
    check(readdirSync(kept).every((n) => (statSync(join(kept, n)).mode & 0o077) === 0), "only you can read what is kept");
    const files = readdirSync(kept).length;

    writeFileSync(join(place.dir, "uses.pz"), '!# connect "./files.pz" in files\nconsole.log(files.list(), "a new version");\n');
    await sleep(100);
    const changed = await round();
    check(changed.compiled && !changed.code.equals(first.code), "a file changed: it compiles again");
    check(readdirSync(kept).length === files, "and what was kept before goes");

    for (const n of readdirSync(kept).filter((n) => /^program-.*\.0$/.test(n))) writeFileSync(join(kept, n), "broken");
    const broken = await round();
    check(broken.compiled && broken.code.equals(changed.code), "a broken copy is not used");
    for (const n of readdirSync(kept).filter((n) => n.endsWith(".json"))) writeFileSync(join(kept, n), '{"format":1,');
    check((await round()).code.equals(changed.code), "nor a broken record");

    utimesSync(tool, new Date(), new Date(Date.now() - 5000));
    check((await round()).compiled, "another compiler: it compiles again");

    execFileSync(CLI, ["module", "forget", join(place.dir, "files.pz")], { env: place.env, stdio: "pipe" });
    const forgotten = await round();
    check(forgotten.status === 403 && forgotten.asked && !forgotten.answer.includes('"value"'), "a module that is not allowed any more is asked again and does not run");
    rmSync(join(place.dir, "uses.pz"));
    const s = await start(NEW, place, ["--kintsugictl", tool]);
    await ask(s, "GET", "/hello");
    await stop(s);
    check(existsSync(kept) && !readdirSync(kept).some((n) => n.includes("uses")), "what was of a program that is gone goes");
} finally { place.clean(); }
process.exitCode = failed ? 1 : 0;
