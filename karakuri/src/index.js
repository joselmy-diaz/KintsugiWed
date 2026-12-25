// Plugin `karakuri` para la VM web: los juegos 2D de Karakuri dentro del
// navegador, con WebGL 2 y la interfaz de Trama en HTML encima. Las mismas
// funciones que en C (Karakuri/src/karakuri_plugin.c), que es quien manda.
//
//   new VM({ plugins: { trama, karakuri }, host: { mount: document.body } })
//
// Lo que cambia: la ventana es la página (el juego se amplía para llenarla),
// `vsync` no cuenta (el ritmo es el de la pantalla) y karakuri.image espera a que
// la imagen llegue, así que se llama antes de abrir la ventana.

import { KDict, Waiter, isCallable } from "../../vm/src/values.js";
import { element } from "../../trama/src/node.js";
import { openView } from "../../trama/src/index.js";
import { Batch, Images } from "./batch.js";
import { mountStage } from "./stage.js";
import { Input, Timing } from "./timing.js";

const DEFAULT_RATE = 120, MAX_SIDE = 4096;

const num = (v, fallback = 0) => (typeof v === "number" ? v : fallback);
const option = (options, name) => (options instanceof KDict ? options.get(name) ?? null : null);

/** 0xRRGGBB como número o "#rrggbb"; null si no es un color. */
function readColor(v) {
    if (typeof v === "number") return v >= 0 && v <= 0xffffff ? Math.trunc(v) : null;
    return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? parseInt(v.slice(1), 16) : null;
}

class Game {
    constructor(vm, { update, draw, background, fit, world, rate, fixed }) {
        Object.assign(this, { vm, update, draw, background, fit, world });
        this.timing = new Timing(rate, fixed);
        this.input = new Input();
        this.batch = new Batch();
        this.open = this.drawing = false;
        this.width = this.height = this.sprites = this.drawCalls = 0;
        this.at = null;   // el ratón, en la ventana
        this.stage = null;
        this.resize(world?.width ?? 0, world?.height ?? 0);
    }

    /** El mundo del juego en la ventana, según `fit`. */
    resize(width, height) {
        Object.assign(this, { width, height, scale: 1, left: 0, top: 0, viewWidth: width, viewHeight: height });
        if (this.fit === "none" || !this.world || !(width > 0 && height > 0)) return;
        this.scale = Math.min(width / this.world.width, height / this.world.height);
        if (this.fit === "expand") {
            this.viewWidth = width / this.scale;
            this.viewHeight = height / this.scale;
            return;
        }
        this.viewWidth = this.world.width;
        this.viewHeight = this.world.height;
        this.left = (width - this.world.width * this.scale) / 2;
        this.top = (height - this.world.height * this.scale) / 2;
    }
    resetCamera() { this.batch.camera(0, 0, this.scale, this.left, this.top); }

    // ------------------------------------------------ la capa (openView)

    mount(root) {
        const { input } = this, move = (x, y) => { this.at = [x, y]; this.point(); };
        this.stage = mountStage(root, {
            key: (name, down) => input.key(name, down),
            move,
            button: (down, x, y) => {
                move(x, y);
                input.mouse.down = down;
                if (down) input.mouse.pressed = true;
            },
            leave: () => input.releaseAll(),
        });
    }
    point() {
        if (!this.at) return;
        this.input.mouse.x = (this.at[0] - this.left) / this.scale;
        this.input.mouse.y = (this.at[1] - this.top) / this.scale;
    }

    /** Un frame, antes de construir la interfaz. */
    frame({ dt, x, y, width, height }) {
        this.resize(width, height);
        this.point();
        const { vm, input, timing, batch } = this, steps = timing.advance(dt);
        for (let i = 0; this.update && i < steps && vm.exitCode === null; i++) {
            vm.call(this.update, [timing.step]);
            input.seen();
        }
        batch.begin();
        this.resetCamera();
        if (this.draw && vm.exitCode === null) {
            this.drawing = true;
            try { vm.call(this.draw, [timing.blend]); } finally { this.drawing = false; }
        }
        this.sprites = batch.count;
        this.drawCalls = batch.runs.length;
        if (!this.update) input.seen();
        this.stage?.paint(batch, width, height, this.background, { x, y, width, height });
    }
    close() {
        this.open = false;
        this.stage?.close();
    }
}

