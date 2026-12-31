// Plugin `trama` para la VM web: las interfaces de Trama de un .pz en el
// navegador, con HTML y CSS.
//
//   import { VM } from "../../vm/src/index.js";
//   import trama from "./index.js";
//   const vm = new VM({ plugins: { trama }, host: { mount: document.body } });
//
// Funciones (las mismas que Trama/bindings/kintsugi/src/trama_plugin.c):
//   element, each, watch   igual que en C
//   window(App, opciones)  monta la vista en host.mount (por defecto
//                          document.body); devuelve una espera que termina
//                          al cerrar (exit() o frames)
//   screen(App, opciones)  igual, a pantalla completa
//   route, go, back,
//   forward, match         por dónde va el programa: lo que va tras # en la dirección
//   measure, replay        el tamaño de un texto / repetir las animaciones de un id
//   scroll                 mover un <scroll>: trama.scroll("id", "top" | "bottom" | píxeles)
//   mouse, copy            dónde está el ratón / un texto al portapapeles
//   markup, check          el documento como texto .trama / si es válido
//   parse, load, components  necesitan el parser de .trama: aún no
//
// Lo que da el anfitrión (new VM({host: {...}})): mount (elemento del DOM),
// theme (nombre, objeto o texto .conf), watchTheme(f) (llama a f con el tema
// nuevo cuando cambia; da la función para dejarlo), env (TRAMA_FRAMES), onView(view)
// (recibe la vista: pruebas, otra forma de pintarla), page (la ventana del
// navegador, para las rutas; null: que no toquen la dirección), url(src) (dónde están
// las imágenes y videos), readFile(ruta) (para temas en un archivo).

import { KDict, Waiter, isCallable } from "../../vm/src/values.js";
import { element, emptyProps } from "./node.js";
import { buildDocument, documentMarkup } from "./document.js";
import { Theme } from "./theme.js";
import { View, addWatch } from "./view.js";
import { Routes } from "./routes.js";
import { mountDom } from "./dom.js";

const arg = (args, i) => (i < args.length ? args[i] : null);

const option = (options, name) => (options instanceof KDict ? options.get(name) : null);

// Las de trama.window, aunque aquí algunas no hagan nada: la misma lista que
// Trama/bindings/kintsugi/src/trama_plugin.c.
const WINDOW_OPTIONS = ["title", "width", "height", "x", "y", "theme", "frames", "capture", "max_fps", "fps", "vsync",
                        "driver", "values", "onframe", "route", "onroute", "class", "widget", "transparent", "menu"];

const NO_PARSER = "the .trama parser is not available in the web version yet";

function parseError(message, line = 0) {
    const result = new KDict("tree");
    result.put("error", message);
    result.put("line", line);
    return result;
}

/** Ejecuta la vista una vez (si es una función) y construye su documento. */
function buildOnce(vm, view) {
    const node = isCallable(view) ? vm.call(view, [emptyProps()]) : view;
    return buildDocument(node, vm.host.scriptPath || "", vm);
}

/** El tema, o una promesa con él si está en un archivo (la página lo pide). */
function loadTheme(vm, spec) {
    if (spec === null || spec === undefined) spec = vm.host.theme ?? null;   // el que elige quien aloja el programa
    if (typeof spec === "string" && (spec.includes("/") || spec.endsWith(".conf")) && !spec.includes("=")) {
        const text = vm.host.readFile ? vm.host.readFile(spec) : null;
        const read = (found) => {
            if (typeof found !== "string") throw new Error(`could not read the theme: ${spec}`);
            return Theme.from(found);
        };
        return text instanceof Promise ? text.then(read) : read(text);
    }
    if (spec instanceof KDict) return Theme.from(Object.fromEntries(spec.entries()));
    return Theme.from(spec);
}

function envValue(vm, name) {
    const env = vm.host.env;
    const value = typeof env === "function" ? env(name) : env?.[name];
    return typeof value === "string" ? value : null;
}

/** Las ventanas abiertas de cada VM: trama.measure y trama.replay. */
const openViews = new WeakMap();

/** Las rutas de cada VM (routes.js). */
const allRoutes = new WeakMap();
function routesOf(vm) {
    let routes = allRoutes.get(vm.life);
    if (!routes) {
        const page = vm.host.page !== undefined ? vm.host.page : vm.host.mount !== null && globalThis.document ? globalThis.window : null;
        routes = new Routes(envValue(vm, "KINTSUGI_ROUTE"), page, (message) => vm.log("ERROR", message), vm.host.routes ?? null);
        allRoutes.set(vm.life, routes);
    }
    return routes;
}

