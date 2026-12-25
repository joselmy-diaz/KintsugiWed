// Ejecuta una página una vez, en el servidor, para dar su primer HTML (first.js).
// Un hilo por página: al acabar se tira, con lo que dejara a medias. El programa
// no tiene aquí nada de la máquina, y solo puede pedir (GET) la api de su sitio.

import { parentPort } from "node:worker_threads";
import { VM } from "../vm/src/index.js";
import trama from "../trama/src/index.js";
import { Theme } from "../trama/src/theme.js";
import { staticHtml } from "../trama/src/static.js";
import web from "./src/web.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

parentPort.once("message", async ({ kbc, args, themes, scheme, address, base }) => {
    let view = null, waiting = 0, asked = 0, follows = false, over = false;
    const answers = {}, pending = new Map();
    const finish = (result) => { if (!over) { over = true; parentPort.postMessage({ result }); } };
    const giveUp = (why) => finish({ why });
    const place = new URL(address);
    parentPort.on("message", ({ id, answer }) => { pending.get(id)(answer); pending.delete(id); });

    const ask = (to, options) => {
        if (to.origin !== place.origin || (options.method ?? "GET") !== "GET") {
            giveUp(`it asks for ${to.origin === place.origin ? options.method : to.origin} before it is in the browser`);
            return new Promise(() => {});
        }
        waiting++;
        return new Promise((resolve) => {
            pending.set(++asked, resolve);
            parentPort.postMessage({ id: asked, path: to.pathname + to.search, headers: options.headers });
        }).then((a) => {
            waiting--;
            if (!Object.keys(options.headers).length) answers[to.pathname + to.search] = a;
            return { ...a, url: to.href, ok: a.status >= 200 && a.status < 300, headers: Object.entries(a.headers), text: async () => a.body };
        });
    };
    const absent = (name) => ({ name, functions: () => new Proxy({}, { ownKeys: () => [], get: () => undefined }) });
    const list = themes.all !== undefined ? [["all", themes.all]] : scheme ? [[scheme, themes[scheme]]] : [["light", themes.light], ["dark", themes.dark]];
    try {
        const vm = new VM({
            write: () => {},
            log: (level, text) => { if (level === "ERROR") giveUp(text); },
            plugins: { trama, web, daemon: absent("daemon"), terminal: absent("terminal") },
            host: {
                mount: null, page: null, args, theme: list[0][1], location: place, fetch: ask,
                url: (src) => { const u = new URL(src, new URL(base, place)); return u.origin === place.origin ? u.pathname + u.search : u.href; },
                leave: () => giveUp("it goes to another page"),
                scheme: () => (themes.all !== undefined ? null : scheme ?? "light"),
                watchTheme: () => { follows = true; return () => {}; },
                onView: (v) => { view = v; },
            },
        });
        vm.load(kbc);
        vm.run().then(() => { if (!view) giveUp("it does not open a window"); }, (e) => giveUp(e.message));
        while (!view && !over) await sleep(1);
        // Lo que pidió al abrirse, si llega pronto, también entra.
        for (let i = 0; i < 100 && !over; i++) { await sleep(i ? 10 : 2); if (!waiting) break; }
        await sleep(2);
        if (over) return;
        const chosen = follows ? list.map(([name, spec]) => ({ scheme: list.length > 1 ? name : null, theme: Theme.from(spec) })) : [{ scheme: null, theme: view.theme }];
        const first = staticHtml(view.doc, { themes: chosen, url: view.url, value: (name) => view.bindValue(name) });
        finish(first ? { first, answers } : { why: "its styles do not go in a <style>" });
    } catch (e) {
        giveUp(e.message);
    }
});
