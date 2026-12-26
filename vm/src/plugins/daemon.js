// Plugin daemon (kit/vm/plugins/daemon.c) para la VM web: el estado global y
// los módulos del demonio a través de kintsugi-gateway (WebSocket), con los
// permisos de un token remoto (kintsugictl remote add). Diseño:
// gateway/README.md.
//
//   daemon.connect("wss://casa:7443/", "TOKEN");   // true si el demonio lo acepta
//   var luz = daemon.read("home.light");
//   daemon.write("home.light", "on");
//   var nuevo = daemon.wait("home.light", 30);      // hasta que cambie (o null)
//
// Sin conectar se porta como el de C sin demonio: avisa una vez y cada
// llamada da null (false, [] según la función).
//
// En el nivel superior y en manejadores de eventos las llamadas esperan la
// respuesta (esperas automáticas, sin await). Dentro de código llamado desde
// JavaScript que no puede esperar (la vista de Trama) read y module_get dan
// lo último que se leyó y, cuando llega el valor nuevo, la vista se rehace.

import { KDict, Waiter, toPlain, toValue } from "../values.js";

const ESPERA_MAX_S = 300;
const PLAZO_MS = 15000;        // una respuesta del demonio
const LATIDO_MS = 240000;      // hello cada 4 min (la pasarela cierra a los 10 sin mensajes)

/** Una conexión con la pasarela: el token y luego líneas, en orden. */
export class DaemonConnection {
    constructor(url, token, WebSocketImpl) {
        this.url = url;
        this.token = token;
        this.WebSocket = WebSocketImpl;
        this.pending = [];      // {resolve, reject, timer}, en el orden de las órdenes
        this.socket = null;
        this.open = false;
        this.info = null;       // la respuesta a remote (nombre, permisos, caducidad)
        this.closeReason = "";
    }

    /** Abre la conexión y manda el token. Devuelve la respuesta del demonio. */
    connect() {
        return new Promise((resolve, reject) => {
            let ws;
            try {
                ws = new this.WebSocket(this.url);
            } catch (e) {
                reject(new Error(`could not connect to ${this.url}: ${e.message}`));
                return;
            }
            this.socket = ws;
            const first = { resolve, reject, timer: null };
            ws.onopen = () => {
                first.timer = setTimeout(() => this.fail("the gateway did not answer"), PLAZO_MS);
                this.pending.push(first);
                ws.send(this.token);
            };
            ws.onmessage = (event) => this.message(event.data);
            ws.onerror = () => {
                if (!this.open && !this.pending.includes(first)) reject(new Error(`could not connect to ${this.url}`));
            };
            ws.onclose = (event) => {
                this.closeReason = event.reason || "";
                const was = this.open || this.pending.length > 0;
                this.open = false;
                this.fail(this.closeReason ? `the connection closed: ${this.closeReason}` : "the connection closed");
                if (!was) reject(new Error(`could not connect to ${this.url}`));
                this.onClose?.(this.closeReason);
            };
        }).then((reply) => {
            if (reply.ok) {
                this.open = true;
                this.info = reply;
                this.heartbeat = setInterval(() => { if (this.open) this.request("hello").catch(() => {}); }, LATIDO_MS);
                this.heartbeat.unref?.();
            } else {
                this.close();
            }
            return reply;
        });
    }

    message(data) {
        const p = this.pending.shift();
        if (!p) return;   // nada pendiente: la pasarela no manda nada por su cuenta
        clearTimeout(p.timer);
        let reply;
        try {
            reply = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        } catch {
            p.reject(new Error("the daemon sent something that is not JSON"));
            return;
        }
        p.resolve(reply);
    }

    fail(reason) {
        const all = this.pending;
        this.pending = [];
        for (const p of all) {
            clearTimeout(p.timer);
            p.reject(new Error(reason));
        }
    }

    /** Manda una orden; la promesa se cumple con la respuesta (objeto JSON). */
    request(line, timeoutMs = PLAZO_MS) {
        if (!this.open) return Promise.reject(new Error("not connected"));
        return new Promise((resolve, reject) => {
            const p = { resolve, reject, timer: null };
            p.timer = setTimeout(() => {
                // Sin respuesta: las siguientes se desordenarían; se cierra.
                this.fail("the daemon did not answer in time");
                this.close();
            }, timeoutMs);
            p.timer.unref?.();
            this.pending.push(p);
            this.socket.send(line);
        });
    }