const now = () => (globalThis.performance ? performance.now() : Date.now()) / 1000;

/**
 * trama.window y trama.screen. layer: lo que se pinta debajo de la interfaz (un juego:
 * karakuri/), como trama_layer.h en C: mount(root), frame({dt, x, y, width, height}) y close().
 */
export function openView(vm, args, screen, name, layer = null) {
    let view = arg(args, 0);
    const options = arg(args, 1);
    const fail = (message) => { vm.log("ERROR", `${name}: ${message}`); return false; };

    // Una opción que no existe se dice (la ventana se abre sin ella). Las de un juego son de karakuri/.
    if (options instanceof KDict && !layer) {
        for (const key of options.keys()) {
            if (!WINDOW_OPTIONS.includes(key)) vm.log("ERROR", `${name}: unknown option "${key}"`);
        }
    }

    let theme, themeFile = null;
    try {
        theme = loadTheme(vm, option(options, "theme"));
        if (theme instanceof Promise) { themeFile = theme; theme = new Theme(); }   // mientras llega
    } catch (e) {
        return fail(e.message);
    }
    if (typeof view === "string") return fail(`${view}: ${NO_PARSER}`);
    const menu = option(options, "menu");
    if (menu !== null && !Array.isArray(menu) && !isCallable(menu)) {
        return fail("menu must be a list of options or a function that returns one");
    }

    const onroute = option(options, "onroute");
    if (onroute !== null && !isCallable(onroute)) return fail("onroute must be a function");
    const routes = routesOf(vm);
    try {
        routes.open(option(options, "route"));
    } catch (e) {
        return fail(`route: ${e.message}`);
    }

    const host = vm.host;
    const container = host.mount !== undefined ? host.mount
        : globalThis.document ? globalThis.document.body : null;
    let frames = Number(option(options, "frames")) || 0;
    if (!frames) frames = Number(envValue(vm, "TRAMA_FRAMES")) || 0;
    // Sin página ni quien la mire, no hay nada que esperar: un frame.
    if (!container && !host.onView && !frames) frames = 1;

    const width = Number(option(options, "width")) || 0;
    const height = Number(option(options, "height")) || 0;
    const onframe = option(options, "onframe");
    const maxFps = Number(option(options, "max_fps")) || 0;
    const title = option(options, "title");
    // El que mandó el servidor es el de esta ruta (`meta`): vale hasta que se vaya a otra.
    if (typeof title === "string" && globalThis.document && container && !vm.host.titled) globalThis.document.title = title;

    let dom = null;
    let tramaView;
    try {
        tramaView = new View(vm, view, {
            theme,
            menu,
            routes,
            onroute,
            scrolls: scrollsOf(vm),
            width: width || (container && container.clientWidth) || 1280,
            url: host.url,
            basePath: host.scriptPath || "",
            onChange: () => dom?.update(),
            schedule: globalThis.requestAnimationFrame && container
                ? (f) => globalThis.requestAnimationFrame(f) : undefined,
        });
    } catch (e) {
        return fail(e.message);
    }

    const stopRoutes = routes.listen(() => {
        if (vm.host.titled && typeof title === "string") globalThis.document.title = title;
        tramaView.refresh();
    });
    // Sin tema propio, sigue al de la página (claro y oscuro).
    const follows = option(options, "theme") === null && host.watchTheme;
    const stopTheme = follows ? host.watchTheme((spec) => {
        try { tramaView.setTheme(loadTheme(vm, spec)); dom?.recolor(); } catch (e) { vm.log("ERROR", `${name}: ${e.message}`); }
    }) : null;
    themeFile?.then((found) => { tramaView.setTheme(found); dom?.recolor(); }).catch((e) => vm.log("ERROR", `${name}: ${e.message}`));
    const onState = () => tramaView.refresh();   // datos que llegan solos (el demonio)
    vm.stateListeners.add(onState);
    let resolveClosed;
    const closed = new Promise((resolve) => { resolveClosed = resolve; });
    let ticker = null;
    if (!openViews.has(vm.life)) openViews.set(vm.life, new Set());
    openViews.get(vm.life).add(tramaView);
    tramaView.onClose = () => {
        openViews.get(vm.life).delete(tramaView);
        if (ticker) ticker.stop();
        layer?.close();
        stopRoutes();
        stopTheme?.();
        vm.stateListeners.delete(onState);
        dom?.destroy();
        resolveClosed(true);
    };
    if (container && container.ownerDocument) {
        try {
            dom = mountDom(container, tramaView, { width, height, fullscreen: screen, layer });
        } catch (e) {   // la capa no se puede pintar
            tramaView.close();
            return fail(e.message);
        }
        tramaView.measure = dom.measure;
        tramaView.onReplay = dom.replay;
        tramaView.onScroll = dom.scroll;
        tramaView.mouse = dom.mouse;
        tramaView.copy = dom.copy;
    }

    if (dom) tramaView.scrollNow();   // lo pedido antes de abrirla

    // Frames: solo hacen falta con onframe (animaciones) o con un límite
    // (pruebas); si no, se pinta cuando hay un evento o una espera termina.
    if (frames || isCallable(onframe) || layer) {
        const started = now();
        let last = started, count = 0;
        const raf = globalThis.requestAnimationFrame && container ? globalThis.requestAnimationFrame.bind(globalThis) : null;
        // Con la pestaña oculta el navegador no da fotogramas: onframe sigue, una vez por
        // segundo (o menos, si el navegador frena los temporizadores), para que un
        // programa pueda seguir preguntando a sus módulos.
        const doc = raf ? globalThis.document : null;
        let stopped = false, handle = null, timed = false, waiting = false;
        const unwait = () => { if (handle !== null && timed) clearTimeout(handle); };
        const shown = () => { if (!doc.hidden && handle !== null && timed) { unwait(); handle = null; schedule(); } };
        doc?.addEventListener("visibilitychange", shown);
        ticker = { stop: () => { stopped = true; unwait(); doc?.removeEventListener("visibilitychange", shown); } };
        const frame = () => {
            handle = null;
            if (stopped || tramaView.closed) return;
            const t = now();
            if (maxFps > 0 && count > 0 && t - last < 1 / maxFps) { schedule(); return; }
            count++;
            const box = dom ? dom.box() : { x: 0, y: 0, width: width || 1280, height: height || 720 };
            if (isCallable(onframe)) {
                const info = new KDict("tree");
                const put = (k, v) => info.put(k, Number.isFinite(v) ? v : 0);
                put("time", t - started); put("dt", t - last); put("frame", count);
                put("x", box.x); put("y", box.y); put("width", box.width); put("height", box.height);
                info.put("focused", globalThis.document?.hasFocus?.() ?? true);
                put("screen_x", 0); put("screen_y", 0);
                put("screen_width", globalThis.screen?.width || box.width);
                put("screen_height", globalThis.screen?.height || box.height);
                // Como un evento: puede esperar (a un módulo del servidor). Mientras, no se llama otra vez.
                if (!waiting) {
                    waiting = true;
                    vm.callTask(onframe, [info]).catch((e) => { vm.log("ERROR", `trama: onframe: ${e?.message || e}`); }).then(() => { waiting = false; });
                }
            }
            layer?.frame({ dt: count > 1 ? t - last : 0, ...box });
            last = t;
            tramaView.redraw();
            if (frames && count >= frames) { tramaView.close(); return; }
            schedule();
        };
        const schedule = () => {
            if (stopped) return;
            timed = !raf || doc.hidden;
            if (!timed) handle = raf(frame);
            else { handle = setTimeout(frame, raf ? 1000 : 16); handle?.unref?.(); }
        };
        schedule();
    }
    host.onView?.(tramaView);
    return new Waiter(closed, { auto: true, label: "window" });
}

