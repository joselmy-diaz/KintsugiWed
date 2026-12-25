// Pasos fijos y teclas (timing.c e input.c de Karakuri).

const MAX_STEPS = 8;     // por frame: si no llega, el juego va más lento
const TIMES = 1024;

export class Timing {
    constructor(rate, fixed = 0) {
        this.step = 1 / rate;
        this.fixed = fixed > 0 && fixed <= 1 ? fixed : 0;   // KARAKURI_FRAME_TIME: pruebas
        this.pending = this.frames = this.steps = 0;
        this.times = [];
    }
    /** Cuántos pasos tocan en este frame. */
    advance(dt) {
        if (dt > 0) this.times[this.frames % TIMES] = dt * 1000;
        this.frames++;
        this.pending += this.fixed || dt;
        let steps = Math.trunc(this.pending / this.step + 1e-6);
        if (steps > MAX_STEPS) {
            steps = MAX_STEPS;
            this.pending = 0;
        } else this.pending = Math.max(0, this.pending - steps * this.step);
        this.steps += steps;
        return steps;
    }
    get blend() { return Math.min(1, this.pending / this.step); }
    summary() {
        const sorted = this.times.filter((t) => t > 0).sort((a, b) => a - b), count = sorted.length;
        if (!count) return { fps: 0, frame_ms: 0, slow_ms: 0, worst_ms: 0 };
        const total = sorted.reduce((a, b) => a + b, 0);
        return { fps: 1000 * count / total, frame_ms: total / count, slow_ms: sorted[Math.trunc((count - 1) * 0.99)], worst_ms: sorted[count - 1] };
    }
}

/** Una pulsación más corta que un paso también se ve: `pressed` dura hasta que un paso la lee. */
export class Input {
    constructor() {
        this.keys = new Map();
        this.mouse = { x: 0, y: 0, down: false, pressed: false };
    }
    find(name) { return typeof name === "string" ? this.keys.get(name.toLowerCase()) : undefined; }
    key(name, down) {
        if (!name) return;
        const id = name.toLowerCase(), key = this.keys.get(id) ?? { down: false, pressed: false, released: false };
        if (down && !key.down) key.pressed = true;
        if (!down && key.down) key.released = true;
        key.down = down;
        this.keys.set(id, key);
    }
    /** Al irse el foco no llegan los keyup: se sueltan todas. */
    releaseAll() {
        for (const name of this.keys.keys()) this.key(name, false);
        this.mouse.down = false;
    }
    seen() {
        this.mouse.pressed = false;
        for (const [id, key] of this.keys) {
            key.pressed = key.released = false;
            if (!key.down) this.keys.delete(id);
        }
    }
}