    close() {
        clearInterval(this.heartbeat);
        this.open = false;
        try { this.socket?.close(1000); } catch { /* ya cerrado */ }
    }
}

const isKey = (k) => typeof k === "string" && k.length > 0 && !/[\s]/.test(k);
const isWord = (k) => typeof k === "string" && k.length > 0 && k.length < 64 && !/[\s]/.test(k);

/**
 * El plugin. options (o vm.host.daemon): {url, token, WebSocket} para
 * conectarse solo, sin daemon.connect en el script.
 */
export function createDaemonPlugin(options = {}) {
    return {
        name: "daemon",
        functions: (vm) => {
            const host = { ...(vm.host?.daemon || {}), ...options };
            const WebSocketImpl = host.WebSocket || vm.host?.WebSocket || globalThis.WebSocket;
            let conn = null;
            let connecting = null;
            let warned = false;
            const cache = new Map();         // clave o "módulo.nombre" -> último valor

            const warn = (fn) => {
                if (warned) return;
                warned = true;
                const label = fn.includes(".") ? fn : `daemon.${fn}`;   // módulos: modulo.nombre
                vm.write(`⚠️  ${label}: not connected to the daemon; daemon calls give null ` +
                         `(use daemon.connect(url, token) with a token from kintsugictl remote add)\n`);
            };
            const error = (fn, msg) => vm.log("ERROR", `${fn.includes(".") ? fn : `daemon.${fn}`}: ${msg}`);

            const doConnect = (url, token) => {
                if (host.off) {
                    error("connect", "WebSockets are off in this page");
                    return Promise.resolve(false);
                }
                if (!WebSocketImpl) {
                    error("connect", "this platform has no WebSocket");
                    return Promise.resolve(false);
                }
                conn?.close();
                const c = new DaemonConnection(url, token, WebSocketImpl);
                conn = c;
                c.onClose = (reason) => {
                    if (conn === c && reason) vm.log("WARN", `daemon: the connection closed: ${reason}`);
                };
                connecting = c.connect().then((reply) => {
                    if (conn !== c) return false;
                    if (!reply.ok) {
                        error("connect", reply.error || "the daemon refused the token");
                        conn = null;
                        return false;
                    }
                    return true;
                }, (e) => {
                    if (conn === c) conn = null;
                    error("connect", e.message);
                    return false;
                }).finally(() => { connecting = null; });
                return connecting;
            };

            // Conecta solo si el anfitrión dio url y token.
            const ready = () => {
                if (conn?.open) return Promise.resolve(true);
                if (connecting) return connecting;
                if (host.url && host.token && !conn) return doConnect(host.url, host.token);
                return Promise.resolve(false);
            };
            const connectedNow = () => !!conn?.open || !!connecting || !!(host.url && host.token && !conn);

            /** Una orden; da la respuesta si ok, o null (y lo dice). */
            const ask = async (fn, line, timeoutMs) => {
                if (!(await ready())) { warn(fn); return null; }
                try {
                    const r = await conn.request(line, timeoutMs);
                    if (!r.ok) { error(fn, r.error || "daemon error"); return null; }
                    return r;
                } catch (e) {
                    error(fn, e.message);
                    return null;
                }
            };

            // Espera automática en el nivel superior; dentro de código que no
            // puede esperar, el último valor conocido (y rehacer al llegar).
            const value = (fn, cacheKey, promise) => {
                if (vm.nested === 0) return new Waiter(promise, { auto: true, label: `daemon.${fn}` });
                // Se compara con lo que se le da ahora a la vista: la caché ya
                // tendrá el valor nuevo cuando la promesa termine.
                const known = cache.get(cacheKey) ?? null;
                const before = JSON.stringify(toPlain(known));
                promise.then((v) => {
                    cache.set(cacheKey, v);
                    if (JSON.stringify(toPlain(v)) !== before) vm.touch();
                });
                return known;
            };
            const later = (fn, promise) => new Waiter(promise, { auto: true, label: `daemon.${fn}` });

            const read = (key) => ask("read", `read ${key}`).then((r) => {
                const v = r ? toValue(r.value) : null;
                cache.set(key, v);
                return v;
            });

            // wait ocupa la conexión hasta que vence: va por otra.
            const wait = async (key, seconds) => {
                const r = await ask("wait", `read ${key}`);
                if (!r) return null;
                const c = new DaemonConnection(conn.url, conn.token, WebSocketImpl);
                try {
                    const hello = await c.connect();
                    if (!hello.ok) { error("wait", hello.error || "refused"); return null; }
                    const w = await c.request(`wait ${key} ${r.key_version ?? 0} ${seconds}`, (seconds + 10) * 1000);
                    if (!w.ok) { error("wait", w.error || "daemon error"); return null; }
                    if (!w.changed) return null;
                    const v = toValue(w.value);
                    cache.set(key, v);
                    vm.touch();
                    return v;
                } catch (e) {
                    error("wait", e.message);
                    return null;
                } finally {
                    c.close();
                }
            };

            const modules = () => ask("modules", "modules").then((r) => (r ? toValue(r.modules) : []));

            // Los que ejecuta el servidor de la página (host.modules: nombre -> dirección;
            // KintsugiWed/modules): sin demonio ni token, con la sesión de la página.
            const pageModule = async (url, module, name, args) => {
                try {
                    const r = await (vm.host.fetch ?? fetch)(new URL(url, (vm.host.location ?? globalThis.location)?.href), { method: "POST",
                        headers: { "Content-Type": "application/json" }, body: JSON.stringify(args ? { name, args: toPlain(args) } : { name }) });
                    const got = r.ok ? JSON.parse(await r.text()) : { error: r.status === 403 ? "the session of this page ended" : `the server answered ${r.status}` };
                    if (got.error === undefined) return toValue(got.value ?? null);
                    error(`${module}.${name}`, got.error);
                } catch (e) {
                    error(`${module}.${name}`, `the server does not answer (${e.message})`);
                }
                return null;
            };
            const onPage = (module) => (Object.hasOwn(host.modules ?? {}, module) ? host.modules[module] : null);

            // Variables de módulos de página que el programa ha leído ("módulo.nombre").
            // Tras una llamada se vuelven a pedir y solo se redibuja si alguna cambió:
            // la vista las dibuja con el valor guardado (value) y no se enteraría.
            const pageVars = new Set();
            let refreshing = false, again = false;
            const refreshPageVars = async () => {
                if (refreshing) { again = true; return; }   // una ronda más al acabar esta
                refreshing = true;
                try {
                    do {
                        again = false;
                        let changed = false;
                        await Promise.all([...pageVars].map(async (key) => {
                            const dot = key.indexOf("."), module = key.slice(0, dot), name = key.slice(dot + 1);
                            if (!onPage(module)) return;
                            const before = JSON.stringify(toPlain(cache.get(key) ?? null));
                            const v = await pageModule(onPage(module), module, name, null);
                            cache.set(key, v);
                            if (JSON.stringify(toPlain(v)) !== before) changed = true;
                        }));
                        if (changed) vm.touch();
                    } while (again);   // (en el mismo paso que refreshing = false: no se pierde ninguna)
                } finally {
                    refreshing = false;
                }
            };

            const moduleUse = async (module, name, call, args) => {
                if (onPage(module)) {
                    const v = await pageModule(onPage(module), module, name, call ? args : null);
                    if (!call) { cache.set(`${module}.${name}`, v); pageVars.add(`${module}.${name}`); }
                    else if (pageVars.size) refreshPageVars();   // la función pudo cambiar las variables
                    return v;
                }
                const line = call ? `module_call ${module} ${name} ${JSON.stringify(toPlain(args))}`
                                  : `module_get ${module} ${name}`;
                const r = await ask(`${module}.${name}`, line, call ? 30000 : PLAZO_MS);
                if (!r) return null;
                const v = toValue(r.value);
                if (!call) cache.set(`${module}.${name}`, v);
                else vm.touch();   // la función pudo cambiar los datos del módulo
                return v;
            };

            const fns = {
                connect: (ctx, args) => {
                    const [url, token] = args;
                    if (typeof url !== "string" || !/^wss?:\/\//.test(url)) {
                        error("connect", "the first argument must be the gateway address (wss://HOST:PORT/)");
                        return false;
                    }
                    if (typeof token !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(token)) {
                        error("connect", "the second argument must be the remote token (kintsugictl remote add)");
                        return false;
                    }
                    warned = false;
                    return later("connect", doConnect(url, token));
                },
                connected: () => !!conn?.open,
                close: () => { conn?.close(); conn = null; return null; },
                info: () => (conn?.open && conn.info ? toValue({ name: conn.info.remote, expires: conn.info.expires,
                                                                 permissions: conn.info.permissions }) : null),
                read: (ctx, args) => {
                    const key = args[0];
                    if (!isKey(key)) { error("read", "the first argument must be the key (a string)"); return null; }
                    if (!connectedNow()) { warn("read"); return null; }
                    return value("read", key, read(key));
                },
                write: (ctx, args) => {
                    const key = args[0];
                    if (!isKey(key)) { error("write", "the first argument must be the key (a string)"); return false; }
                    if (!connectedNow()) { warn("write"); return false; }
                    const v = args[1] ?? null;
                    return later("write", ask("write", `write ${key} ${JSON.stringify(toPlain(v))}`).then((r) => {
                        if (r) { cache.set(key, v); vm.touch(); }
                        return !!r;
                    }));
                },
                delete: (ctx, args) => {
                    const key = args[0];
                    if (!isKey(key)) { error("delete", "the first argument must be the key (a string)"); return false; }
                    if (!connectedNow()) { warn("delete"); return false; }
                    return later("delete", ask("delete", `delete ${key}`).then((r) => {
                        if (r) { cache.delete(key); vm.touch(); }
                        return !!r;
                    }));
                },
                wait: (ctx, args) => {
                    const key = args[0];
                    if (!isKey(key)) { error("wait", "the first argument must be the key (a string)"); return null; }
                    if (!connectedNow()) { warn("wait"); return null; }
                    let s = typeof args[1] === "number" ? Math.trunc(args[1]) : 30;
                    s = Math.max(0, Math.min(ESPERA_MAX_S, s));
                    return later("wait", wait(key, s));
                },
                modules: () => {
                    if (!connectedNow()) { warn("modules"); return []; }
                    return value("modules", "\u0000modules", modules());
                },
                module_exists: (ctx, args) => {
                    if (typeof args[0] !== "string") { error("module_exists", "the argument must be the module name"); return false; }
                    if (!connectedNow()) { warn("module_exists"); return false; }
                    return later("module_exists", modules().then((list) =>
                        Array.isArray(list) && list.some((m) => m instanceof KDict && m.get("name") === args[0])));
                },
                // Los genera !# connect al compilar (modulo.variable, modulo.funcion(...)).
                _get: (ctx, args) => {
                    const [module, name] = args;
                    if (!isWord(module) || !isWord(name)) { error("module_get", "module and variable must be names"); return null; }
                    if (!onPage(module) && !connectedNow()) { warn(`${module}.${name}`); return null; }
                    return value(`${module}.${name}`, `${module}.${name}`, moduleUse(module, name, false));
                },
                _call: (ctx, args) => {
                    const [module, name, ...rest] = args;
                    if (!isWord(module) || !isWord(name)) { error("module_call", "module and function must be names"); return null; }
                    if (!onPage(module) && !connectedNow()) { warn(`${module}.${name}`); return null; }
                    if (vm.nested > 0) {
                        error(`${module}.${name}`, "a module function cannot be called here (call it from an event handler)");
                        return null;
                    }
                    return later(`${module}.${name}`, moduleUse(module, name, true, rest));
                },
            };
            // Lo que en C solo tiene un script local o instalado.
            fns.namespace = () => null;   // una conexión remota no tiene espacio propio
            fns.scripts = () => { error("scripts", "not available to remote connections"); return null; };
            // Alias en español, como en C.
            Object.assign(fns, { conectar: fns.connect, leer: fns.read, escribir: fns.write, borrar: fns.delete,
                                 esperar: fns.wait, scripts: fns.scripts, espacio: fns.namespace,
                                 conectado: fns.connected, modulos: fns.modules, modulo_existe: fns.module_exists });
            return fns;
        },
    };
}

export default createDaemonPlugin();
