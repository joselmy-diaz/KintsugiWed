// Lo que puede decir un site.pz (README.md): se comprueba entero al arrancar,
// con el motivo, para que un nombre mal escrito no se quede en nada.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { Theme } from "../trama/src/theme.js";

const KEYS = {
    title: "text", description: "text", lang: "text", icon: "text", head: "text", port: "number", public: "flag", domains: "list",
    pages: "object", files: "object", api: "object", redirects: "object", headers: "object", not_found: "text",
    terminal: "flag", apps: "flag", hours: "number", theme: "theme", first_html: "flag",
};
const PAGE_KEYS = ["program", "title", "description", "head"];
const TYPES = {
    text: (v) => typeof v === "string", number: (v) => Number.isFinite(v), flag: (v) => typeof v === "boolean",
    list: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
    theme: (v) => typeof v === "string" || TYPES.object(v),
    object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
};
export const inside = (dir, file) => { const r = relative(dir, file); return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r)); };

/** "/posts/:id" -> función (camino) que da {id: "3"}, o null. */
export function matcher(pattern) {
    const parts = pattern.split("/").filter(Boolean);
    return (path) => {
        const given = path.split("/").filter(Boolean), params = {};
        if (given.length !== parts.length) return null;
        for (let i = 0; i < parts.length; i++) {
            if (parts[i].startsWith(":")) params[parts[i].slice(1)] = given[i];
            else if (parts[i] !== given[i]) return null;
        }
        return params;
    };
}
/** Las fijas antes que las que tienen :nombre. */
const routes = (list) => list.sort((a, b) => (a.pattern.match(/:/g)?.length ?? 0) - (b.pattern.match(/:/g)?.length ?? 0));

