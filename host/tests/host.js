#!/usr/bin/env node
// kintsugi-web de verdad: las páginas de los programas, sus archivos y lo que no se da
// (otra carpeta, otro Host, otro sitio, un programa con módulos).
//
// uso: node host.js [kintsugictl] [kintsugi-web]

import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-test-"));
const put = (path, text, options) => { mkdirSync(join(work, path, ".."), { recursive: true }); writeFileSync(join(work, path), text, options); };
put("apps/hello.pz", 'console.log("hi");\n');
put("apps/broken.pz", "var = ;\n");
put("apps/project.pz", '!# icon "./x.svg"\n');
put("apps/files.pz", '!# import "fs"\nconsole.log(fs.dir());\n');
put("apps/far.pz", '!# connect "./here.pz" in here\nconsole.log(here.where());\n');
put("apps/here.pz", '!# module\n!# export where\nfunction where() { return "here"; }\n');
put("apps/data.txt", "data");
put("apps/.hidden", "secret");
put("apps/x.svg", "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
put("apps/x.html", "<script>1</script>");
put("outside.txt", "secret");
symlinkSync(join(work, "outside.txt"), join(work, "apps/link.txt"));
put("bin/xdg-open", `#!/bin/sh\nprintf '%s ' "$@" > "${work}/opened.tmp"; env | grep -c KINTSUGI_REMOTE >> "${work}/opened.tmp"; mv "${work}/opened.tmp" "${work}/opened"\n`, { mode: 0o755 });

let passed = 0, failed = 0, text = "";
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const env = { ...process.env, PATH: `${join(work, "bin")}:${process.env.PATH}`, KINTSUGI_REMOTE: "ws://x/", KINTSUGI_REMOTE_TOKEN: "secret-token" };
const server = spawn(web, [join(work, "apps"), "--port", "0", "--open", "--kintsugictl", cli], { env, stdio: ["ignore", "pipe", "pipe"] });
let err = "";
server.stdout.on("data", (d) => { text += d; });
server.stderr.on("data", (d) => { err += d; });
const finish = () => { server.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 40000);
const until = async (f) => { for (let i = 0; i < 500; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

try {
    await until(() => text.includes("Ctrl+C"));
    const ORIGIN = /http:\/\/127\.0\.0\.1:\d+/.exec(text)[0], port = new URL(ORIGIN).port;
    // Con node:http: fetch arregla los caminos raros y no deja cambiar el Host.
    const ask = (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
        const r = request({ host: "127.0.0.1", port, path, headers, method }, (res) => {
            let body = ""; res.on("data", (d) => { body += d; }).on("end", () => resolve({ status: res.statusCode, body, headers: res.headers, csp: res.headers["content-security-policy"] ?? "" }));
        });
        r.on("upgrade", (res, socket) => { socket.destroy(); resolve({ status: 101 }); });
        r.on("error", reject);
        r.end();
    });
    const status = async (...a) => (await ask(...a)).status;

    // Los programas.
    const hello = await ask("/hello");
    check(hello.status === 200 && hello.body.includes('"/hello/_app.kbc"') && !hello.headers["set-cookie"], "a program has its short address, without a key");
    check(await status("/hello/_app.kbc") === 200 && (await ask("/hello/data.txt")).body === "data", "its code and the files next to it");
    check(hello.body.includes('<link rel="icon" href="/hello/_icon">') && (await ask("/hello/_icon")).body.startsWith("<svg"), "the icon of its project.pz");
    check(await status("/_web/vm/src/vm.js") === 200 && await status("/_web/trama/src/page.js") === 200, "the code of the pages");
    const home = (await ask("/")).body;
    check(home.includes('href="/hello"') && home.includes('href="/broken"'), "/ lists the programs");
    const broken = await ask("/broken"), place = await ask("/files"), far = await ask("/far");
    check(broken.status === 500 && broken.body.includes("Syntax error"), "a program with errors says so");
    check(place.status === 500 && /files\.pz:1: .*fs.* does not exist in the browser/.test(place.body), `a module that the browser lacks is an error with its line: ${place.body.slice(-300)}`);
    check(far.status === 500 && far.body.includes("(here)") && far.body.includes("kintsugictl server"), `one with modules says who can open it: ${far.body.slice(-400)}`);

    // Lo que no se da.
    for (const path of ["/hello/../outside.txt", "/hello/%2e%2e/outside.txt", "/hello/..%2foutside.txt", "/hello/link.txt", "/hello/.hidden", "/_web/host/src/main.c", "/_web/vm/src/../package.json", "/_web/site/plugin/web.plugin", "/hello/_module/here", "/nothing"]) {
        check(await status(path) === 404, `${path} is not served`);
    }
    for (const f of ["x.svg", "x.html"]) {
        const r = await ask(`/hello/${f}`);
        check(r.status === 200 && r.csp.startsWith("sandbox; default-src 'none'"), `${f} is boxed`);
    }
    check(await status("/hello", { host: "evil.example" }) === 403, "another Host is refused");
    for (const path of ["/hello", "/hello/data.txt"]) check(await status(path, { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" }) === 403, `${path}: another site cannot load it`);
    check(await status("/hello", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }) === 200, "a link from another site opens it");
    check(await status("/hello", {}, "POST") === 405, "only reading");
    const socket = { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA==", Origin: ORIGIN };
    for (const path of ["/", "/hello"]) check(await status(path, socket) === 403, `${path}: no WebSockets`);
    check(hello.csp.includes("connect-src http: https:") && !hello.csp.includes("ws"), "nor does the browser let the page open one");
    const other = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal);
    if (other) check(await fetch(`http://${other.address}:${port}/`, { signal: AbortSignal.timeout(3000) }).then(() => false, () => true), "other computers cannot connect");

    // Qué guarda el navegador.
    const icon = await ask("/hello/x.svg"), tag = { "If-None-Match": icon.headers.etag };
    check(icon.headers.etag && await status("/hello/x.svg", tag) === 304, "a file that did not change is not sent again");
    put("apps/x.svg", "<svg id='changed'/>");
    check((await ask("/hello/x.svg", tag)).body.includes("changed"), "changed, it is");
    check(hello.headers["cache-control"] === "no-store", "the page is not kept");

    // --open, y el token de otro demonio.
    await until(() => existsSync(join(work, "opened")));
    check(readFileSync(join(work, "opened"), "utf8").trim() === `${ORIGIN}/ 0`, "--open gives the address, and the token of a daemon does not reach the browser");
    check(err.includes("KINTSUGI_REMOTE is not used"), "it says that the daemon is not used");

    // Las opciones: las del servidor completo no existen aquí.
    const run = (...a) => spawnSync(web, a, { encoding: "utf8", timeout: 10000 });
    for (const option of ["--site", "--apps", "--computer", "--host"]) {
        const r = run(join(work, "apps/hello.pz"), option);
        check(r.status === 1 && r.stderr.includes(`unknown option ${option}`), `${option}: ${r.stderr.split("\n")[0]}`);
    }
    for (const n of ["-1", "x", "70000"]) check(run(join(work, "apps/hello.pz"), "--port", n).status === 1, `--port ${n}`);
    check(run().status === 1 && run("--help").stdout.includes("kintsugictl server"), "the help says where the rest is");
    server.kill();
    check(await until(() => server.exitCode === 0), "it ends well");
    check(!/(Address|Thread|Leak)Sanitizer: |runtime error:/.test(err), err.slice(-3000));
} catch (e) {
    check(false, e.stack);
}
finish();
