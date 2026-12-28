#!/usr/bin/env node
// Entrar en kintsugi-web con nombre y contraseña: crear la cuenta la primera vez, entrar,
// salir, y lo que no vale. Sirve para el servidor en C y para el de serve/.
//
// uso: node login.js [kintsugictl] [kintsugi-web]

import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = process.argv[2] || "kintsugictl", web = process.argv[3] || "kintsugi-web";
const work = mkdtempSync(join(tmpdir(), "kintsugi-web-login-"));
mkdirSync(join(work, "run"), { mode: 0o700 });
writeFileSync(join(work, "hello.pz"), 'console.log("hi");\n');
const env = { ...process.env, XDG_DATA_HOME: join(work, "share"), XDG_RUNTIME_DIR: join(work, "run"), NO_COLOR: "1" };
let passed = 0, failed = 0;
const check = (cond, what) => { if (cond) passed++; else { failed++; console.log(`FAIL: ${what}`); } };
const servers = [];
const finish = () => { for (const s of servers) s.kill(); rmSync(work, { recursive: true, force: true }); console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); };
setTimeout(() => { check(false, "timeout"); finish(); }, 40000);

async function start() {
    const child = spawn(web, [join(work, "hello.pz"), "--port", "0", "--apps", "--kintsugictl", cli], { env, stdio: ["ignore", "pipe", "inherit"] });
    servers.push(child);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    for (let i = 0; i < 500 && !out.includes("Ctrl+C"); i++) await new Promise((r) => setTimeout(r, 20));
    const [, port, key] = /127\.0\.0\.1:(\d+)\S*\?key=([\w-]+)/.exec(out), origin = `http://127.0.0.1:${port}`;
    const ask = (method, path, headers = {}, body) => new Promise((resolve, reject) => request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
        let text = ""; res.on("data", (d) => { text += d; }).on("end", () => resolve({ status: res.statusCode, body: text, to: res.headers.location, set: res.headers["set-cookie"]?.[0] ?? "", cookie: res.headers["set-cookie"]?.[0].split(";")[0], referrer: res.headers["referrer-policy"] }));
    }).on("error", reject).end(body));
    const form = (path, fields, headers = {}) => {
        const body = typeof fields === "string" ? fields : new URLSearchParams(fields).toString();
        return ask("POST", path, { Origin: origin, "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body), ...headers }, body);
    };
    return { out, port, key, origin, ask, form };
}

try {
    const s = await start(), page = { Accept: "text/html,*/*" };
    check(s.out.includes("kintsugictl web user add"), "it says how to have an account");
    // Sin cuentas: ni entrar ni crear una sin el enlace.
    const closed = await s.ask("GET", "/hello", page);
    check(closed.status === 403 && closed.body.includes("kintsugictl web link") && !closed.body.includes("<form"), "without accounts there is nothing to fill in");
    check((await s.form("/_login", { name: "ana", password: "long password" })).status === 403, "nobody logs in without accounts");
    check((await s.form("/_account", { name: "eve", password: "long password" })).status === 403 && (await s.ask("GET", "/_account")).status === 403, "nor makes one without the link");
    // Un programa entra con el enlace como siempre; a una persona se le propone elegir.
    check((await s.ask("GET", `/hello?key=${s.key}`)).to === "/hello", "a program goes where it asked");
    const first = await s.ask("GET", `/hello?key=${s.key}`, page), me = first.cookie;
    check(first.status === 303 && first.to === "/_account?to=%2Fhello", `the first time, choose a name and a password: ${first.to}`);
    const choose = await s.ask("GET", first.to, { Cookie: me });
    check(choose.status === 200 && choose.body.includes("Create your account") && choose.body.includes('name="to" value="/hello"') && choose.body.includes('<a href="/hello">Not now') && choose.referrer === "same-origin", "the page to choose them");
    const short = await s.form("/_account", { name: "<b>", password: "x" }, { Cookie: me });
    check(short.status === 400 && short.body.includes("A name has from") && !short.body.includes('value="<b>"'), "a wrong name, with why and escaped");
    check((await s.form("/_account", { name: "ana", password: "short" }, { Cookie: me })).body.includes("from 8 to 200"), "a short password");
    check((await s.form("/_account", { name: "ana", password: "long password" }, { Cookie: me, Origin: "http://evil.example" })).status === 403, "not from another page");
    const secret = "contraseña & más=+% ";
    const made = await s.form("/_account", { name: "Ana", password: secret, to: "/hello" }, { Cookie: me });
    check(made.status === 303 && made.to === "/hello", `the account: ${made.status} ${made.body}`);
    const users = readFileSync(join(work, "share/kintsugi/accounts/kintsugi-web/users.json"), "utf8");
    check(users.includes('"ana"') && !users.includes("contra"), "only its hash is kept");
    check((await s.form("/_account", { name: "eve", password: "long password" }, { Cookie: me })).status === 403, "the page makes only the first one");
    check((await s.ask("GET", `/hello?key=${s.key}`, page)).to === "/hello", "with an account, the link goes straight in");

    // Entrar.
    const door = await s.ask("GET", "/hello?a=1", page);
    check(door.status === 403 && door.body.includes('action="/_login"') && door.body.includes('value="/hello?a=1"') && !door.body.includes("ana"), "without a session: the form, and it does not say who has an account");
    check((await s.ask("GET", "/hello?key=wrong", page)).body.includes('name="to" value="/"'), "a wrong key is not repeated");
    const wrong = await s.form("/_login", { name: "ana", password: "nope", to: "/hello" });
    const nobody = await s.form("/_login", { name: "eva", password: "nope", to: "/hello" });
    check(wrong.status === 403 && !wrong.cookie && wrong.body.includes("Wrong name or password") && nobody.body === wrong.body.replace('value="ana"', 'value="eva"'), "a wrong password and a name that is not there look the same");
    const good = await s.form("/_login", { name: "ana", password: secret, to: "/hello?a=1" });
    check(good.status === 303 && good.to === "/hello?a=1" && /; Path=\/; HttpOnly; SameSite=Strict$/.test(good.set), `in: ${good.status} ${good.set}`);
    check((await s.ask("GET", "/hello", { Cookie: good.cookie })).status === 200 && good.cookie !== me, "its session opens the pages");
    for (const to of ["//evil.example", "/\\evil.example", "https://evil.example", "/a\tb", "", "/_login", "/_account"]) {
        check((await s.form("/_login", { name: "ana", password: secret, to })).to === "/", `it does not lead to ${JSON.stringify(to)}`);
    }
    // Peticiones que no son el formulario de aquí.
    const body = { name: "ana", password: secret };
    for (const [what, headers] of [["another page", { Origin: "http://evil.example" }], ["an unknown page", { Origin: "null" }], ["the same name and more", { Origin: `${s.origin}0` }], ["other type", { "Content-Type": "text/plain" }], ["a program", { "x-kintsugi-http": "1" }]]) {
        const r = await s.form("/_login", body, headers);
        check(r.status === 403 && !r.cookie, `not from ${what}`);
    }
    for (const bad of ["name=%&password=x", "name=ana%0Aeva&password=x", "name=ana&password=a%0D%0Ab"]) check((await s.form("/_login", bad)).status === 400, `bad form: ${bad}`);
    check((await s.form("/_login", `name=${"a".repeat(9000)}`)).status === 413 && (await s.ask("PUT", "/_login")).status === 405, "nor a huge one, nor another method");
    // Salir: solo esta sesión.
    check((await s.ask("GET", "/_account", { Cookie: good.cookie })).body.includes("Log out"), "the account page");
    check((await s.form("/_account", { do: "out" }, { Cookie: good.cookie, Origin: "http://evil.example" })).status === 403, "another page cannot log it out");
    const out = await s.form("/_account", { do: "out" }, { Cookie: good.cookie });
    check(out.status === 303 && out.to === "/_login" && /=; .*Max-Age=0/.test(out.set), "out");
    check((await s.ask("GET", "/hello", { Cookie: good.cookie })).status === 403 && (await s.ask("GET", "/hello", { Cookie: me })).status === 200, "it is closed, and the others are not");
    check((await s.ask("GET", "/_login")).status === 200 && (await s.ask("GET", "/_login", { Cookie: me })).to === "/", "the page to log in");
    // Demasiados fallos, también a la vez.
    const tries = await Promise.all(Array.from({ length: 9 }, () => s.form("/_login", { name: "ana", password: "nope" })));
    check(tries.filter((r) => r.status === 403).length === 5 && tries.filter((r) => r.status === 429).length === 4, `five tries: ${tries.map((r) => r.status)}`);
    check((await s.form("/_login", body)).status === 429 && (await s.ask("GET", `/hello?key=${s.key}`)).status === 303, "then nobody, not even with the password; the link still opens");

    // Otro servidor: la misma cuenta. Un navegador sin las apps no puede hacerse una que las tenga.
    const user = (...a) => spawnSync(cli, [fileURLToPath(new URL("../../serve/user.pz", import.meta.url)), "--", ...a], { env, encoding: "utf8" });
    const o = await start();
    check(o.out.includes("with your name and password") && (await o.form("/_login", body)).status === 303, "the same account in another server");
    check(user("remove", "ana").status === 0 && (await o.form("/_login", body)).status === 403, "removed: it no longer opens");
    const { url, token } = JSON.parse(readFileSync(join(work, `run/kintsugi-web/${o.port}.json`), "utf8"));
    const low = (await o.ask("GET", `/?key=${o.key}`)).cookie, auth = { Authorization: `Bearer ${token}` };
    const { sessions } = await (await fetch(url, { headers: auth })).json();
    await fetch(`${url}/allow/${sessions.at(-1).id}/apps/off`, { method: "POST", headers: auth });
    check((await o.form("/_account", { name: "eve", password: "long password" }, { Cookie: low })).status === 403 && user("list").stdout === "", "a browser without the apps cannot make an account that has them");
} catch (e) {
    check(false, e.stack);
}
finish();
