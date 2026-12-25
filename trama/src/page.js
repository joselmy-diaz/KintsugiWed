// Una página con un programa: carga su .kbc y lo ejecuta en el <body>. La usan
// index.html (todo en la dirección) y bin/kintsugi-web.js (direcciones cortas).

import { VM, KbcError } from "../../vm/src/index.js";
import trama from "./index.js";
import terminal from "../../terminal/src/index.js";
import web from "../../site/src/web.js";

const CSS = "position:fixed;left:8px;bottom:8px;max-width:60vw;max-height:30vh;overflow:auto;margin:0;padding:6px 10px;" +
    "border-radius:6px;background:rgba(0,0,0,.6);color:#eee;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;z-index:100;display:none";

/** Escribe en la caja de abajo a la izquierda (la salida del programa y los errores). */
export function show(text) {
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

/** kbc: su dirección; daemon: {url, token} y terminal: {url}, si los hay; args: los primeros de args();
 *  themes: los del sitio; answers: lo que ya pidió el servidor. ?theme= y ?arg= salen de la barra. */
export async function start({ kbc, args = [], daemon, terminal: shell, themes, answers }) {
    const params = new URLSearchParams(location.search);
    const base = new URL(kbc, location.href), theme = siteTheme(themes);
    const vm = new VM({
        write: show,
        log: (level, text) => { console[level === "ERROR" ? "error" : "warn"](text); show(`[${level}] ${text}\n`); },
        plugins: { trama, terminal, web },
        host: {
            mount: document.body,
            args: [...args, ...params.getAll("arg")],
            theme: params.get("theme") || theme.current(),
            watchTheme: params.get("theme") ? undefined : theme.watch,
            scheme: theme.scheme,
            fetch: fetchWith(answers),
            // Imágenes, videos y open_file: relativos al .kbc.
            url: (src) => { const u = new URL(src, base); return u.origin === location.origin ? u.pathname + u.search : u.href; },
            readFile: (path) => fetch(new URL(path, base)).then((r) => (r.ok ? r.text() : null)),
            daemon,           // daemon.read... se conectan solos (sin daemon.connect en el script)
            terminal: shell,  // una shell de la máquina del servidor (terminal/README.md)
        },
    });
    try {
        const response = await fetch(base);
        if (!response.ok) throw new Error(`${kbc}: ${response.status} ${response.statusText}`);
        // Las líneas para los errores (NOMBRE.kbc.map, si kintsugictl lo dejó).
        const map = await fetch(new URL(`${base.href}.map`)).then((r) => (r.ok ? r.text() : null), () => null);
        const code = await response.arrayBuffer();
        // Un juego: Karakuri solo se carga si el programa lo nombra.
        if (new TextDecoder("latin1").decode(code).includes("karakuri")) vm.plugins.karakuri = (await import("../../karakuri/src/index.js")).default;
        vm.load(code, { debugMap: map });
        await vm.run();
    } catch (e) {
        show(`${e instanceof KbcError ? "" : "error: "}${e.message}\n`);
    }
}
