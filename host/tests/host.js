#!/usr/bin/env node
// kintsugi-web de verdad: las páginas de los programas y de las apps instaladas, lo que
// no se da (otra carpeta, otro Host, sin sesión), y las sesiones con su control.
//
// uso: node host.js [kintsugictl] [kintsugi-web]

import { spawn } from "node:child_process";
import { request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-test-"));
const put = (path, text, options) => { mkdirSync(join(work, path, ".."), { recursive: true }); writeFileSync(join(work, path), text, options); };
mkdirSync(join(work, "run"), { mode: 0o700 });
put("apps/hello.pz", 'console.log("hi");\n');
put("apps/broken.pz", "var = ;\n");
put("apps/project.pz", '!# icon "./x.svg"\n');
put("apps/files.pz", '!# import "fs"\nconsole.log(fs.dir());\n');
put("apps/data.txt", "data");
put("apps/.hidden", "secret");
put("apps/x.svg", "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>");
put("apps/x.html", "<script>1</script>");
put("outside.txt", "secret");
// Las apps instaladas: su código y su entrada en el menú, como las deja kintsugictl install.
const code = (name, files, main = "main.pz") => {
    put(`share/kintsugi/apps/${name}/main`, main);
    for (const [file, text] of Object.entries(files)) put(`share/kintsugi/apps/${name}/files/${file}`, text);
};
const entry = (name, icon) => put(`share/applications/kintsugi-${name}.desktop`, `[Desktop Entry]\nName=My <b>${name}</b>\nExec="${cli}" run ${name}\nIcon=${icon}\n`);
const here = "!# module\n!# export where\n!# permission computer\nfunction where() { return \"here\"; }\n";
const main = "!# app\n!# connect \"./here.pz\" in here\nconsole.log(here.where());\n";
code("notes", { "main.pz": "!# app\nconsole.log(1);\n" });
code("inside", { "main.pz": main, "here.pz": here, "data.txt": "of the app" });
code("lost", { "main.pz": main, "here.pz": here });   // sin entrada en el menú
code("escape", { "data.txt": "x" }, "../../inside/files/main.pz");
put("share/kintsugi/icons/a.svg", "<svg/>");
entry("notes", join(work, "share/kintsugi/icons/a.svg"));
entry("spy", join(work, "outside.txt"));
entry("inside", "");
entry("escape", "");
entry("broken", "");   // se llama como un programa

let passed = 0, failed = 0, text = "";
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const env = { ...process.env, XDG_DATA_HOME: join(work, "share"), XDG_RUNTIME_DIR: join(work, "run") };
const server = spawn(web, [join(work, "apps"), "--port", "0", "--apps", "--kintsugictl", cli], { env, stdio: ["ignore", "pipe", "inherit"] });
server.stdout.on("data", (d) => { text += d; });
const finish = () => { server.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 30000);
const until = async (f) => { for (let i = 0; i < 250; i++) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };

try {
    await until(() => /key=[\w-]+\n/.test(text));
    const [, ORIGIN, key] = /(http:\/\/[\d.:]+)\/\?key=([\w-]+)/.exec(text), port = new URL(ORIGIN).port;
    const enter = await fetch(`${ORIGIN}/hello?key=${key}`, { redirect: "manual" }), cookie = enter.headers.get("set-cookie")?.split(";")[0] ?? "";
    // Con node:http: fetch arregla los caminos raros y no deja cambiar el Host.
    const get = (path, headers = { cookie }) => new Promise((resolve) => request({ host: "127.0.0.1", port, path, headers }, (res) => {
        let body = ""; res.on("data", (d) => { body += d; }).on("end", () => resolve({ status: res.statusCode, body, to: res.headers.location, csp: res.headers["content-security-policy"] ?? "" }));
    }).end());
    const status = async (path, headers) => (await get(path, headers)).status;

    // Los programas.
    check(enter.status === 303 && enter.headers.get("location") === "/hello" && /HttpOnly; SameSite=Strict/.test(enter.headers.get("set-cookie")), "the key gives the cookie and a clean address");
    check(await status("/hello") === 200 && await status("/hello/_app.kbc") === 200, "a program has its short address");
    check((await get("/hello/data.txt")).body === "data", "the files next to it");
    check((await get("/hello")).body.includes('<link rel="icon" href="/hello/_icon">') && (await get("/hello/_icon")).body.startsWith("<svg"), "the icon of its project.pz");
    check(await status("/broken") === 500, "a program with errors says so");
    const place = await get("/files");
    check(place.status === 500 && /files\.pz:1: .*fs.* does not exist in the browser/.test(place.body), `a module that the browser lacks is an error with its line: ${place.body.slice(-300)}`);
    for (const path of ["/hello/../outside.txt", "/hello/%2e%2e/outside.txt", "/hello/..%2foutside.txt", "/hello/.hidden", "/_web/host/src/main.c", "/_web/host/get.pz", "/_web/vm/src/../package.json", "/nothing"]) {
        check(await status(path) === 404, `${path} is not served`);
    }
    for (const f of ["x.svg", "x.html"]) {
        const r = await get(`/hello/${f}`);
        check(r.status === 200 && r.csp.startsWith("sandbox; default-src 'none'"), `${f} is boxed`);
    }
    check(await status("/", { cookie, host: "evil.example" }) === 403, "another Host is refused");
    for (const path of ["/", "/hello", "/hello/data.txt", "/hello?key=wrong", "/_web/vm/src/vm.js"]) check(await status(path, {}) === 403, `${path} needs the session`);
    check(await status("/", { cookie: `${cookie}x` }) === 403, "a wrong cookie is refused");
    const crossed = await fetch(`${ORIGIN}/?key=${key}`, { redirect: "manual", headers: { "sec-fetch-site": "cross-site", cookie } });
    check(crossed.status === 200 && crossed.headers.get("set-cookie") && (await crossed.text()).includes('content="0;url=/"'), "from another page, the key enters without a redirect");

    // Las apps instaladas: corren en el navegador, y sus módulos aquí.
    const home = (await get("/")).body;
    check(home.includes('href="/hello"') && home.includes('href="/notes"') && home.includes('href="/_app/broken"') && home.includes("My &#60;b&#62;notes"), "/ lists the programs and the installed apps, escaped");
    check((await get("/_icon/notes")).body === "<svg/>" && await status("/_icon/spy") === 404, "only the icons kintsugictl copied");
    const app = (await get("/inside")).body;
    check(app.includes('"/_app/inside/_app.kbc"') && app.includes('"/_app/inside/_module/here"'), "an app runs in the browser");
    check(await status("/_app/inside/_app.kbc") === 200 && (await get("/_app/inside/data.txt")).body === "of the app", "its code and its files");
    check(await status("/_app/inside/../../main") === 404 && await status("/_app/escape/data.txt") === 404, "nothing outside its folder");
    check(await status("/broken") === 500 && await status("/_app/other") === 404, "a program with the same name goes first");
    const ask = (path, headers) => fetch(`${ORIGIN}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: '{"name":"where","args":[]}' });
    const answer = await ask("/_app/inside/_module/here", { Origin: ORIGIN, Cookie: cookie });
    check(answer.status === 200 && (await answer.json()).value === "here", "its module runs here, accepted when it was installed");
    check((await ask("/_app/inside/_module/here", { Origin: ORIGIN })).status === 403 && (await ask("/_app/lost/_module/here", { Origin: ORIGIN, Cookie: cookie })).status === 404, "not without the session, nor one that is not in the menu");

    // Las sesiones y su control.
    const record = join(work, "run/kintsugi-web", `${port}.json`), { url, token } = JSON.parse(readFileSync(record, "utf8"));
    check((statSync(record).mode & 0o777) === 0o600 && (statSync(join(work, "run/kintsugi-web")).mode & 0o777) === 0o700, "only the user can read the control");
    const order = async (path, method = "POST", headers = { authorization: `Bearer ${token}` }) => { const r = await fetch(url + path, { method, headers }); return { status: r.status, body: await r.json() }; };
    const login = async (k, headers = {}) => (await fetch(`${ORIGIN}/?key=${k}`, { redirect: "manual", headers })).headers.get("set-cookie")?.split(";")[0] ?? null;
    check((await order("", "GET", { cookie })).status === 403 && (await order("/stop", "POST", { cookie, origin: ORIGIN })).status === 403, "a page cannot use the control");
    check((await order("", "GET", { authorization: "Bearer x" })).status === 403 && (await order("/link", "POST", { authorization: `Bearer ${token}`, origin: ORIGIN })).status === 403, "nor with another secret or an origin");
    const second = await login(key, { "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" });
    const listed = (await order("", "GET")).body, id = listed.sessions[1]?.id;
    check(second !== cookie && listed.sessions.length === 2 && listed.sessions[1].browser === "Firefox on Linux" && listed.apps, "each browser has its session");
    check(!JSON.stringify(listed).includes(second.split("=")[1]), "the list does not carry the cookies");
    check(await login(key, { cookie: second }) === second && (await order("", "GET")).body.sessions.length === 2, "the same browser keeps its own");
    // Sin las apps: ni verlas, ni sus archivos, ni sus módulos.
    check((await get("/", { cookie: second })).body.includes("/notes"), "a session starts with what the server gives");
    check((await order(`/allow/${id}/apps/off`)).body.sessions[1].allow.apps === false, "the apps are taken away");
    check(!(await get("/", { cookie: second })).body.includes("/notes") && await status("/hello", { cookie: second }) === 200, "it does not see them; the programs, yes");
    for (const path of ["/notes", "/_icon/notes", "/_app/inside/data.txt"]) check(await status(path, { cookie: second }) === 404, `${path}: not without the apps`);
    check((await ask("/_app/inside/_module/here", { Origin: ORIGIN, Cookie: second })).status === 404 && await status("/notes") === 200, "nor their modules; the other session can");
    await order(`/allow/${id}/apps/on`);
    check(await status("/notes", { cookie: second }) === 200, "and given back");
    for (const path of [`/allow/${id}/toString/on`, `/allow/${id}/terminal/on`, "/allow/abc/apps/on", `/allow/${id}/apps/maybe`]) check((await order(path)).status === 409, `${path}: refused`);
    await order("/allow/new/apps/off");
    const third = await login(key), now = (await order("", "GET")).body;
    check(now.sessions[2].allow.apps === false && now.sessions[0].allow.apps && await status("/notes", { cookie: third }) === 404, "what new sessions can do");
    // Cerrarlas.
    check((await order(`/close/${id}`)).status === 200 && await status("/", { cookie: second }) === 403 && await status("/") === 200, "closing one closes only that one");
    check((await order(`/close/${id}`)).status === 404, "closed twice");
    const fresh = new URL((await order("/link")).body.link).searchParams.get("key");
    check(await login(key) === null && await login(fresh) !== null && await status("/") === 200, "a new link: the old one stops, the sessions stay");
    const away = await get(`//evil.example/?key=${fresh}`, {});
    check(away.status === 303 && away.to === "/evil.example/", `the key does not lead to another site: ${away.status} ${away.to}`);
    check((await order("/close-all")).body.sessions.length === 0 && await status("/") === 403 && await login(fresh) === null, "close all: no session and no old link");
    check((await order("/stop")).body.stopping && await until(() => server.exitCode === 0 && !existsSync(record)), "stop: it ends and leaves nothing");

    // --open: la clave no va en los argumentos, que los ve cualquier usuario del equipo.
    put("bin/xdg-open", `#!/bin/sh\nprintf '%s ' "$@" > "${work}/opened.tmp"; env | grep -c KINTSUGI_REMOTE >> "${work}/opened.tmp"; mv "${work}/opened.tmp" "${work}/opened"\n`, { mode: 0o755 });
    const other = spawn(web, [join(work, "apps"), "--port", "0", "--open", "--kintsugictl", cli],
        { env: { ...env, PATH: `${join(work, "bin")}:${process.env.PATH}`, KINTSUGI_REMOTE: "ws://x/", KINTSUGI_REMOTE_TOKEN: "secret-token" }, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    other.stdout.on("data", (d) => { out += d; });
    await until(() => existsSync(join(work, "opened")) && /key=/.test(out));
    const [file, remotes] = readFileSync(join(work, "opened"), "utf8").trim().split(" "), link = /Open: (\S+)/.exec(out)[1];
    check(!file.includes("key=") && (statSync(file).mode & 0o077) === 0 && readFileSync(file, "utf8").includes(link), `--open gives a private file, not the key: ${file}`);
    check(remotes === "0", "the token of a daemon does not reach the browser");
    other.kill();
    check(await until(() => !existsSync(file)), "and it goes away with the server");
} catch (e) {
    check(false, e.stack);
}
finish();
