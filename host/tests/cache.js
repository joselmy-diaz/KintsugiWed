#!/usr/bin/env node
// Qué guarda el navegador: los archivos sí (un icono no se vuelve a bajar), las
// páginas y el programa no.   uso: node cache.js [kintsugictl] [kintsugi-web]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-cache-"));
mkdirSync(join(work, "run"), { mode: 0o700 });
writeFileSync(join(work, "hello.pz"), 'console.log("hi");\n');
const icon = join(work, "icon.svg");
writeFileSync(icon, '<svg xmlns="http://www.w3.org/2000/svg"/>');
// Una app instalada, como la deja kintsugictl install.
const installed = join(work, "share/kintsugi/apps/good");
const install = () => {
    rmSync(installed, { recursive: true, force: true });
    mkdirSync(join(installed, "files"), { recursive: true });
    writeFileSync(join(installed, "main"), "main.pz");
    writeFileSync(join(installed, "files/main.pz"), '!# app\nconsole.log("hi");\n');
    writeFileSync(join(installed, "files/icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
};
install();
mkdirSync(join(work, "share/applications"), { recursive: true });
writeFileSync(join(work, "share/applications/kintsugi-good.desktop"), `[Desktop Entry]\nName=good\nExec="${cli}" run good\n`);
let passed = 0, failed = 0, out = "";
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const server = spawn(web, [join(work, "hello.pz"), "--apps", "--port", "0", "--kintsugictl", cli], { env: { ...process.env, XDG_DATA_HOME: join(work, "share"), XDG_RUNTIME_DIR: join(work, "run") } });
server.stdout.on("data", (d) => { out += d; });
try {
    for (let i = 0; i < 250 && !/key=[\w-]+\n/.test(out); i++) await new Promise((r) => setTimeout(r, 20));
    const [, at, key] = /(http:\/\/[\d.:]+)\/\w*\?key=([\w-]+)/.exec(out);
    const cookie = (await fetch(`${at}/?key=${key}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    // Con http y no con fetch: este añade su propio Cache-Control al preguntar.
    const get = (path, headers = {}) => new Promise((done, fail) => {
        const r = request(at + path, { headers: { cookie, ...headers }, timeout: 5000 }, (a) => {
            let body = "";
            a.on("data", (d) => { body += d; });
            a.on("end", () => done({ status: a.statusCode, cache: a.headers["cache-control"], etag: a.headers.etag, body }));
        });
        r.on("error", fail);
        r.end();
    });
    const first = await get("/hello/icon.svg");
    check(first.status === 200 && first.body.includes("<svg") && first.etag, "the icon, with its ETag");
    check(/private/.test(first.cache) && /stale-while-revalidate/.test(first.cache), `the browser keeps it: ${first.cache}`);
    const again = await get("/hello/icon.svg", { "If-None-Match": first.etag });
    check(again.status === 304 && again.body === "" && again.etag === first.etag, `asked again, it is not sent: ${again.status}`);
    writeFileSync(icon, '<svg xmlns="http://www.w3.org/2000/svg" id="new"/>');
    const changed = await get("/hello/icon.svg", { "If-None-Match": first.etag });
    check(changed.status === 200 && changed.body.includes("new") && changed.etag !== first.etag, "changed, it is sent");
    const denied = await get("/hello/icon.svg", { cookie: "x=y", "If-None-Match": changed.etag });
    check(denied.status === 403 && denied.cache === "no-store", "without a session, nothing");
    const code = await get("/_web/vm/src/index.js");
    check(code.status === 200 && code.cache === "private, no-cache" && code.etag, `the code always asks: ${code.cache}`);
    for (const path of ["/hello", "/hello/_app.kbc", "/hello/none.svg"]) check((await get(path)).cache === "no-store", `${path} is not kept`);
    const version = async () => /"version":"([^"]+)"/.exec((await get("/good")).body)?.[1];
    const v = await version(), forever = (await get(`/_app/good/icon.svg?v=${v}`)).cache;
    check(v && forever.includes("immutable"), `an installed app: its icon is not asked for again (${v}: ${forever})`);
    check(!(await get("/hello")).body.includes('"version"') && !(await get("/_app/good/icon.svg?v=old")).cache.includes("immutable"), "only with its version");
    install();
    check(await version() !== v && !(await get(`/_app/good/icon.svg?v=${v}`)).cache.includes("immutable"), "installed again, it is another version");
} catch (e) { check(false, e.stack); }
server.kill();
rmSync(work, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
