// Plugin http (KintsugiPlugins/http) para la VM web, con fetch: los mismos
// nombres y el mismo resultado. Una dirección relativa ("/api/notes") es de la
// página, lo que en C no hay. A otro sitio, solo si él lo permite (CORS).
// host.fetch, si está, hace las peticiones (el primer HTML de una página).
// No está http.download: una página no escribe archivos.

import { KDict, Waiter, toPlain, toValue } from "../values.js";

const MAX_SIZE = 64 * 1024 * 1024;

function query(ctx, args) {
    const fail = (text) => { ctx.vm.log("ERROR", `http.query: ${text}`); return null; };
    if (!(args[0] instanceof KDict)) return fail("give an object ({name: value})");
    const parts = [];
    for (const [k, v] of Object.entries(toPlain(args[0]))) {
        if (v === null) continue;
        if (typeof v === "object") return fail(`${k} must be a text, a number or true/false`);
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
    }
    return parts.join("&");
}

function start(ctx, name, url, options, extra) {
    const { vm } = ctx, fail = (text) => { vm.log("ERROR", `http.${name}: ${text}`); return null; };
    const o = { ...(options instanceof KDict ? toPlain(options) : {}), ...extra };
    if (typeof url !== "string" || !url) return fail("give the url (a text)");
    if (o.body != null && typeof o.body !== "string") return fail("the body must be a text (for an object, to_json(object))");
    let to;
    try { to = new URL(url, (vm.host.location ?? globalThis.location)?.href); } catch { return fail(`"${url}" is not an address`); }
    if (!["http:", "https:"].includes(to.protocol)) return fail("only http:// and https://");
    // Lo que un programa manda a su propio servidor va marcado: con eso no puede llamar a los
    // módulos de otro programa (host/src/modules.c). Solo mira si está: no la puede quitar.
    const method = String(o.method ?? "GET"), home = (vm.host.location ?? globalThis.location)?.origin;
    const mark = to.origin === home && !/^(get|head)$/i.test(method) ? { "X-Kintsugi-Http": "1" } : {};
    const limit = o.max_size ?? MAX_SIZE, seconds = o.timeout ?? 30, stop = new AbortController(), began = Date.now();
    const work = async () => {
        const r = { ok: false, status: 0, headers: {}, body: "", url: to.href, error: null, seconds: 0 };
        const timer = seconds > 0 ? setTimeout(() => stop.abort(), seconds * 1000) : null;
        try {
            const got = await (vm.host.fetch ?? fetch)(to, { method, headers: { ...o.headers, ...mark }, body: o.body ?? undefined,
                redirect: o.follow === false ? "manual" : "follow", signal: stop.signal });
            Object.assign(r, { status: got.status, url: got.url || to.href, headers: Object.fromEntries(got.headers) });
            const text = await got.text();
            if (text.length > limit) r.error = "the answer is too long"; else Object.assign(r, { body: text, ok: got.ok });
        } catch (e) {
            r.error = stop.signal.aborted ? "timeout" : e.message;
        }
        clearTimeout(timer);
        r.seconds = (Date.now() - began) / 1000;
        return toValue(r);
    };
    return new Waiter(work(), { label: `http.${name}` });
}

export default {
    name: "http",
    functions: {
        get: (ctx, [url, options]) => start(ctx, "get", url, options, {}),
        post: (ctx, [url, body, options]) => start(ctx, "post", url, options, { method: "POST", body: body ?? "" }),
        request: (ctx, [url, options]) => start(ctx, "request", url, options, {}),
        query,
    },
};
