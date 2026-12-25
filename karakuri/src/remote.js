// La mitad de la página de un juego que corre en la máquina del servidor (el plugin
// de C, sin ventana): recibe las imágenes y la lista de sprites de cada frame
// (stream.c de Karakuri), las pinta con WebGL y le manda las teclas y el ratón.

import { SIZE } from "./batch.js";
import { mountStage } from "./stage.js";

const IMAGE = 1, FRAME = 2;

/** Lo que llega, para pintarlo: {images, batch, width, height, background}. */
export class Scene {
    constructor() {
        this.images = [];
        this.frame = null;
    }
    /** Un trozo (ArrayBuffer). */
    receive(data) {
        const [kind, ...n] = new Uint32Array(data, 0, 6);
        if (kind === IMAGE) {
            const [index, width, height, smooth] = n;
            if (index === 0) this.images = [];   // empieza de nuevo
            this.images[index] = { source: new Uint8Array(data, 20, width * height * 4), width, height, smooth: smooth !== 0, premultiplied: true };
        } else if (kind === FRAME) {
            const [count, runs] = n, [width, height] = new Float32Array(data, 12, 2), list = new Uint32Array(data, 24, runs * 3);
            this.frame = {
                width, height, background: n[4],
                batch: {
                    count, bytes: new Uint8Array(data, 24 + runs * 12, count * SIZE),
                    runs: Array.from({ length: runs }, (_, i) => ({ image: this.images[list[i * 3]], first: list[i * 3 + 1], count: list[i * 3 + 2] })),
                },
            };
        }
    }
}

/** Una capa para mountDom. send: el de la página (screen/src/page.js). */
export function remoteStage(send) {
    const scene = new Scene();
    let stage = null, waiting = 0;
    const show = () => {
        waiting = 0;
        if (!stage) return;
        const { frame } = scene;
        if (frame) stage.paint(frame.batch, frame.width, frame.height, frame.background);
        send("l");   // hasta que se pinta no se pide más: el ritmo es el de la pantalla
    };
    return {
        mount(root) {
            const keys = new Set();
            let last = [0, 0];
            const key = (name, down) => {
                if (down) keys.add(name); else keys.delete(name);
                send("K", [down ? 1 : 0, 0], name);
            };
            stage = mountStage(root, {
                key,
                move: (x, y) => { last = [x, y]; send("M", last); },
                button: (down, x, y) => { last = [x, y]; send(down ? "D" : "U", [x, y, 1]); },
                leave: () => {
                    for (const name of [...keys]) key(name, false);
                    send("U", [...last, 1]);
                },
            });
        },
        receive: (data) => scene.receive(data),
        /** Fin de un fotograma. */
        end() { if (waiting) send("l"); else waiting = requestAnimationFrame(show); },
        close() {
            cancelAnimationFrame(waiting);
            stage?.close();
            stage = null;
        },
    };
}