/** La configuración lista para usar; si algo no vale, lanza un Error que lo dice. */
export function readConfig(raw, dir) {
    if (!TYPES.object(raw)) throw new Error("site must be an object: var site = {title: \"...\", pages: {\"/\": \"home.pz\"}};");
    for (const [key, value] of Object.entries(raw)) {
        if (!Object.hasOwn(KEYS, key)) throw new Error(`"${key}" is not a setting. There are: ${Object.keys(KEYS).join(", ")}`);
        if (!TYPES[KEYS[key]](value)) throw new Error(`${key} must be ${{ text: "a text", number: "a number", flag: "true or false", list: "a list of texts", object: "an object", theme: "a name, a .conf file or an object" }[KEYS[key]]}`);
    }
    const address = (path, where) => {
        if (!path.startsWith("/") || /[?#\\%\s]/.test(path) || path.startsWith("//")) throw new Error(`${where}: "${path}" must start with / and be only a path`);
        if (path.startsWith("/_")) throw new Error(`${where}: "${path}": what starts with /_ is for the server`);
        return path;
    };
    const find = (path, where, kind) => {
        let file;
        try { file = realpathSync(join(dir, path)); } catch { throw new Error(`${where}: ${path} does not exist`); }
        if (!inside(dir, file)) throw new Error(`${where}: ${path} is outside the folder of the site`);
        if (!(kind === "dir" ? statSync(file).isDirectory() : statSync(file).isFile())) throw new Error(`${where}: ${path} is not a ${kind === "dir" ? "folder" : "file"}`);
        return file;
    };
    const program = (path, where) => {
        if (typeof path !== "string" || !path.endsWith(".pz")) throw new Error(`${where}: give a .pz program`);
        return find(path, where, "file");
    };
    const site = { title: "Kintsugi", description: "", lang: "en", head: "", public: false, domains: [], terminal: false, apps: false, first_html: true, ...raw };
    if (!/^[A-Za-z0-9-]+$/.test(site.lang)) throw new Error("lang: a code like \"en\" or \"es\"");
    if (raw.port !== undefined && !(Number.isInteger(raw.port) && raw.port >= 0 && raw.port < 65536)) throw new Error("port: from 0 to 65535");
    if (raw.hours !== undefined && !(raw.hours > 0 && raw.hours <= 24)) throw new Error("hours: from 0 to 24");
    if (site.public && (site.terminal || site.apps)) throw new Error("a public site cannot give the terminal or the apps of this computer");
    for (const d of site.domains) if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(d)) throw new Error(`domains: "${d}" is not a name like example.com`);
    for (const [name, value] of Object.entries(raw.headers ?? {})) {
        if (!/^[A-Za-z0-9-]+$/.test(name) || typeof value !== "string" || /[^\t\x20-\x7e]/.test(value)) throw new Error(`headers: "${name}" is not valid (a name and a text of one line)`);
    }
    site.headers = raw.headers ?? {};
    site.pages = routes(Object.entries(raw.pages ?? {}).map(([pattern, value]) => {
        const where = `pages, ${pattern}`, more = typeof value === "string" ? { program: value } : value;
        if (!TYPES.object(more)) throw new Error(`${where}: give a program ("home.pz") or {program, title, description, head}`);
        for (const [k, v] of Object.entries(more)) if (!PAGE_KEYS.includes(k) || typeof v !== "string") throw new Error(`${where}: "${k}" is not one of ${PAGE_KEYS.join(", ")}, or it is not a text`);
        return { pattern: address(pattern, "pages"), match: matcher(pattern), title: site.title, description: site.description, ...more, head: site.head + (more.head ?? ""), file: program(more.program, where) };
    }));
    site.files = Object.entries(raw.files ?? {}).map(([at, path]) => {
        if (typeof path !== "string") throw new Error(`files, ${at}: give a folder`);
        return { at: address(at, "files").replace(/\/*$/, "/"), dir: find(path, `files, ${at}`, "dir") };
    }).sort((a, b) => b.at.length - a.at.length);
    // Una carpeta de `files` se da entera: no puede tener los programas dentro.
    for (const { at, dir: open } of site.files) {
        if (inside(open, dir) || [...site.pages].some((p) => inside(open, p.file))) throw new Error(`files, ${at}: that folder has the programs of the site; put what visitors can see in its own folder`);
    }
    site.api = routes(Object.keys(raw.api ?? {}).map((key) => {
        const [, method, path] = /^(?:([A-Z]+) +)?(\S+)$/.exec(key) ?? [];
        if (!path || (method && !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method))) throw new Error(`api: "${key}" must be "/path" or "POST /path"`);
        return { key, method: method ?? null, pattern: address(path, "api"), match: matcher(path) };
    }));
    site.redirects = new Map(Object.entries(raw.redirects ?? {}).map(([from, to]) => {
        if (typeof to !== "string" || !/^(\/(?![/\\])|https?:\/\/)[\x21-\x7e]*$/.test(to)) throw new Error(`redirects, ${from}: give a path or an http(s) address`);
        return [address(from, "redirects"), to];
    }));
    site.not_found = raw.not_found === undefined ? null
        : { pattern: "404", title: site.title, description: "", head: site.head, file: program(raw.not_found, "not_found") };
    // Un tema para todas las páginas, o {light, dark}: el que pida el navegador.
    const theme = (spec, where) => {
        const text = typeof spec === "string" && spec.endsWith(".conf") ? readFileSync(find(spec, where, "file"), "utf8") : spec;
        try { Theme.from(text); } catch (e) { throw new Error(`${where}: ${e.message}`); }
        return text;
    };
    const two = TYPES.object(raw.theme) && (raw.theme.light !== undefined || raw.theme.dark !== undefined);
    if (two && Object.keys(raw.theme).sort().join() !== "dark,light") throw new Error("theme: give both, {light: \"light\", dark: \"nord\"}");
    site.themes = two ? { light: theme(raw.theme.light, "theme, light"), dark: theme(raw.theme.dark, "theme, dark") } : { all: theme(raw.theme ?? "default", "theme") };
    site.icon = raw.icon === undefined ? null : find(raw.icon, "icon", "file");
    if (!site.pages.length && !site.api.length && !site.files.length) throw new Error("the site has no pages, files or api");
    return site;
}
