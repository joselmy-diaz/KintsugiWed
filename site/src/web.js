// El módulo `web` para los programas de una página:
//   !# import "web"
//   web.go("/notes")        ir a otra página o sitio
//   web.title("Una nota")   el título de la pestaña
//   web.address()           {path, query: {q: "x"}, host}
//   web.theme()             "light" o "dark": el que se ve (con theme: {light, dark} en site.pz)
//   web.theme("dark")       lo cambia y lo recuerda; "auto", el del navegador
// Dentro de una página, las rutas son trama.go.

import { toValue } from "../../vm/src/values.js";

/** Dónde está la página (en el servidor, lo dice host.location). */
const place = (ctx) => ctx.vm.host.location ?? globalThis.location;

export default {
    name: "web",
    functions: {
        go: (ctx, [url]) => {
            const fail = () => { ctx.vm.log("ERROR", "web.go: give a path (\"/notes\") or an http(s) address"); return false; };
            if (typeof url !== "string" || !url) return fail();
            let to;
            try { to = new URL(url, place(ctx).href); } catch { return fail(); }
            if (!["http:", "https:"].includes(to.protocol)) return fail();   // javascript: no
            if (ctx.vm.host.leave) ctx.vm.host.leave(to); else location.assign(to);
            return true;
        },
        address: (ctx) => {
            const at = place(ctx);
            return toValue({ path: decodeURI(at.pathname), query: Object.fromEntries(new URLSearchParams(at.search)), host: at.host });
        },
        title: (ctx, [text]) => {
            if (typeof text !== "string") { ctx.vm.log("ERROR", "web.title: give a text"); return false; }
            if (globalThis.document) globalThis.document.title = text;
            return true;
        },
        theme: (ctx, [name = null]) => {
            if (name !== null && !["light", "dark", "auto"].includes(name)) { ctx.vm.log("ERROR", 'web.theme: give "light", "dark" or "auto"'); return null; }
            return ctx.vm.host.scheme?.(name) ?? null;
        },
    },
};
