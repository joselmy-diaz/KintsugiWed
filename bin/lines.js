// Las líneas que escribe un programa. No es readline: ese corta también en U+2028
// y U+2029, que van tal cual dentro de un JSON, y dejaba la respuesta partida.

/** Llama a onLine(texto) con cada línea de `stream` (sin el \n), y a onEnd() al acabar. */
export function readLines(stream, onLine, onEnd = () => {}) {
    let parts = [];   // la línea sin terminar: en bytes, por si corta una letra
    const say = (last) => { parts.push(last); const line = Buffer.concat(parts).toString("utf8"); parts = []; onLine(line.endsWith("\r") ? line.slice(0, -1) : line); };
    stream.on("data", (data) => {
        let from = 0;
        for (let at; (at = data.indexOf(10, from)) >= 0; from = at + 1) say(data.subarray(from, at));
        if (from < data.length) parts.push(data.subarray(from));
    });
    stream.on("end", () => { if (parts.length) say(Buffer.alloc(0)); });
    stream.on("close", onEnd);
}

/** El JSON de una respuesta, o null si no lo es: una mala no tumba el servidor. */
export function parseLine(text) {
    try { return JSON.parse(text); } catch (e) { process.stderr.write(`kintsugi-web: bad answer from the program: ${e.message}\n`); return null; }
}
