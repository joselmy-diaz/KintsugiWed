// Contesta a las peticiones de un site.pz: redirecciones, api, páginas y archivos.
// Quien llama comprobó antes el Host y, si el sitio no es público, la sesión.

import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { inside } from "./config.js";
import { firstHtml } from "./first.js";

const MAX_BODY = 1 << 20;

function body(req) {
    return new Promise((resolve, reject) => {
        const parts = [];
        let size = 0;
        req.on("data", (d) => { size += d.length; if (size <= MAX_BODY) parts.push(d); })
            .on("end", () => resolve(size > MAX_BODY ? null : Buffer.concat(parts).toString("utf8"))).on("error", reject);
    });
}

const escape = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** web: {send, sendFile, missing, compile, program, problem, exists} del servidor. */
export function siteServer(program, web) {
    let compiled = new Map();   // archivo -> {file, kbc, map}
    let told = new Set();   // por qué una página va sin su primer HTML: se dice una vez
    program.onChange(() => { compiled = new Map(); told = new Set(); });
    const render = firstHtml();
    const wasPublic = program.config().public;   // solo se elige al arrancar: así se mira la sesión
    const json = (res, status, value, headers) => web.send(res, status, "application/json", JSON.stringify(value), headers);
    // Una vez por archivo, aunque lo pidan muchos o no compile: al cambiar, otra.
    const build = (file) => {
        if (!compiled.has(file)) {
            const app = { file, kbc: null, map: null };
            compiled.set(file, web.compile(app).then((error) => (error ? { error } : app)));
        }
        return compiled.get(file);
    };

    /** Las funciones de api de un camino, y la que atiende ese método. */
    function find(site, method, path) {
        const found = site.api.map((a) => ({ a, params: a.match(path) })).filter((x) => x.params);
        return { any: found.length > 0, hit: found.find((x) => x.a.method === method) ?? found.find((x) => x.a.method === null && ["GET", "POST"].includes(method)) };
    }
    /** Lo que contesta una función: {status, type, body, headers}. */
    async function call(hit, { method, url, path, headers: { cookie, ...headers }, text, data }) {   // la cookie es del servidor
        const made = (status, value) => ({ status, type: "application/json", body: JSON.stringify(value), headers: {} });
        const r = await program.call(hit.a.key, { method, path, params: hit.params, query: Object.fromEntries(url.searchParams), headers, body: text, json: data });
        if (r.error) return r.error === "busy" ? made(503, { error: "too many requests" }) : made(500, { error: "internal error" });
        const v = r.value;
        if (v === null) return made(404, { error: "not found" });
        if (typeof v === "string") return { status: 200, type: "text/plain; charset=utf-8", body: v, headers: {} };
        if (!Number.isInteger(v.status)) return made(200, v);
        return { status: v.status, type: v.type ?? (typeof v.body === "string" ? "text/plain; charset=utf-8" : "application/json"),
            body: typeof v.body === "string" ? v.body : v.body == null ? "" : JSON.stringify(v.body), headers: v.headers ?? {} };
    }
    /** El GET de una página a su propia api, mientras se prepara su primer HTML. */
    async function own(site, address, headers) {
        const url = new URL(address, "http://site"), path = decodeURIComponent(url.pathname), { hit } = find(site, "GET", path);
        const a = hit ? await call(hit, { method: "GET", url, path, headers, text: "", data: null }) : { status: 404, type: "text/plain", body: "", headers: {} };
        return { status: a.status, body: a.body, headers: Object.fromEntries(Object.entries({ "content-type": a.type, ...site.headers, ...a.headers }).map(([k, v]) => [k.toLowerCase(), String(v)])) };
    }
    /** Lo que ve quien envía un formulario sin JavaScript: vuelve a su página, o el error. */
    function formAnswer(req, res, site, a) {
        const from = URL.canParse(req.headers.referer ?? "") ? new URL(req.headers.referer) : null;
        const back = from?.host === req.headers.host ? `/${from.pathname.replace(/^\/+/, "")}${from.search}` : "/";
        if (a.status < 400) return web.send(res, 303, "text/plain", "", { Location: back });
        let text = a.body;
        try { text = JSON.parse(a.body).error ?? text; } catch { /* un texto */ }
        web.message(res, a.status, site.title, `<h1>${escape(text)}</h1><p><a href="${escape(back)}">Back</a>`);
    }

    async function api(req, res, url, path, site) {
        const method = req.method === "HEAD" ? "GET" : req.method;
        const { any, hit } = find(site, method, path);
        if (!any) return false;
        if (!hit) { json(res, 405, { error: "method not allowed" }); return true; }
        // Una petición que cambia algo, solo desde sus páginas (o sin navegador).
        const origin = req.headers.origin;
        if (method !== "GET" && origin !== undefined && !(URL.canParse(origin) && new URL(origin).host === req.headers.host)) { json(res, 403, { error: "forbidden" }); return true; }
        const text = await body(req);
        if (text === null) { json(res, 413, { error: "the body is too long" }); return true; }
        let data = null;
        const form = /^application\/x-www-form-urlencoded\b/.test(req.headers["content-type"] ?? "");
        if (form) data = Object.fromEntries(new URLSearchParams(text));
        if (/\bjson\b/.test(req.headers["content-type"] ?? "") && text) {
            try { data = JSON.parse(text); } catch { json(res, 400, { error: "the body is not JSON" }); return true; }
        }
        const a = await call(hit, { method, url, path, headers: req.headers, text, data });
        const plain = form && /\btext\/html\b/.test(req.headers.accept ?? "") && !/^text\/html/.test(a.type) && !Object.keys(a.headers).some((h) => h.toLowerCase() === "location");
        if (plain) { formAnswer(req, res, site, a); return true; }
        try { web.send(res, a.status, a.type, a.body, a.headers); }
        catch (e) { process.stderr.write(`${hit.a.key}: ${e.message}\n`); if (!res.headersSent) json(res, 500, { error: "internal error" }); }
        return true;
    }

    /** `allow`: lo que puede la sesión (en un sitio público, nada). */
    return async function answer(req, res, url, path, allow) {
        const problem = await program.ready(), site = program.config();
        if (problem) {
            process.stderr.write(`the site: ${problem}\n`);
            return web.problem(res, "The site has a problem", wasPublic ? "" : problem);
        }
        if (site.public !== wasPublic) {
            process.stderr.write("the site: `public` changed; restart the server to apply it\n");
            return web.problem(res, "The site has a problem", wasPublic ? "" : "`public` changed: restart the server");
        }
        if (await api(req, res, url, path, site)) return;
        if (req.method !== "GET" && req.method !== "HEAD") return web.send(res, 405, "text/plain", "method not allowed\n");
        const to = site.redirects.get(path);
        if (to) return web.send(res, 302, "text/plain", "", { Location: to });
        if (path === "/favicon.ico" && site.icon) return web.sendFile(res, program.dir, site.icon.slice(program.dir.length));

        const program_ = async (page, status, args) => {
            const app = await build(page.file);
            if (app.error) { process.stderr.write(`${app.error}\n`); return web.problem(res, page.title, site.public ? "" : app.error); }
            const n = page === site.not_found ? "404" : site.pages.indexOf(page);
            const kbc = `/_page/${n}/_app.kbc`, scheme = /(?:^|; *)kintsugi-theme=(light|dark)/.exec(req.headers.cookie ?? "")?.[1] ?? null;
            let first = null;
            if (site.first_html && req.method === "GET") {
                first = await render({ kbc: app.kbc, args: [...args, ...url.searchParams.getAll("arg")], themes: site.themes, scheme, address: `http://${req.headers.host}${url.pathname}${url.search}`, base: kbc },
                    (to, headers) => own(site, to, headers));
                const why = first.why && `${relative(program.dir, page.file)}: it opens without its first HTML: ${first.why}\n`;
                if (why && !told.has(why)) { told.add(why); process.stderr.write(why); }
                if (why) first = null;
            }
            web.program(res, status, { ...page, lang: site.lang, icon: site.icon !== null }, { kbc, args, themes: site.themes, first }, allow);
        };
        const part = /^\/_page\/(\d+|404)\/(.+)$/.exec(path);
        if (part) {   // el programa de una página y lo que pide al lado: solo de `files`
            const page = part[1] === "404" ? site.not_found : site.pages[Number(part[1])];
            if (!page) return web.missing(res);
            if (part[2] === "_app.kbc" || part[2] === "_app.kbc.map") {
                const app = await build(page.file), data = part[2] === "_app.kbc" ? app.kbc : site.public ? null : app.map;
                return data ? web.send(res, 200, "application/octet-stream", data) : web.missing(res);
            }
            let file;
            try { file = realpathSync(join(page.file, "..", part[2])); } catch { return web.missing(res); }
            const from = site.files.find((f) => inside(f.dir, file));
            return from ? web.sendFile(res, from.dir, file.slice(from.dir.length)) : web.missing(res);
        }
        for (const page of site.pages) {
            const params = page.match(path);
            if (params) return program_(page, 200, Object.values(params));
        }
        for (const f of site.files) {
            if (path.startsWith(f.at) && web.exists(f.dir, path.slice(f.at.length))) return web.sendFile(res, f.dir, path.slice(f.at.length));
        }
        return site.not_found ? program_(site.not_found, 404, [path]) : web.missing(res);
    };
}