/** Lo que trama.scroll pidió y aún no se ha hecho, de cada VM: {id, to}. */
const pendingScrolls = new WeakMap();
function scrollsOf(vm) {
    if (!pendingScrolls.has(vm.life)) pendingScrolls.set(vm.life, []);
    return pendingScrolls.get(vm.life);
}

const functions = (vm) => ({
    element: (ctx, args) => {
        try {
            return element(vm, arg(args, 0), arg(args, 1), arg(args, 2), arg(args, 3));
        } catch (e) {
            vm.log("ERROR", `trama.element: ${e.message}`);
            return null;
        }
    },
    each: (ctx, args) => {
        const list = arg(args, 0), component = arg(args, 1);
        if (!Array.isArray(list) || !isCallable(component)) {
            vm.log("ERROR", "trama.each: usage: trama.each(list, component)");
            return null;
        }
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const item = vm.call(component, [list[i], i]);
            if (item !== null) out.push(item);
        }
        return out;
    },
    watch: (ctx, args) => {
        const name = arg(args, 0), fn = arg(args, 1);
        if (typeof name !== "string" || !isCallable(fn)) {
            vm.log("ERROR", "trama.watch: usage: trama.watch(\"variable\", function)");
            return false;
        }
        return addWatch(vm, name, fn);
    },
    window: (ctx, args) => openView(vm, args, false, "trama.window"),
    screen: (ctx, args) => openView(vm, args, true, "trama.screen"),
    // El tamaño de una línea de texto en la ventana abierta; null si no hay.
    measure: (ctx, args) => {
        const text = arg(args, 0), options = arg(args, 1);
        if (typeof text !== "string") {
            vm.log("ERROR", "trama.measure: the first argument must be a text");
            return null;
        }
        const size = Math.trunc(Number(option(options, "size") ?? 16));
        const view = [...(openViews.get(vm.life) || [])].find((v) => v.measure);
        if (!view || !(size >= 1 && size <= 1000)) return null;
        const { width, height } = view.measure(text, size, option(options, "font") === "mono");
        return KDict.from([["width", width], ["height", height]]);
    },
    // Dónde está el ratón en la ventana abierta; null si no hay.
    mouse: () => {
        const view = [...(openViews.get(vm.life) || [])].find((v) => v.mouse);
        return view ? KDict.from(Object.entries(view.mouse())) : null;
    },
    copy: (ctx, args) => {
        const text = arg(args, 0);
        if (typeof text !== "string") {
            vm.log("ERROR", "trama.copy: the argument must be a text");
            return false;
        }
        const view = [...(openViews.get(vm.life) || [])].find((v) => v.copy);
        return view ? view.copy(text) : false;
    },
    // Por dónde va el programa (routes.js).
    route: () => routesOf(vm).value(),
    go: (ctx, args) => {
        try {
            return routesOf(vm).go(arg(args, 0), arg(args, 1));
        } catch (e) {
            vm.log("ERROR", `trama.go: ${e.message}`);
            return false;
        }
    },
    back: () => routesOf(vm).move(-1),
    forward: () => routesOf(vm).move(1),
    match: (ctx, args) => {
        const pattern = arg(args, 0);
        if (typeof pattern === "string") return routesOf(vm).match(pattern);
        vm.log("ERROR", "trama.match: usage: trama.match(\"/notes/:id\")");
        return null;
    },
    // Repite las animaciones (animate-* y enter-*) de un elemento y lo suyo.
    replay: (ctx, args) => {
        const id = arg(args, 0);
        if (typeof id !== "string" || !id) {
            vm.log("ERROR", "trama.replay: usage: trama.replay(\"id\")");
            return false;
        }
        for (const view of openViews.get(vm.life) || []) view.replay(id);
        return true;
    },
    // Mueve un <scroll>: vale tras el siguiente dibujo, con lo que este evento haya añadido.
    scroll: (ctx, args) => {
        const id = arg(args, 0), to = arg(args, 1);
        if (typeof id !== "string" || !id || !(to === "top" || to === "bottom" || (typeof to === "number" && Number.isFinite(to) && to >= 0))) {
            vm.log("ERROR", 'trama.scroll: usage: trama.scroll("id", "top" | "bottom" | pixels)');
            return false;
        }
        scrollsOf(vm).push({ id, to });
        for (const view of openViews.get(vm.life) || []) view.refresh();
        return true;
    },
    markup: (ctx, args) => {
        try {
            return documentMarkup(buildOnce(vm, arg(args, 0)));
        } catch (e) {
            vm.log("ERROR", `trama.markup: ${e.message}`);
            return null;
        }
    },
    check: (ctx, args) => {
        try {
            buildOnce(vm, arg(args, 0));
            return true;
        } catch (e) {
            vm.log("ERROR", `trama.check: ${e.message}`);
            return false;
        }
    },
    // trama.validate: como check, sin escribir nada; {ok} o {ok: false, error}.
    validate: (ctx, args) => {
        const result = new KDict("tree");
        try {
            buildOnce(vm, arg(args, 0));
            result.put("ok", true);
        } catch (e) {
            result.put("ok", false);
            result.put("error", e.message);
        }
        return result;
    },
    parse: () => parseError(NO_PARSER),
    load: () => parseError(NO_PARSER),
    components: () => parseError(NO_PARSER),
});

export default { name: "trama", functions };
export { View, Theme, buildDocument, documentMarkup, mountDom };
