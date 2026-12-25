// El primer HTML de una página de site.pz: lo que se ve antes de que arranque el
// JavaScript (y lo que ven quien no lo tiene y los buscadores). Si algo no se
// puede (usa el demonio, tarda, da un error), la página se abre como siempre.

import { Worker } from "node:worker_threads";

const LIMIT_MS = 2000, READY = 2, MAX_ACTIVE = 6, MAX_ANSWERS = 512 * 1024;

export function firstHtml() {
    const ready = [];   // hilos ya arrancados, esperando una página
    let active = 0;
    const fresh = () => {
        const worker = new Worker(new URL("./first_worker.js", import.meta.url), {
            env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 } });
        worker.unref();
        worker.on("error", () => { const i = ready.indexOf(worker); if (i >= 0) ready.splice(i, 1); });
        return worker;
    };
    const fill = () => { while (ready.length < READY) ready.push(fresh()); };
    fill();

    /**
     * {html, css, answers} o {why}. job: {kbc, args, themes, scheme, address, base};
     * get(path, headers): la api del sitio, {status, headers, body}.
     */
    return function render(job, get) {
        if (active >= MAX_ACTIVE) return Promise.resolve({ why: "busy" });
        active++;
        const worker = ready.shift() ?? fresh();
        setImmediate(fill);
        return new Promise((resolve) => {
            const timer = setTimeout(() => finish({ why: `it takes more than ${LIMIT_MS / 1000} s` }), LIMIT_MS);
            const finish = (result) => {
                clearTimeout(timer);
                active--;
                worker.removeAllListeners();
                worker.on("error", () => {});
                worker.terminate();
                if (result.answers && JSON.stringify(result.answers).length > MAX_ANSWERS) result = { why: "its data is too long" };
                resolve(result.first ? { ...result.first, answers: result.answers } : result);
            };
            worker.on("error", (e) => finish({ why: e.message }));
            worker.on("message", ({ result, id, path, headers }) => {
                if (result) return finish(result);
                Promise.resolve().then(() => get(path, headers)).then((answer) => worker.postMessage({ id, answer }), (e) => finish({ why: e.message }));
            });
            worker.postMessage(job);
        });
    };
}