const functions = (vm) => {
    const images = new Images();
    let game = new Game(vm, { rate: DEFAULT_RATE });   // sin abrir: view(), stats()...
    const fail = (name, message, value = null) => { vm.log("ERROR", `karakuri.${name}: ${message}`); return value; };
    const canDraw = (name) => game.drawing || fail(name, "only inside the draw function of karakuri.window", false);
    const spriteOf = (v, name) => {
        const sprite = typeof v === "number" && v >= 1 ? images.sprites[Math.trunc(v)] : undefined;
        return sprite ?? fail(name, "the first argument must be a sprite (karakuri.image, pixels or cut)");
    };
    const colorOf = (v) => readColor(v) ?? 0xffffff;
    const key = (args) => game.input.find(args[0]);

    return {
        window: (ctx, args) => {
            const bad = (message) => fail("window", message, false);
            const options = args[1] ?? null;
            if (game.open) return bad("there is already a game window open");
            const update = option(options, "update"), draw = option(options, "draw");
            if ((update !== null && !isCallable(update)) || (draw !== null && !isCallable(draw))) return bad("update and draw must be functions");
            const rate = num(option(options, "rate"), DEFAULT_RATE);
            if (!(rate >= 10 && rate <= 1000)) return bad("rate must be between 10 and 1000 updates per second");
            const color = option(options, "background"), background = color === null ? 0 : readColor(color);
            if (background === null) return bad('background must be a color like "#101820"');
            const fit = option(options, "fit") ?? "contain";
            if (!["contain", "expand", "none"].includes(fit)) return bad('fit must be "contain", "expand" or "none"');
            const given = option(options, "world"), sized = given ?? options;
            const width = num(option(sized, "width")), height = num(option(sized, "height"));
            const world = width >= 1 && height >= 1 ? { width, height } : null;
            if (given !== null && !world) return bad("world must be {width, height}");

            const env = vm.host.env, fixed = Number((typeof env === "function" ? env("KARAKURI_FRAME_TIME") : env?.KARAKURI_FRAME_TIME) ?? 0);
            game = new Game(vm, { update, draw, background, fit, world, rate, fixed });
            game.open = true;
            vm.host.onGame?.(game);   // pruebas
            const view = args[0] ?? element(vm, "column", null, []);
            const closed = openView(vm, [view, options], false, "karakuri.window", game);
            if (closed === false) game.close();
            return closed;
        },
        image: (ctx, args) => {
            const path = args[0], smooth = option(args[1], "smooth");
            if (typeof path !== "string") return fail("image", "give the path of a PNG or JPEG");
            if (vm.nested) return fail("image", `load ${path} before opening the window: in the browser it takes a while to arrive`);
            const load = async () => {
                if (!globalThis.createImageBitmap) throw new Error("only in a browser");
                const response = await fetch(vm.host.url ? vm.host.url(path) : path);
                if (!response.ok) throw new Error(`could not open ${path}`);
                const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: "none" })
                    .catch(() => { throw new Error(`${path}: it is not a PNG or a JPEG`); });
                return images.add(bitmap, bitmap.width, bitmap.height, smooth === null || smooth === true);
            };
            return new Waiter(load().catch((e) => fail("image", e.message)), { auto: true, label: "image" });
        },
        pixels: (ctx, args) => {
            const rows = Array.isArray(args[0]) ? args[0] : [], palette = args[1], height = rows.length;
            const width = rows.reduce((most, row) => Math.max(most, typeof row === "string" ? row.length : 0), 0);
            if (!width || width > MAX_SIDE || height > MAX_SIDE || !(palette instanceof KDict)) {
                return fail("pixels", "give a list of texts and an object with the color of each character");
            }
            const pixels = new Uint8Array(width * height * 4), colors = new Map();
            for (const [name, value] of palette.entries()) if (value !== null) colors.set(name, readColor(value));
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < (typeof rows[y] === "string" ? rows[y].length : 0); x++) {
                    const rgb = colors.get(rows[y][x]);
                    if (rgb === undefined) continue;
                    if (rgb === null) return fail("pixels", 'a color must be like "#ffcc00"');
                    pixels.set([rgb >> 16, rgb >> 8 & 255, rgb & 255, 255], (y * width + x) * 4);
                }
            }
            return images.add(pixels, width, height, false);
        },
        cut: (ctx, args) => {
            const at = [0, 1, 2, 3, 4].map((i) => Math.trunc(num(args[i], -1)));
            if (at.some((n) => n < 0)) return fail("cut", "use cut(sprite, x, y, width, height)");
            try { return images.cut(...at); } catch (e) { return fail("cut", e.message); }
        },
        size: (ctx, args) => {
            const sprite = num(args[0]) >= 1 ? images.sprites[Math.trunc(args[0])] : null;
            return sprite ? KDict.from([["width", sprite.width], ["height", sprite.height]]) : null;
        },

        sprite: (ctx, args) => {
            const sprite = canDraw("sprite") && spriteOf(args[0], "sprite");
            if (!sprite) return null;
            const scale = num(args[4], 1);
            game.batch.add(sprite, num(args[1]), num(args[2]), sprite.width * scale, sprite.height * scale, num(args[3]), colorOf(args[6]), num(args[5], 1));
            return null;
        },
        sprites: (ctx, args) => {
            const sprite = canDraw("sprites") && spriteOf(args[0], "sprites");
            if (!sprite) return null;
            const [, xs, ys, angles, scales, opacities] = args;
            if (!Array.isArray(xs) || !Array.isArray(ys)) return fail("sprites", "xs and ys must be lists of numbers");
            const lists = [xs, ys, angles, scales, opacities].filter(Array.isArray), count = Math.min(...lists.map((l) => l.length));
            const column = (v, fallback) => {
                const same = num(v, fallback);
                return Array.isArray(v) ? (i) => num(v[i], same) : () => same;
            };
            const angle = column(angles, 0), size = column(scales, 1), opacity = column(opacities, 1), { batch } = game;
            for (let i = 0; i < count && !batch.full; i++) {
                const scale = size(i);
                batch.add(sprite, num(xs[i]), num(ys[i]), sprite.width * scale, sprite.height * scale, angle(i), 0xffffff, opacity(i));
            }
            return null;
        },
        rect: (ctx, args) => {
            if (!canDraw("rect")) return null;
            const width = num(args[2]), height = num(args[3]);
            game.batch.add(images.sprites[0], num(args[0]) + width / 2, num(args[1]) + height / 2, width, height, 0, colorOf(args[4]), num(args[5], 1));
            return null;
        },
        circle: (ctx, args) => {
            if (!canDraw("circle")) return null;
            const size = num(args[2]) * 2;
            game.batch.add(images.sprites[images.circle()], num(args[0]), num(args[1]), size, size, 0, colorOf(args[3]), num(args[4], 1));
            return null;
        },
        line: (ctx, args) => {
            if (!canDraw("line")) return null;
            const [x1, y1, x2, y2] = [0, 1, 2, 3].map((i) => num(args[i]));
            game.batch.add(images.sprites[0], (x1 + x2) / 2, (y1 + y2) / 2, Math.hypot(x2 - x1, y2 - y1), num(args[4], 1),
                Math.atan2(y2 - y1, x2 - x1), colorOf(args[5]), num(args[6], 1));
            return null;
        },
        camera: (ctx, args) => {
            if (!canDraw("camera")) return null;
            game.resetCamera();
            if (typeof args[0] !== "number") return null;
            game.batch.camera(args[0], num(args[1]), num(args[2], 1) * game.scale,
                game.left + game.viewWidth * game.scale / 2, game.top + game.viewHeight * game.scale / 2);
            return null;
        },
        view: () => KDict.from([["width", game.viewWidth], ["height", game.viewHeight]]),

        down: (ctx, args) => key(args)?.down ?? false,
        pressed: (ctx, args) => key(args)?.pressed ?? false,
        released: (ctx, args) => key(args)?.released ?? false,
        mouse: () => KDict.from(Object.entries(game.input.mouse)),
        stats: () => KDict.from(Object.entries({ ...game.timing.summary(), frames: game.timing.frames, updates: game.timing.steps,
            sprites: game.sprites, draw_calls: game.drawCalls, width: game.width, height: game.height })),
    };
};

export default { name: "karakuri", functions };
