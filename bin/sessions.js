// Quién entra en kintsugi-web.js: una sesión por navegador (la cookie), y el
// enlace con la clave, que las abre. Se ven y se cierran desde Kintsugi Settings
// («Web sessions») por el control: una dirección más, /_control, que pide un
// secreto escrito en $XDG_RUNTIME_DIR/kintsugi-web/PUERTO.json, un archivo que
// solo puede leer tu usuario. Una página no lo tiene: con la cookie no se entra.
//
//   GET  /_control              {port, link, link_expires, terminal, apps, daemon, sessions}
//   POST /_control/close/ID     cierra una sesión, con sus terminales y apps
//   POST /_control/close-all    todas, y el enlace de antes deja de valer
//   POST /_control/link         un enlace nuevo; las sesiones abiertas siguen
//   POST /_control/allow/ID/QUÉ/on|off   lo que puede esa sesión: terminal, apps o
//                               daemon. Con ID «new», lo de las que se abran después
//   POST /_control/stop         para el servidor
//
// Quitar un permiso corta lo que tenga abierto de eso. La sesión con «apps» usa
// tus programas como tú: desde Settings se lo podría devolver.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const MAX_SESSIONS = 32;   // al llegar, se cierra la que lleva más sin usarse
const secret = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Las sesiones duran `lasts` ms (Infinity: hasta que se para el servidor).
 *  `gives`: lo que da este servidor, {terminal, apps, daemon}; no se puede dar más. */
export function sessionStore(lasts, gives) {
    const fresh = { ...gives };   // lo de las sesiones nuevas
    const sessions = new Map();   // id -> {id, token, agent, created, seen, expires, sockets}
    let key, keyExpires;
    const newKey = () => { key = secret(16); keyExpires = Date.now() + lasts; };
    newKey();
    const close = (id) => {
        const s = sessions.get(id);
        if (!s) return false;
        sessions.delete(id);
        for (const socket of s.sockets.keys()) socket.destroy();
        return true;
    };
    const prune = () => { for (const s of sessions.values()) if (Date.now() >= s.expires) close(s.id); };
    return {
        key: () => key,
        keyExpires: () => keyExpires,
        newKey,
        opens: (given) => same(given, key) && Date.now() < keyExpires,
        /** Una sesión nueva; `token` es lo que va en la cookie. */
        create(agent = "") {
            prune();
            if (sessions.size >= MAX_SESSIONS) close([...sessions.values()].sort((a, b) => a.seen - b.seen)[0].id);
            const now = Date.now(), s = { id: randomBytes(6).toString("hex"), token: secret(), agent: String(agent).slice(0, 300), created: now, seen: now, expires: now + lasts, allow: { ...fresh }, sockets: new Map() };
            sessions.set(s.id, s);
            return s;
        },
        find(token) {
            prune();
            const found = [...sessions.values()].find((s) => same(token, s.token)) ?? null;
            if (found) found.seen = Date.now();
            return found;
        },
        /** Lo que tiene abierto: al cerrar la sesión se corta. */
        track(session, socket, kind, what) {
            session.sockets.set(socket, { kind, what });
            socket.on("close", () => { session.sockets.delete(socket); session.seen = Date.now(); });
        },
        /** "" si pudo, o por qué no. */
        allow(id, kind, on) {
            const allow = id === "new" ? fresh : sessions.get(id)?.allow;
            if (!allow) return "that session is already closed";
            if (!Object.hasOwn(gives, kind)) return "unknown permission";
            if (on && !gives[kind]) return `this web server does not give ${kind}: start it with that option`;
            allow[kind] = on;
            if (!on && id !== "new") for (const [socket, open] of sessions.get(id).sockets) if (open.kind === kind) socket.destroy();
            return "";
        },
        fresh: () => ({ ...fresh }),
        close,
        closeAll() { newKey(); for (const id of [...sessions.keys()]) close(id); },
        list() {
            prune();
            return [...sessions.values()].map((s) => ({ id: s.id, browser: browserName(s.agent), created: seconds(s.created),
                seen: seconds(s.sockets.size ? Date.now() : s.seen), expires: seconds(s.expires), allow: { ...s.allow }, using: [...s.sockets.values()].map((open) => open.what) }));
        },
    };
}

export const seconds = (ms) => (Number.isFinite(ms) ? Math.floor(ms / 1000) : null);

/** "Firefox on Linux": para reconocerla; lo dice el propio navegador. */
export function browserName(agent) {
    const pick = (list) => list.find(([, re]) => re.test(agent))?.[0];
    const browser = pick([["Edge", /Edg/], ["Opera", /OPR\//], ["Firefox", /Firefox\//], ["Chrome", /Chrom(e|ium)\//], ["Safari", /Safari\//]]);
    const system = pick([["Android", /Android/], ["iPhone", /iPhone|iPad/], ["Windows", /Windows/], ["Mac", /Mac OS/], ["Linux", /Linux/]]);
    return `${browser ?? "Browser"}${system ? ` on ${system}` : ""}`;
}

/** El control: escribe su archivo al llamar a `publish(puerto)`. Sin
 *  XDG_RUNTIME_DIR (una carpeta solo tuya) no hay. */
export function control(store, facts, linkOf, stop) {
    const token = secret();
    let file = null;
    const state = () => ({ ...facts, link: linkOf(store.key()), link_expires: seconds(store.keyExpires()), new_sessions: store.fresh(), sessions: store.list() });
    return {
        publish(port) {
            const base = process.env.XDG_RUNTIME_DIR;
            if (!base || !isAbsolute(base)) return false;
            try {
                const dir = join(base, "kintsugi-web"), at = join(dir, `${port}.json`);
                mkdirSync(dir, { recursive: true, mode: 0o700 });
                if (statSync(dir).uid !== process.getuid()) return false;
                chmodSync(dir, 0o700);
                rmSync(at, { force: true });   // el de uno que no terminó bien
                writeFileSync(at, JSON.stringify({ pid: process.pid, port, url: `http://127.0.0.1:${port}/_control`, token }), { mode: 0o600, flag: "wx" });
                file = at;
                return true;
            } catch (e) {
                process.stderr.write(`kintsugi-web: Kintsugi Settings will not see the sessions: ${e.message}\n`);
                return false;
            }
        },
        remove() { if (file) rmSync(file, { force: true }); },
        /** {status, body} para una petición a /_control... */
        answer(req, path) {
            const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
            // Un navegador manda Origin en un POST: de una página, nunca.
            if (!given || req.headers.origin !== undefined || !same(given, token)) return { status: 403, body: { error: "forbidden" } };
            if (req.method === "GET" && path === "/_control") return { status: 200, body: state() };
            if (req.method !== "POST") return { status: 405, body: { error: "method not allowed" } };
            const one = /^\/_control\/close\/([0-9a-f]+)$/.exec(path)?.[1];
            if (one) return store.close(one) ? { status: 200, body: state() } : { status: 404, body: { error: "that session is already closed" } };
            const [, id, kind, value] = /^\/_control\/allow\/(new|[0-9a-f]+)\/(\w+)\/(on|off)$/.exec(path) ?? [];
            if (id) {
                const problem = store.allow(id, kind, value === "on");
                return problem ? { status: 409, body: { error: problem } } : { status: 200, body: state() };
            }
            if (path === "/_control/close-all") { store.closeAll(); return { status: 200, body: state() }; }
            if (path === "/_control/link") { store.newKey(); return { status: 200, body: state() }; }
            if (path === "/_control/stop") { setTimeout(stop, 100); return { status: 200, body: { stopping: true } }; }
            return { status: 404, body: { error: "unknown order" } };
        },
    };
}
