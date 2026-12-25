// Las apps instaladas (kintsugictl install de un !# app), para la portada de
// kintsugi-web.js --apps: las que kintsugictl puso en el menú de aplicaciones
// (ctl/menu.pz de Kintsugi). Se ven en la página con screen/.

import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, sep } from "node:path";

const share = () => process.env.XDG_DATA_HOME || join(homedir(), ".local/share");

/** [{name, title, icon (archivo o null), program}], por título. Se lee cada vez. */
export function installedApps() {
    const dir = join(share(), "applications"), found = [];
    let files = [];
    try { files = readdirSync(dir); } catch { /* no hay menú: ninguna */ }
    for (const file of files) {
        const name = /^kintsugi-([\w-]+)\.desktop$/.exec(file)?.[1];
        if (!name) continue;
        let text;
        try { text = readFileSync(join(dir, file), "utf8"); } catch { continue; }
        const field = (key) => new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1] ?? "";
        const program = /^"([^"\\%]+)" run /.exec(field("Exec"))?.[1];
        if (!program) continue;   // no es de las que pone kintsugictl
        found.push({ name, title: field("Name") || name, icon: iconFile(field("Icon")), program });
    }
    return found.sort((a, b) => a.title.localeCompare(b.title) || a.name.localeCompare(b.name));
}

/** Solo los iconos que copió kintsugictl. */
function iconFile(path) {
    try {
        const file = realpathSync(path);
        return file.startsWith(realpathSync(join(share(), "kintsugi/icons")) + sep) && [".svg", ".png"].includes(extname(file)) ? file : null;
    } catch {
        return null;
    }
}

/** Con qué se lanza: la versión instalada, tal cual. `kintsugictl run` podría
 *  reinstalarla si cambió (!# dev), y eso pide la contraseña en este equipo: no
 *  lo decide una página. Lo demás es lo que hace run (ctl/app_files.pz). */
export function launchOf({ program, name }) {
    // Con su demonio, no con el que se dio a las páginas.
    const { KINTSUGI_REMOTE, KINTSUGI_REMOTE_TOKEN, KINTSUGI_APP_DIR, TRAMA_ROUTE, ...env } = process.env;
    for (const dir of [share(), "/usr/local/share"]) {
        const files = join(dir, "kintsugi/apps", name);
        try { env.KINTSUGI_APP_DIR = join(files, "files") + readFileSync(join(files, "folder"), "utf8"); break; } catch { /* sin !# files */ }
    }
    return { program, args: ["--app", name, "--"], env };
}
