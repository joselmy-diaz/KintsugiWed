// Rutas: por dónde va el programa ("/scripts/notes?tab=logs"). Las mismas
// reglas que Trama/bindings/kintsugi/src/tk_route.c; aquí es lo que va tras #
// en la dirección, y el historial es el del navegador: atrás, adelante,
// recargar y copiar el enlace funcionan solos.
//
// Una página de "/*" en un sitio (KintsugiServer) tiene direcciones de verdad, sin #:
// `real` dice desde dónde son suyas y cuáles de debajo son de otros. Las viejas, con #,
// siguen llevando a su sitio y se cambian por la de ahora.
//
// Sin navegador (Node) el historial es una lista, como en C.

import { KDict } from "../../vm/src/values.js";
import { valueText } from "./node.js";

const MAX = 2048, HISTORY = 200;
const TOO_LONG = `the route is too long (at most ${MAX - 1} bytes)`;

function decode(text) {
    try {
        const out = decodeURIComponent(text);
        return out.includes("\0") ? text : out;
    } catch {
        return text;   // un % que no vale: se deja como está
    }
}

function encode(text) {
    try {
        return encodeURIComponent(text);
    } catch {
        return encodeURIComponent(text.replace(/[\ud800-\udfff]/g, "\ufffd"));   // medio emoji
    }
}

/** El texto de una ruta en {parts, query (KDict)}. */
function read(text) {
    if (text.startsWith("#")) text = text.slice(1);
    const at = text.indexOf("?");
    const query = new KDict("tree");
    for (const pair of at < 0 ? [] : text.slice(at + 1).split("&")) {
        const cut = pair.indexOf("="), key = cut < 0 ? pair : pair.slice(0, cut);
        if (key) query.put(decode(key), cut < 0 ? "" : decode(pair.slice(cut + 1)));
    }
    return { parts: (at < 0 ? text : text.slice(0, at)).split("/").filter(Boolean).map(decode), query };
}

/** La forma única de una ruta: codificada, sin barras de más y con las claves en orden. */
function write({ parts, query }) {
    const pairs = [...query.entries()].map(([k, v]) => `${encode(k)}=${encode(v)}`);
    const text = `/${parts.map(encode).join("/")}${pairs.length ? `?${pairs.join("&")}` : ""}`;
    if (text.length >= MAX) throw new Error(TOO_LONG);
    return text;
}

const starts = (text) => /^#?\//.test(text);

function clean(text) {
    if (!starts(text)) throw new Error(`a route starts with "/", not "${text.slice(0, 80)}"`);
    return write(read(text));
}

/** ¿Es `path` de "/notes/:id" o de "/public/" y un *? */
function under(pattern, path) {
    const wanted = pattern.split("/").filter(Boolean), parts = path.split("/").filter(Boolean);
    const open = wanted.at(-1) === "*" && wanted.pop() === "*";
    return (open ? parts.length >= wanted.length : parts.length === wanted.length) &&
        wanted.every((piece, i) => piece[0] === ":" || decode(piece) === decode(parts[i]));
}

export class Routes {
    /** asked: la ruta que dan desde fuera (KINTSUGI_ROUTE); page: la ventana del navegador, o null;
     *  real: {base, others}, si las direcciones son de verdad. */
    constructor(asked, page, onError, real = null) {
        this.version = 0;
        this.given = false;
        this.entries = ["/"];
        this.current = 0;
        this.page = page?.history && page.location ? page : null;
        this.listeners = new Set();
        this.others = real?.others ?? [];
        this.base = this.page && real ? real.base.replace(/\/+$/, "") : null;   // null: detrás de #
        const hash = this.page?.location.hash || "";
        if (starts(hash)) asked = hash;
        else if (this.base !== null && this.own(this.page.location) !== "/") asked = this.own(this.page.location);
        if (this.page) this.current = this.last = this.page.history.state?.trama ?? 0;
        if (!asked) return;
        try {
            this.set(clean(asked), true);
            this.given = true;
        } catch (e) {
            onError(`trama: route: ${e.message}`);
        }
    }

    get text() { return this.page ? this.now ?? "/" : this.entries[this.current]; }

    set(text, replace) {
        this.version++;
        if (this.page) {
            if (!replace) this.last = ++this.current;
            this.now = text;
            this.page.history[replace ? "replaceState" : "pushState"]({ trama: this.current }, "", this.stays(text, replace) ? undefined : this.address(text));
        } else if (replace) {
            this.entries[this.current] = text;
        } else {
            this.entries = [...this.entries.slice(0, this.current + 1), text].slice(-HISTORY);
            this.current = this.entries.length - 1;
        }
        for (const f of this.listeners) f();
    }

    /** Ya es la dirección que hay: se deja como está, con su #parte. */
    stays(text, replace) {
        if (!replace || this.base === null || starts(this.page.location.hash)) return false;
        const { pathname, search } = this.page.location;
        return pathname + search === this.address(text);
    }

