// Lo que se pinta en un frame: las imágenes, la lista de sprites y WebGL 2 (batch.c
// e images.c de Karakuri). Los sprites seguidos de la misma imagen son una llamada.

export const SIZE = 32;      // bytes por sprite: 5 floats, 4 uint16 y 4 bytes
const FLOATS = SIZE / 4, SHORTS = SIZE / 2;
const MAX_SPRITES = 1000000;

const VERTEX = `#version 300 es
layout(location = 0) in vec4 place;
layout(location = 1) in float angle;
layout(location = 2) in vec4 region;
layout(location = 3) in vec4 tint;
uniform vec2 window_size;
uniform vec2 image_size;
out vec2 at;
out vec4 color;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vec2 offset = (corner * 2.0 - 1.0) * place.zw;
    float c = cos(angle), s = sin(angle);
    vec2 position = place.xy + vec2(offset.x * c - offset.y * s, offset.x * s + offset.y * c);
    vec2 clip = position / window_size * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    at = mix(region.xy, region.zw, corner) / image_size;
    color = tint;
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
in highp vec2 at;
in vec4 color;
uniform sampler2D image;
out vec4 result;
void main() { result = texture(image, at) * color; }`;

/** Las imágenes de un programa y sus sprites (el 0 es blanco: rect y line). */
export class Images {
    constructor() {
        this.sprites = [];
        this.round = 0;
        this.add(new Uint8Array([255, 255, 255, 255]), 1, 1, false);
    }
    /** source: RGBA (Uint8Array) o lo que acepte texImage2D. Da el número del sprite. */
    add(source, width, height, smooth) {
        return this.sprites.push({ image: { source, width, height, smooth }, x: 0, y: 0, width, height }) - 1;
    }
    cut(id, x, y, width, height) {
        const from = this.sprites[id];
        if (!id || !from) throw new Error(`there is no sprite ${id}`);
        if (width < 1 || height < 1 || x > from.width - width || y > from.height - height) {
            throw new Error(`${x}, ${y}, ${width}x${height} is outside the ${from.width}x${from.height} image`);
        }
        return this.sprites.push({ image: from.image, x: from.x + x, y: from.y + y, width, height }) - 1;
    }
    /** Un círculo blanco con el borde difuminado en un píxel. */
    circle() {
        if (this.round) return this.round;
        const size = 64, pixels = new Uint8Array(size * size * 4).fill(255);
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const inside = Math.min(1, Math.max(0, size / 2 - Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2)));
                pixels[(y * size + x) * 4 + 3] = Math.round(inside * 255);
            }
        }
        return this.round = this.add(pixels, size, size, true);
    }
}

export class Batch {
    constructor() {
        this.grow(256);
        this.begin();
    }
    grow(capacity) {
        const bytes = new Uint8Array(capacity * SIZE);
        if (this.bytes) bytes.set(this.bytes);
        this.capacity = capacity;
        this.bytes = bytes;
        this.floats = new Float32Array(bytes.buffer);
        this.shorts = new Uint16Array(bytes.buffer);
    }
    begin() {
        this.count = 0;
        this.runs = [];
        this.camera(0, 0, 1, 0, 0);
    }
    camera(x, y, zoom, left, top) { Object.assign(this, { x, y, zoom, left, top }); }
    get full() { return this.count >= MAX_SPRITES; }

    add(sprite, x, y, width, height, angle, rgb, opacity) {
        if (!(opacity > 0) || !Number.isFinite(x + y + width + height + angle) || this.full) return;
        if (opacity > 1) opacity = 1;
        let run = this.runs.at(-1);
        if (run?.image !== sprite.image) this.runs.push(run = { image: sprite.image, first: this.count, count: 0 });
        if (this.count === this.capacity) this.grow(this.capacity * 2);
        const { floats, shorts, bytes, zoom } = this, f = this.count * FLOATS, s = this.count * SHORTS + 10, b = this.count * SIZE + 28;
        floats[f] = (x - this.x) * zoom + this.left;
        floats[f + 1] = (y - this.y) * zoom + this.top;
        floats[f + 2] = width * 0.5 * zoom;
        floats[f + 3] = height * 0.5 * zoom;
        floats[f + 4] = angle;
        shorts[s] = sprite.x;
        shorts[s + 1] = sprite.y;
        shorts[s + 2] = sprite.x + sprite.width;
        shorts[s + 3] = sprite.y + sprite.height;
        bytes[b] = (rgb >> 16 & 255) * opacity + 0.5;   // premultiplicado
        bytes[b + 1] = (rgb >> 8 & 255) * opacity + 0.5;
        bytes[b + 2] = (rgb & 255) * opacity + 0.5;
        bytes[b + 3] = 255 * opacity + 0.5;
        run.count++;
        this.count++;
    }
}

/** Pinta en un <canvas>. Lanza Error si no hay WebGL 2. */
export function createPainter(canvas) {
    const gl = canvas.getContext("webgl2", { alpha: false, depth: false, antialias: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("a game needs WebGL 2, and this browser does not give it (is hardware acceleration off?)");
    let program, sizeAt, imageAt, buffer, textures;

    const prepare = () => {
        program = gl.createProgram();
        for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
            const shader = gl.createShader(kind);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
            throw new Error(`WebGL could not prepare the game: ${gl.getProgramInfoLog(program)}`);
        }
        sizeAt = gl.getUniformLocation(program, "window_size");
        imageAt = gl.getUniformLocation(program, "image_size");
        textures = new Map();
        buffer = gl.createBuffer();
        gl.bindVertexArray(gl.createVertexArray());
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        for (let i = 0; i < 4; i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribDivisor(i, 1);
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(program);
    };
    const bind = (image) => {
        const had = textures.get(image);
        gl.bindTexture(gl.TEXTURE_2D, had ?? null);
        if (had) return;
        const texture = gl.createTexture(), filter = image.smooth ? gl.LINEAR : gl.NEAREST;
        textures.set(image, texture);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !image.premultiplied);
        if (image.source instanceof Uint8Array) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, image.width, image.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, image.source);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image.source);
        }
    };
    prepare();
    // El navegador puede quitar la GPU a la página (al suspender el equipo): se vuelve a empezar.
    const lost = (e) => e.preventDefault();
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", prepare);

    return {
        draw(batch, width, height, background) {
            if (gl.isContextLost()) return;
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor((background >> 16 & 255) / 255, (background >> 8 & 255) / 255, (background & 255) / 255, 1);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (!batch.count) return;
            gl.uniform2f(sizeAt, width, height);
            gl.bufferData(gl.ARRAY_BUFFER, batch.bytes.subarray(0, batch.count * SIZE), gl.STREAM_DRAW);
            for (const { image, first, count } of batch.runs) {
                const base = first * SIZE;
                bind(image);
                gl.uniform2f(imageAt, image.width, image.height);
                gl.vertexAttribPointer(0, 4, gl.FLOAT, false, SIZE, base);
                gl.vertexAttribPointer(1, 1, gl.FLOAT, false, SIZE, base + 16);
                gl.vertexAttribPointer(2, 4, gl.UNSIGNED_SHORT, false, SIZE, base + 20);
                gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, SIZE, base + 28);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
            }
        },
        close() {
            canvas.removeEventListener("webglcontextlost", lost);
            canvas.removeEventListener("webglcontextrestored", prepare);
            gl.getExtension("WEBGL_lose_context")?.loseContext();
        },
    };
}
