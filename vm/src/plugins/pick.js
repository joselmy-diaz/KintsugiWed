// Plugin pick (KintsugiPlugins/pick) para el navegador: los mismos nombres y el
// mismo resultado. Los archivos son los del equipo de quien mira la página, y no
// salen de ella si el programa no los manda. host.document, para las pruebas.

import { KDict, Waiter, toPlain, toValue } from "../values.js";

const MAX_READ = 64 * 1024 * 1024;

export default {
    name: "pick",
    functions: (vm) => {
        const chosen = new Map();   // id -> File
        let last = 0;
        const fail = (name, text, result = null) => { vm.log("ERROR", `pick.${name}: ${text}`); return result; };
        const page = () => vm.host.document ?? globalThis.document;
        const keep = (file) => { const id = `file-${++last}`; chosen.set(id, file); return toValue({ id, name: file.name, size: file.size }); };

        const choose = (name, options, many) => {
            const o = options instanceof KDict ? toPlain(options) : {};
            if (options != null && !(options instanceof KDict)) return fail(name, "the options must be an object");
            const unknown = Object.keys(o).find((k) => k !== "title" && k !== "types");
            if (unknown) return fail(name, `unknown option "${unknown}" (there are: title, types)`);
            if (o.title != null && typeof o.title !== "string") return fail(name, "title must be a text");
            const types = o.types ?? [];
            if (!Array.isArray(types) || types.length > 32 || !types.every((t) => typeof t === "string" && /^\.[A-Za-z0-9._+-]{1,15}$/.test(t))) return fail(name, 'types must be a list of extensions ([".png", ".jpg"])');
            if (!page()) return fail(name, "there is no page to ask in");
            const input = page().createElement("input");
            Object.assign(input, { type: "file", multiple: many, accept: types.join(",") });
            return new Waiter(new Promise((resolve) => {
                const done = () => { const files = [...(input.files ?? [])].map(keep); resolve(many ? files : files[0] ?? null); };
                input.addEventListener("change", done, { once: true });
                input.addEventListener("cancel", done, { once: true });
                // Sin un clic reciente el navegador no lo abre ni avisa: se dice.
                if (globalThis.navigator?.userActivation?.isActive === false) { fail(name, "the browser only opens it after a click: call it from an event (onclick)"); resolve(many ? [] : null); return; }
                input.click();
            }), { label: `pick.${name}` });
        };

        /** El trozo pedido, como bytes, o null (y lo dice). */
        const part = async (name, file, from, size) => {
            const data = chosen.get(file.get("id")), end = size === null ? data.size : Math.min(data.size, from + size);
            if (end - from > MAX_READ) return fail(name, `${data.name} is too long (at most 64 MB at a time: pick.base64(file, from, size))`);
            try { return new Uint8Array(await data.slice(from, Math.max(from, end)).arrayBuffer()); } catch { return fail(name, `could not read ${data.name}`); }
        };
        const isChosen = (file) => file instanceof KDict && chosen.has(file.get("id"));

        return {
            file: (ctx, [options]) => choose("file", options, false),
            files: (ctx, [options]) => choose("files", options, true),
            text: (ctx, [file]) => {
                if (!isChosen(file)) return fail("text", "give a file from pick.file or pick.files");
                return new Waiter(part("text", file, 0, null).then((b) => b && new TextDecoder("utf-8", { ignoreBOM: true }).decode(b)), { label: "pick.text" });
            },
            base64: (ctx, [file, from, size]) => {
                if (!isChosen(file)) return fail("base64", "give a file from pick.file or pick.files");
                if ((from != null && !(from >= 0)) || (size != null && !(size >= 0))) return fail("base64", "from and size must be 0 or more");
                return new Waiter(part("base64", file, Math.trunc(from ?? 0), size == null ? null : Math.trunc(size)).then((bytes) => {
                    if (!bytes) return null;
                    let text = "";   // por trozos: fromCharCode tiene un tope de argumentos
                    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                    return btoa(text);
                }), { label: "pick.base64" });
            },
            // El navegador lo deja en las descargas (o pregunta dónde, según esté puesto).
            save: (ctx, [name, text]) => {
                if (typeof name !== "string" || !name || name.includes("/") || name.length > 255) return fail("save", "give a name for the file, without folders", false);
                if (typeof text !== "string") return fail("save", "give the text to save (for an object, to_json(object))", false);
                if (!page()) return fail("save", "there is no page to save from", false);
                const link = page().createElement("a"), url = URL.createObjectURL(new Blob([text]));
                Object.assign(link, { href: url, download: name });
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 60000).unref?.();
                return new Waiter(Promise.resolve(true), { label: "pick.save" });
            },
        };
    },
};
