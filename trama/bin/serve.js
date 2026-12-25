#!/usr/bin/env node
// Servidor estático para probar la VM web y Trama en el navegador:
//
//   kintsugictl -i app.pz                          # app.pz.kbc
//   node trama/bin/serve.js --root CARPETA         # http://127.0.0.1:8090/
//   → http://127.0.0.1:8090/trama/index.html?kbc=/app.pz.kbc
//
// La carpeta tiene que contener KintsugiWed y los .kbc: por defecto, la del
// propio KintsugiWed. Más cómodo: tests/web/serve.sh de Kintsugi, que compila
// los .pz y elige la carpeta.
//
// Sirve esa carpeta solo en
// 127.0.0.1, sin listar carpetas y sin salir de ella. Para desarrollo, no
// para publicar.

import { createServer } from "node:http";
import { createReadStream, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const value = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
if (args.includes("-h") || args.includes("--help")) {
    process.stdout.write("usage: serve.js [--port N] [--root DIR]\nServes DIR (KintsugiWed by default) on 127.0.0.1 for the web VM\n");
    process.exit(0);
}
const root = realpathSync(resolve(value("--root", join(fileURLToPath(import.meta.url), "../../.."))));
const port = Number(value("--port", "8090"));

const TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".kbc": "application/octet-stream",
    ".pz": "text/plain; charset=utf-8", ".trama": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml",
    ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".conf": "text/plain; charset=utf-8",
};

// La dirección de index.html dentro de lo que se sirve.
const page = `/${relative(root, realpathSync(join(fileURLToPath(import.meta.url), "../..")))}/index.html`.replaceAll(sep, "/");

createServer((req, res) => {
    let path;
    try {
        path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
        res.writeHead(400).end("bad request");
        return;
    }
    if (path.endsWith("/")) path += "index.html";
    let file;
    try {
        file = realpathSync(join(root, path));
    } catch {
        res.writeHead(404).end("not found");
        return;
    }
    if (file !== root && !file.startsWith(root + sep)) {
        res.writeHead(403).end("forbidden");
        return;
    }
    if (!statSync(file).isFile()) {
        res.writeHead(404).end("not found");
        return;
    }
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    createReadStream(file).pipe(res);
}).listen(port, "127.0.0.1", () => {
    process.stdout.write(`serving ${root} on http://127.0.0.1:${port}${page}?kbc=/path/to/app.pz.kbc\n`);
});
