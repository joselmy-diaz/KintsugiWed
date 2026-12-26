// Los plugins que la VM web abre siempre, y los opcionales, que solo se bajan si el
// programa los nombra (pluginsNamed). Node y las pruebas usan index.js, que ya los
// trae todos. daemon va siempre: sin daemon.connect se porta como el de C sin
// demonio (avisa y da null).

import console from "./console.js";
import math from "./math.js";
import main from "./main.js";
import vm from "./vm.js";
import daemon from "./daemon.js";

/** Los que tiene una VM nueva: los de siempre y los que se hayan añadido (index.js). */
export const registeredPlugins = { console, math, main, vm, daemon };

/** Los de la VM que no hacen falta siempre: nombre → cómo cargarlo. */
export const optionalPlugins = {
    parallel: () => import("./parallel.js"),
    http: () => import("./http.js"),
    pick: () => import("./pick.js"),
};

const STRING = 7;   // TYPE.STRING de kbc.js

/**
 * Los plugins que nombra un .kbc, de entre `loaders` ({nombre: () => import(...)}):
 * {nombre: plugin}. Se busca el nombre como un valor entero (su tipo, su longitud y
 * él), no dentro de un texto más largo: "karakuri" en una lista de palabras no cuenta.
 */
export async function pluginsNamed(code, loaders) {
    const bytes = code instanceof Uint8Array ? code : new Uint8Array(code);
    const found = {};
    await Promise.all(Object.entries(loaders).map(async ([name, load]) => {
        const want = [STRING, name.length, ...new TextEncoder().encode(name)];
        if (contains(bytes, want)) found[name] = (await load()).default;
    }));
    return found;
}

function contains(bytes, want) {
    const first = want[0], last = bytes.length - want.length;
    for (let i = bytes.indexOf(first); i >= 0 && i <= last; i = bytes.indexOf(first, i + 1)) {
        let j = 1;
        while (j < want.length && bytes[i + j] === want[j]) j++;
        if (j === want.length) return true;
    }
    return false;
}
