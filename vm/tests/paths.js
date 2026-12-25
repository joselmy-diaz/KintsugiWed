// Dónde están Kintsugi y Trama para las pruebas: las carpetas de al lado o las
// variables KINTSUGI_DIR y TRAMA_DIR.

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projects = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const first = (...paths) => paths.find((p) => existsSync(p)) || paths[0];

export const KINTSUGI_DIR = process.env.KINTSUGI_DIR
    ? resolve(process.env.KINTSUGI_DIR) : first(join(projects, "../Kintsugi"), join(projects, "Kintsugi"));
export const TRAMA_DIR = process.env.TRAMA_DIR ? resolve(process.env.TRAMA_DIR) : join(projects, "Trama");

/** El kintsugictl que se pide o el compilado en la carpeta de Kintsugi. Sale con 2 si no hay. */
export function kintsugictl(given) {
    const builds = ["release", "debug-asan", "debug-tsan"].map((p) => join(KINTSUGI_DIR, "out/build", p, "kintsugictl"));
    const found = given ? resolve(given) : builds.find((p) => existsSync(p));
    if (found && existsSync(found)) return found;
    process.stderr.write(`kintsugictl not found (${given || KINTSUGI_DIR}): give its path or set KINTSUGI_DIR\n`);
    process.exit(2);
}