    /** La ruta en la barra del navegador. */
    address(text) { return this.base === null ? `#${text}` : this.base + text; }

    /** La ruta de una dirección de verdad de este programa; null si es de otro. */
    own({ pathname, search }) {
        if (this.base === null || (pathname !== this.base && !pathname.startsWith(`${this.base}/`))) return null;
        if (this.others.some((other) => under(other, pathname))) return null;
        return (pathname.slice(this.base.length) || "/") + search;
    }

    /** Un enlace que se pulsa: true si era de este programa, que ya está en esa ruta. */
    follows(url) {
        if (url.origin !== this.page?.location.origin) return false;
        const text = this.base !== null && !url.hash ? this.own(url) : null;
        if (text === null) return false;
        this.go(text, null);
        return true;
    }

    /** Al abrir la ventana: `fallback` es la ruta si nadie dio otra. */
    open(fallback) {
        if (typeof fallback !== "string") return;
        const text = clean(fallback);
        if (!this.given) this.set(text, true);
        this.given = true;
    }

    /** Avisa a `f` cuando cambia. Devuelve cómo dejar de hacerlo. */
    listen(f) {
        this.listeners.add(f);
        if (this.page && this.listeners.size === 1) {
            this.follow = () => this.moved();
            this.page.addEventListener("popstate", this.follow);
        }
        return () => {
            this.listeners.delete(f);
            if (this.page && this.listeners.size === 0) this.page.removeEventListener("popstate", this.follow);
        };
    }

    // El navegador cambió la dirección: atrás, adelante, un enlace o a mano.
    moved() {
        const { hash } = this.page.location, state = this.page.history.state?.trama;
        let text = "/";
        try { text = starts(hash) ? clean(hash) : clean(this.own(this.page.location) ?? "/"); } catch { /* demasiado larga: la primera */ }
        this.current = state ?? this.current + 1;
        this.last = state === undefined ? this.current : Math.max(this.last, this.current);
        if (state === undefined) this.page.history.replaceState({ trama: this.current }, "", this.base === null ? hash || undefined : starts(hash) ? this.address(text) : undefined);
        if (text === this.text) return;
        this.now = text;
        this.version++;
        for (const f of this.listeners) f();
    }

    /** true si la ruta cambió. Lanza Error si no vale. */
    go(target, options) {
        const text = typeof target === "string" ? target : null;
        const same = target === null || (text !== null && (text === "" || text.startsWith("?")));
        if (!same && !Array.isArray(target) && !(text !== null && starts(text))) {
            throw new Error('a route is a text that starts with "/" or a list of parts: "/notes/3", ["notes", 3]');
        }
        const route = read(text ?? "");
        if (same) {
            route.parts = read(this.text).parts;
        } else if (text === null) {
            route.parts = target.map((item, i) => {
                const part = valueText(item);
                if (!part) throw new Error(`part ${i + 1} of the route must be a text or a number, not empty`);
                return part;
            });
        }
        const query = options instanceof KDict ? options.get("query") : null;
        for (const [key, item] of query instanceof KDict ? query.entries() : []) {
            if (item === null || !key) continue;
            const value = valueText(item);
            if (value === null) throw new Error(`query.${key.slice(0, 60)} must be a text, a number or true/false`);
            route.query.put(key, value);
        }
        const next = write(route);
        this.given = true;
        if (next === this.text) return false;
        this.set(next, options instanceof KDict && options.get("replace") === true);
        return true;
    }

    /** Una atrás (-1) o adelante (1). En el navegador, la ruta cambia un momento después. */
    move(direction) {
        const to = this.current + direction;
        if (to < 0 || to > (this.page ? this.last : this.entries.length - 1)) return false;
        if (this.page) {
            this.page.history.go(direction);
        } else {
            this.current = to;
            this.version++;
            for (const f of this.listeners) f();
        }
        return true;
    }

    /** {path, parts, query, text, back, forward}. */
    value() {
        const { parts, query } = read(this.text);
        return KDict.from([["path", `/${parts.join("/")}`], ["text", this.text], ["parts", parts], ["query", query],
            ["back", this.current > 0], ["forward", this.current < (this.page ? this.last : this.entries.length - 1)]]);
    }

    /** "/notes/:id" o "/files/*": {id} o {rest}; null si la ruta es otra. */
    match(pattern) {
        const { parts } = read(this.text), found = new KDict("tree"), wanted = pattern.split("/");
        let i = 0;
        for (let at = 0; at < wanted.length; at++) {
            const piece = wanted[at];
            if (piece === "*" && at === wanted.length - 1) {
                found.put("rest", parts.slice(i).join("/"));
                return found;
            }
            if (!piece) continue;
            if (i >= parts.length) return null;
            if (piece.length > 1 && piece[0] === ":") found.put(piece.slice(1), parts[i]);
            else if (piece !== parts[i]) return null;
            i++;
        }
        return i === parts.length ? found : null;
    }
}
