// Una página con un programa: carga su .kbc y lo ejecuta en el <body>. La usa kintsugi-web.

import { VM } from "../../vm/src/vm.js";
import { KbcError } from "../../vm/src/kbc.js";
import { optionalPlugins, pluginsNamed } from "../../vm/src/plugins/core.js";
import trama from "./index.js";
import { Recent } from "./recent.js";

// Lo que no hace falta siempre: se baja solo si el programa lo nombra (pluginsNamed).
const OPTIONAL = {
    ...optionalPlugins,
    terminal: () => import("../../terminal/src/index.js"),
    web: () => import("../../site/src/web.js"),
    karakuri: () => import("../../karakuri/src/index.js"),
};

const CSS = "position:fixed;left:8px;bottom:8px;max-width:60vw;max-height:30vh;overflow:auto;margin:0;padding:6px 10px;" +
    "border-radius:6px;background:rgba(0,0,0,.6);color:#eee;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;z-index:100;display:none";

/** Escribe en la caja de abajo a la izquierda (la salida del programa y los errores). */
function show(text) {
    let output = document.getElementById("kintsugi-output");
    if (!output) {
        output = document.createElement("pre");
        output.id = "kintsugi-output";
        output.style.cssText = CSS;
        document.body.append(output);
    }
    output.style.display = "block";
    output.textContent += text;
}

/** El tema del sitio: themes es {all} o {light, dark}. El elegido con web.theme se guarda en una cookie, que también lee el servidor. */
function siteTheme(themes) {
    const dark = matchMedia("(prefers-color-scheme: dark)"), watchers = new Set();
    let chosen = /(?:^|; )kintsugi-theme=(light|dark)/.exec(document.cookie)?.[1] ?? null;
    const scheme = () => chosen ?? (dark.matches ? "dark" : "light");
    const current = () => themes?.all ?? themes?.[scheme()];
    const changed = () => { for (const f of watchers) f(current()); };
    dark.addEventListener("change", () => { if (!chosen) changed(); });
    return {
        current,
        watch: (f) => { watchers.add(f); return () => watchers.delete(f); },
        scheme: (name) => {
            if (!themes || themes.all) return null;
            if (name !== null) {
                const before = scheme();
                chosen = name === "auto" ? null : name;
                document.cookie = `kintsugi-theme=${chosen ?? ""}; Path=/; SameSite=Lax; Max-Age=${chosen ? 31536000 : 0}`;
                if (scheme() !== before) changed();
            }
            return scheme();
        },
    };
}

/** fetch, con lo que el servidor ya pidió para el primer HTML: cada respuesta, una vez. */
function fetchWith(answers) {
    const left = new Map(Object.entries(answers ?? {}));
    return (to, options) => {
        const key = to.pathname + to.search, had = to.origin === location.origin && options.method === "GET" && !Object.keys(options.headers).length ? left.get(key) : null;
        if (!had) return fetch(to, options);
        left.delete(key);
        return Promise.resolve({ ...had, url: to.href, ok: had.status >= 200 && had.status < 300, headers: Object.entries(had.headers), text: async () => had.body });
    };
}

/** kbc: su dirección; modules: {nombre: dirección}, los que ejecuta el servidor; args: los primeros de args();
 *  themes: los del sitio; answers: lo que ya pidió el servidor; version: la de la app instalada, para no volver a preguntar por sus imágenes; lines: si hay un .map con las líneas; ahead: bajar también lo que no usa este programa pero sí otros (la portada). routes: {base, others}, si sus rutas son direcciones de verdad (routes.js); titled: el título ya es el de esta ruta. ?theme= y ?arg= salen de la barra. */
export async function start({ kbc, args = [], modules, themes, answers, version, routes = null, titled = false, lines = true, ahead = false }) {
    const params = new URLSearchParams(location.search);
    const base = new URL(kbc, location.href), theme = siteTheme(themes);
    const urls = new Recent(1024);   // la de cada icono se pregunta en cada dibujo
    const url = (src) => { const u = new URL(src, base); return u.origin === location.origin ? u.pathname + u.search : u.href; };
    // Una imagen que ya se vio se queda en memoria: si su elemento se quita y se vuelve a
    // crear (cambiar de vista), sale ya pintada y no en blanco hasta releerla del disco.
    // Los dibujos (.svg, los iconos) se piden enseguida; una foto, solo cuando se va a ver
    // (loading="lazy", render.js), y se guarda al llegar.
    const images = new Recent(256);
    const found = (src) => {
        const plain = url(src), image = /\.(svg|png|webp|jpe?g|gif)$/i.test(plain);
        const at = urls.set(src, image && version && plain.startsWith(new URL(".", base).pathname) ? `${plain}?v=${version}` : plain);
        if (/\.svg$/i.test(plain) && !images.get(at)) keep(at);
        return at;
    };
    const keep = (at) => images.set(at, Object.assign(new Image(), { src: at }));
    document.addEventListener("load", ({ target }) => {
        if (target instanceof HTMLImageElement && target.loading === "lazy" && !images.get(target.getAttribute("src"))) keep(target.getAttribute("src"));
    }, true);
    const vm = new VM({
        write: show,
        log: (level, text) => { console[level === "ERROR" ? "error" : "warn"](text); show(`[${level}] ${text}\n`); },
        plugins: { trama },
        host: {
            mount: document.body,
            routes,
            titled,
            args: [...args, ...params.getAll("arg")],
            theme: params.get("theme") || theme.current(),
            watchTheme: params.get("theme") ? undefined : theme.watch,
            scheme: theme.scheme,
            fetch: fetchWith(answers),
            // Imágenes, videos y open_file: relativos al .kbc.
            url: (src) => urls.get(src) ?? (src.length > 1024 ? url(src) : found(src)),
            readFile: (path) => fetch(new URL(path, base)).then((r) => (r.ok ? r.text() : null)),
            daemon: { off: true, modules },   // sin WebSocket: solo los módulos, que van por HTTP
        },
    });
    try {
        // El programa y, a la vez, las líneas para los errores (NOMBRE.kbc.map, si kintsugictl lo dejó).
        const [response, map] = await Promise.all([fetch(base),
            lines ? fetch(new URL(`${base.pathname}.map`, base)).then((r) => (r.ok ? r.text() : null), () => null) : null]);
        if (!response.ok) throw new Error(`${kbc}: ${response.status} ${response.statusText}`);
        const code = await response.arrayBuffer();
        Object.assign(vm.plugins, await pluginsNamed(code, OPTIONAL));
        vm.load(code, { debugMap: map });
        if (ahead) (globalThis.requestIdleCallback ?? setTimeout)(() => { for (const load of Object.values(OPTIONAL)) load().catch(() => {}); });
        await vm.run();
    } catch (e) {
        show(`${e instanceof KbcError ? "" : "error: "}${e.message}\n`);
    }
}
