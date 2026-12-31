// Executor de la VM de Kintsugi en JavaScript: ejecuta el mismo .kbc
// que kintsugiVm, con la semántica de kit/vm/src/engine/executor.c y core.c.
//
// - Las instrucciones corren seguidas (execute) hasta el final, un error o
//   un `await` de una espera que no ha terminado: entonces run() espera la
//   promesa sin bloquear y sigue (el AWAIT se vuelve a ejecutar y toma el
//   resultado, como vm_await_pause en C).
// - El código nativo (map, sort, un onClick) llama a funciones del programa
//   con vm.call, que ejecuta solo hasta que la función vuelve. Ahí no se
//   puede suspender: un await de algo pendiente da null con un error.
// - root guarda los módulos (console, math...) y las funciones de main; el
//   ámbito del programa es una tabla dentro de root con el nombre de la VM.

import {
    KDict, UserFunction, NativeFunction, Waiter, ScriptError, kindName, closureFunction,
    truthy, valuesEqual, concatText, chars, charCount, compareText, hiddenField,
} from "./values.js";
import { loadKbc, readOperand, KbcError } from "./kbc.js";
import { builtinMethod, pathStep, toNumber, toInt } from "./methods.js";
import { registeredPlugins } from "./plugins/core.js";

export const OP = Object.freeze({
    PUSH_NULL: 0x00, PUSH_OBJ: 0x01, POP: 0x03, DUP2: 0x04,
    ADD: 0x10, SUB: 0x11, MUL: 0x12, DIV: 0x13, MOD: 0x14, NEG: 0x15, NOT: 0x16,
    EQ: 0x17, NEQ: 0x18, LT: 0x19, GT: 0x1a, LTE: 0x1b, GTE: 0x1c, POW: 0x1d,
    LOAD_VAR: 0x30, STORE_VAR: 0x31, MAKE_ARRAY: 0x32, GET_INDEX: 0x33, DECL_VAR: 0x34,
    MAKE_OBJECT: 0x35, SET_ITEM: 0x36, LOAD_LOCAL: 0x37, STORE_LOCAL: 0x38, FOR_LOCAL: 0x39,
    FOR: 0x40, JMP: 0x41, JZ: 0x42, JNZ: 0x56, JZ_KEEP: 0x43, JNZ_KEEP: 0x4f, RETURN: 0x44, CALL: 0x45, ITER: 0x46, ENTER: 0x47,
    FUNCTIONS: 0x48, LOAD_FN: 0x49, CLOSURE: 0x4b, LOAD_CALLEE: 0x4c,
    CALL_METHOD: 0x4d, AWAIT: 0x4e,
    GET_INDEX_OR_NULL: 0x3a, CALL_SPREAD: 0x50, CALL_METHOD_SPREAD: 0x51,
    TRY: 0x52, END_TRY: 0x53, THROW: 0x54, REST: 0x55,
});

export const VERSION = "0.1.0";
const CALL_STACK_MAX = 5000;
const NO_DEPTH = -1;
const INT64_MAX = 9223372036854775807;

/** Error que para la VM (bytecode roto, MOD entre cero...). */
class Halt extends Error {}

const isSafeInt = (x) => Number.isInteger(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER;

// try / catch (kit/vm/src/engine/errors.c). Raised lleva el error hasta su
// catch, cruzando el map o la función nativa en que saltó. Stopped: un throw sin
// catch, que ya se dijo; acaba lo que se estaba ejecutando.
class Raised { constructor(value) { this.value = value; } }
class Stopped {}
const TRACE_LINES = 8, NESTED_MAX = 256;
// Instrucciones seguidas sin otro tope. No Infinity: un entero pequeño se resta
// en cada instrucción sin pasar por double.
const LONG_RUN = 1_000_000_000;

/** vm_math: dos números; si no, error y null. */
function math(vm, a, b, op) {
    if (typeof a !== "number" || typeof b !== "number") {
        vm.log("ERROR", `Arithmetic on types ${kindName(a)} and ${kindName(b)}`);
        return null;
    }
    switch (op) {
        case OP.ADD: return a + b;
        case OP.SUB: return a - b;
        case OP.MUL: return a * b;
        case OP.DIV:
            if (b === 0) { vm.log("ERROR", "Division by zero"); return null; }
            return a / b;   // 8 / 4 == 2 (entero) y 7 / 4 == 1.75, como en C
    }
    return null;
}

// FNV-1a del código: el .map tiene que ser de este .kbc (bytecode_debug.c).
function codeHash(code) {
    let h = 2166136261;
    for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code[i], 16777619) >>> 0;
    return h >>> 0;
}

/** El .kbc.map leído y comprobado, o null (no está, no vale o es de otro .kbc). */
export function readDebugMap(map, code) {
    if (!map) return null;
    try {
        const m = typeof map === "string" ? JSON.parse(map) : map;
        if (m.version !== 1 || m.code_size !== code.length || m.code_hash !== codeHash(code)) return null;
        if (!Array.isArray(m.files) || !Array.isArray(m.lines) || m.lines.length % 3 || !Array.isArray(m.functions)) return null;
        const lines = [];
        for (let i = 0; i < m.lines.length; i += 3) lines.push([m.lines[i], m.lines[i + 1], m.lines[i + 2]]);
        const names = new Map();   // posición tras la llamada -> de qué se llamó
        if (Array.isArray(m.names)) for (let i = 0; i + 1 < m.names.length; i += 2) names.set(m.names[i], String(m.names[i + 1]));
        return { files: m.files.map(String), lines, functions: m.functions.filter(Array.isArray), names };
    } catch {
        return null;
    }
}

export class VM {
    static VERSION = VERSION;

    /**
     * @param {object} options
     *   name: nombre de la VM (su ámbito en root); root: KDict compartido entre
     *   VMs; write(text): salida del programa; log(level, text): errores;
     *   plugins: módulos además de los estándar ({nombre: plugin}).
     */
    constructor(options = {}) {
        this.name = options.name || "main";
        this.root = options.root || new KDict("table");
        this.write = options.write || ((text) => globalThis.process?.stdout
            ? globalThis.process.stdout.write(text) : console.log(text.replace(/\n$/, "")));
        this.logSink = options.log || ((level, text) => {
            const line = `${level === "ERROR" ? "❌" : "⚠️ "} [${level}] ${text}`;
            if (globalThis.process?.stderr) globalThis.process.stderr.write(line + "\n");
            else console.error(line);
        });
        this.plugins = { ...registeredPlugins, ...(options.plugins || {}) };
        this.host = options.host || {};   // lo que el anfitrión da a los plugins (red, DOM...)
        this.errors = 0;
        this.life = { ended: false };      // lo comparten las VMs de fork()
        // Instrucciones que quedan (maxSteps) y si ya se acabaron; también compartido.
        this.limit = { max: Infinity, left: Infinity, over: false };
        this.stateListeners = new Set();   // a quién avisa touch()
        this.reset();
        if (!this.root.has(this.name)) this.root.put(this.name, new KDict("table"));
        this.context = this.root.get(this.name);
        this.globals = this.context;
        this.loadPlugin("main");
    }

    reset() {
        this.code = new Uint8Array(0);
        this.view = new DataView(this.code.buffer);
        this.pc = 0;
        this.stack = [];
        this.locals = [];
        this.frames = [];
        this.functions = [];
        this.operands = [];   // posición del operando -> [valor, fin]
        this.running = false;
        this.awaitCall = false;
        this.failed = null;     // el error de la espera que acaba de terminar
        this.nested = 0;
        this.tries = [];        // los try abiertos: {depth, sp, pc}
        this.tryBase = 0;       // los de antes son de quien llamó al plugin
        this.inPlugin = false;  // dentro de una función nativa
        this.active = 0;        // execute en marcha (no una espera): solo ahí hay catch
        this.stateVersion = 0;
        // exit(code): la VM se para y no vuelve a arrancar (como kvm_exit en C).
        this.exitCode = null;
    }

    /** exit(code): para la VM; run() termina bien y exitCode dice el código. */
    exit(code) {
        this.exitCode = code;
        this.running = false;
    }

    // ------------------------------------------------------------ registro

    /**
     * Errores y avisos (de los plugins también): mientras se ejecuta y hay
     * .map, con el sitio delante, como LOG_ERROR en C (vm_log.h).
     */
    log(level, text) {
        if (level === "ERROR") {
            this.raise(text);
            this.errors++;
        }
        if (this.debug && this.running && (level === "ERROR" || level === "WARN")) {
            const here = this.where(this.opPc);
            if (!here.startsWith("[")) text = `${here} ${text}${level === "ERROR" ? this.traceText() : ""}`;
        }
        this.logSink(level, text);
    }

    /**
     * Sitio de la instrucción en pc: "app.pz:12:" o "app.pz:12 (in f):" con el
     * .map; "[0042]" sin él (como vm_where en C).
     */
    where(pc = this.opPc) {
        const d = this.debug;
        pc = pc ?? 0;
        if (d && d.lines.length && pc >= d.lines[0][0]) {
            let lo = 0, hi = d.lines.length;
            while (hi - lo > 1) {
                const mid = (lo + hi) >> 1;
                if (d.lines[mid][0] <= pc) lo = mid; else hi = mid;
            }
            const [, line, file] = d.lines[lo];
            const path = d.files[file] || "";
            const base = path.slice(path.lastIndexOf("/") + 1) || "line";
            const fn = d.functions.find(([start, end]) => pc >= start && pc < end);
            return fn && fn[2] ? `${base}:${line} (in ${fn[2]}):` : `${base}:${line}:`;
        }
        return `[${String(pc).padStart(4, "0")}]`;
    }

    /** Error con su sitio, como VM_ERROR: "app.pz:12: ..." o "[0042] ...". */
    error(text, pc = this.opPc) {
        this.raise(text, pc);
        this.report(text, pc);
    }

    report(text, pc = this.opPc) {
        this.errors++;
        this.logSink("ERROR", `${this.where(pc)} ${text}${this.traceText()}`);
    }

    /** ¿Irá a un catch un error de ahora? */
    get caught() { return this.active > 0 && this.tries.length > this.tryBase; }

    /** Con un try alrededor, el error sale hacia su catch; si no, no hace nada. */
    raise(message, pc = this.opPc) {
        if (this.caught) throw new Raised(this.errorObject(message, pc));
    }

    /** Desde dónde se llamó, de dentro a fuera: ["app.pz:12 (in f)", ...]. */
    callers() {
        const places = [];
        for (let i = this.frames.length - 1; i >= 0; i--) {
            const back = this.frames[i].returnPc;
            if (back > 0) places.push(this.where(back - 1).slice(0, -1));
        }
        return places;
    }

    traceText() {
        if (!this.debug) return "";
        const places = this.callers().filter((at, i, all) => at !== all[i - 1]);
        const more = places.length > TRACE_LINES ? `\n      ... and ${places.length - TRACE_LINES} more` : "";
        return places.slice(0, TRACE_LINES).map((at) => `\n      called from ${at}`).join("") + more;
    }

    /** {message, file, line, function, trace}: lo que recibe catch (e). */
    errorObject(message, pc) {
        const e = KDict.from([["message", message]]);
        if (!this.debug) return e;
        const here = this.where(pc).slice(0, -1), [, file, line, name] = /^(.*?):(\d+)(?: \(in (.*)\))?$/.exec(here) ?? [];
        if (file !== undefined) { e.put("file", file); e.put("line", Number(line)); }
        if (name) e.put("function", name);
        e.put("trace", [here, ...this.callers().slice(0, TRACE_LINES)]);
        return e;
    }

    /** throw v: un objeto llega igual al catch; otro valor, en {message, value}. */
    throwValue(value, pc) {
        const own = value instanceof KDict ? value.get("message") : null;
        const message = typeof own === "string" ? own : concatText(value);
        if (this.caught) {
            if (value instanceof KDict) throw new Raised(value);
            const e = this.errorObject(message, pc);
            e.put("value", value);
            throw new Raised(e);
        }
        this.report(`uncaught error: ${message}`, pc);
        throw new Stopped();
    }

    /** La espera falló con un error para el programa (ScriptError): sale aquí. */
    failWait() {
        const e = this.failed;
        this.failed = null;
        if (!(e instanceof ScriptError)) return;
        if (e.thrown !== undefined) this.throwValue(e.thrown, this.opPc);
        else this.error(e.message);
    }

    /** Lleva la VM al catch de este nivel; false si es de más afuera. */
    toCatch(error, baseDepth) {
        const t = this.tries.length > this.tryBase ? this.tries[this.tries.length - 1] : null;
        if (!t || (baseDepth !== NO_DEPTH && t.depth <= baseDepth)) return false;
        while (this.frames.length > t.depth) this.leave(null);
        this.tries.pop();
        this.stack.length = Math.min(this.stack.length, t.sp);
        while (this.stack.length < t.sp) this.stack.push(null);
        this.stack.push(error.value);
        this.pc = t.pc;
        this.awaitCall = false;
        this.running = true;
        return true;
    }

    // ------------------------------------------------------------ plugins

    /** Abre un plugin: sus funciones en root (main) o como un objeto. */
    loadPlugin(name) {
        const plugin = this.plugins[name];
        if (!plugin) return false;
        const fns = typeof plugin.functions === "function" ? plugin.functions(this) : plugin.functions;
        const wrap = (key, fn) => (fn instanceof NativeFunction ? fn : new NativeFunction(fn, key));
        if (plugin.global) {
            for (const [key, fn] of Object.entries(fns)) {
                if (!this.root.has(key)) this.root.put(key, wrap(key, fn));
            }
        } else if (!this.root.has(name)) {
            const module = new KDict("tree");
            for (const [key, fn] of Object.entries(fns)) {
                module.put(key, typeof fn === "function" || fn instanceof NativeFunction ? wrap(key, fn) : fn);
            }
            this.root.put(name, module);
        }
        return true;
    }

    // ------------------------------------------------------------ carga

    /** Carga un .kbc (Uint8Array o ArrayBuffer). Lanza KbcError si no vale. */
    /**
     * Carga un .kbc. debugMap: el JSON de NOMBRE.kbc.map (texto u objeto), que
     * escribe kintsugictl junto al .kbc: con él los errores dicen "app.pz:12:".
     */
    load(input, { debugMap = null } = {}) {
        const { header, code } = loadKbc(input);
        this.reset();
        this.header = header;
        this.code = code;
        this.debug = readDebugMap(debugMap, code);
        this.view = new DataView(code.buffer, code.byteOffset, code.byteLength);
        this.operands = new Array(code.length);
        return this;
    }

    // ------------------------------------------------------------ lectura

    u8() { return this.code[this.pc++]; }
    u16() { const v = this.view.getUint16(this.pc, true); this.pc += 2; return v; }
    i32() { const v = this.view.getInt32(this.pc, true); this.pc += 4; return v; }

    /** El operando en pc (su byte de tipo), con caché por posición. */
    operand() {
        let cached = this.operands[this.pc];
        if (cached === undefined) {
            cached = readOperand(this.code, this.pc);
            this.operands[this.pc] = cached;
        }
        this.pc = cached[1];
        return cached[0];
    }

    /** Un operando para la pila: arreglos y objetos, una copia nueva cada vez. */
    freshOperand() {
        const at = this.pc;
        let cached = this.operands[at];
        if (cached === undefined) this.operands[at] = cached = readOperand(this.code, at);
        this.pc = cached[1];
        const value = cached[0];
        if (value !== null && typeof value === "object") return readOperand(this.code, at)[0];
        return value;
    }

    // ------------------------------------------------------------ pila

    push(v) { this.stack.push(v === undefined ? null : v); }
    pop() {
        if (this.stack.length === 0) throw new Halt("stack underflow");
        return this.stack.pop();
    }
    /** Los n de la cima, el primero más abajo. */
    popN(n) {
        if (n > this.stack.length) throw new Halt("stack underflow");
        if (n === 0) return [];
        const { stack } = this;
        if (n === 1) return [stack.pop()];
        const from = stack.length - n, out = stack.slice(from);
        stack.length = from;
        return out;
    }

    // Argumentos de f(a, ...b): [N][mapa de bits]; los valores marcados son
    // arreglos y cada elemento es un argumento.
    popSpread() {
        const count = this.u8(), map = this.pc;
        this.pc += (count + 7) >> 3;
        const args = [];
        this.popN(count).forEach((value, i) => {
            if ((this.code[map + (i >> 3)] >> (i & 7)) & 1 && Array.isArray(value)) for (const v of value) args.push(v);
            else args.push(value);
        });
        return args;
    }

    scope() {
        if (!(this.context instanceof KDict)) this.context = new KDict("table");
        return this.context;
    }

    localSlot(idx) {
        const f = this.frames[this.frames.length - 1];
        if (!f || idx >= f.nlocals) return -1;
        return f.localsBase + idx;
    }

    // ------------------------------------------------------------ funciones

    /** vm_enter_user_function: false si no se pudo (y no se entra). */
    enter(func, args, returnPc) {
        const callee = func;
        let env = null;
        const inner = closureFunction(func);
        if (inner) { env = func.get("__env"); func = inner; }
        if (!(func instanceof UserFunction)) return false;
        if (this.frames.length >= CALL_STACK_MAX) {
            this.log("ERROR", `CALL: call stack overflow (depth ${this.frames.length})`);
            return false;
        }
        const body = func.offset;
        if (body + 3 > this.code.length || this.code[body] !== OP.ENTER) {
            this.log("ERROR", `CALL: the function body at ${body} does not start with ENTER`);
            return false;
        }
        let nlocals = this.view.getUint16(body + 1, true);
        if (nlocals < func.params) nlocals = func.params;
        if (this.code[body + 3] === OP.REST && func.params > 0) {   // f(a, ...b): los demás, en un arreglo
            const fixed = func.params - 1, rest = args.slice(fixed);
            args = args.slice(0, fixed);
            while (args.length < fixed) args.push(null);
            args.push(rest);
        }
        const base = this.locals.length;
        for (let i = 0; i < nlocals; i++) this.locals.push(i < func.params && i < args.length ? args[i] : null);
        if (Array.isArray(env)) {
            for (let k = 0; k + 1 < env.length; k += 2) {
                const slot = toInt(env[k]);
                if (slot >= 0 && slot < nlocals) this.locals[base + slot] = env[k + 1];
            }
        }
        this.frames.push({
            returnPc, frameStart: this.stack.length, savedContext: this.context,
            localsBase: base, nlocals, callee,
        });
        this.context = null;
        this.pc = body + 3;
        return true;
    }

    leave(result) {
        const f = this.frames.pop();
        if (!f) return;
        this.stack.length = Math.min(this.stack.length, f.frameStart);
        this.locals.length = f.localsBase;
        while (this.tries.length && this.tries[this.tries.length - 1].depth > this.frames.length) this.tries.pop();
        this.context = f.savedContext;
        this.pc = f.returnPc;
        this.push(result);
    }

    /** Llama a una función nativa: fn(ctx, args, self). */
    callNative(func, args, self) {
        const ctx = { vm: this, globals: this.globals }, inPlugin = this.inPlugin;
        this.inPlugin = true;
        try {
            const r = func.fn(ctx, args, self);
            return r === undefined ? null : r;
        } catch (e) {
            if (e instanceof Halt || e instanceof Raised || e instanceof Stopped) throw e;
            this.log("ERROR", `${func.name || "function"}: ${e?.message || e}`);
            return null;
        } finally {
            this.inPlugin = inPlugin;
        }
    }

    /**
     * Llama a una función desde código nativo (vm_call): del programa, closure,
     * nativa u objeto con __call. Devuelve su resultado.
     */
    call(func, args = []) {
        let self = this.globals;
        if (func instanceof KDict && func.get("__call") instanceof NativeFunction) {
            self = func;
            func = func.get("__call");
        }
        if (func instanceof NativeFunction) {
            let r = this.callNative(func, args, self);
            if (r instanceof Waiter && r.auto) r = this.takeWaiter(r);
            return r;
        }
        if (!(func instanceof UserFunction) && !closureFunction(func)) {
            this.log("ERROR", `vm_call: the value is not a function (${kindName(func)})`);
            return null;
        }
        if (this.exitCode !== null || this.limit.over) return null;   // tras exit() no se ejecuta nada más
        if (this.nested >= NESTED_MAX) {
            this.log("ERROR", `CALL: too many functions called from inside map, forEach... (depth ${this.nested})`);
            return null;
        }
        const savedPc = this.pc, savedRunning = this.running, savedOp = this.opPc;
        // Lo que llama un plugin (o el navegador) no ve los try de fuera; un map, sí.
        const { inPlugin, tryBase } = this, isolated = inPlugin || this.active === 0;
        const baseDepth = this.frames.length, baseSp = this.stack.length;
        if (!this.enter(func, args, savedPc)) { this.pc = savedPc; return null; }
        this.nested++;
        if (isolated) this.tryBase = this.tries.length;
        this.inPlugin = false;
        let result = null;
        try {
            this.running = true;
            while (this.running && this.frames.length > baseDepth) {
                const status = this.execute(baseDepth, LONG_RUN);
                if (status === "budget") {
                    if (this.limit.left > 0) continue;
                    this.stopOver();
                }
                if (status !== "ok") break;
            }
            if (this.frames.length > baseDepth) {
                // Con exit() la función no termina: no es un error.
                // Antes salen sus marcos: sus try ya no cuentan.
                while (this.frames.length > baseDepth) this.leave(null);
                if (this.exitCode === null && !this.limit.over) this.log("ERROR", "vm_call: the function ended with an error");
            }
            if (this.stack.length > baseSp) result = this.stack[this.stack.length - 1];
            this.stack.length = baseSp;
        } catch (e) {
            if (!(e instanceof Raised) && !(e instanceof Stopped)) throw e;
            while (this.frames.length > baseDepth) this.leave(null);
            this.stack.length = baseSp;
            if (!isolated || e instanceof Raised) throw e;   // el map no sigue
        } finally {
            this.tryBase = tryBase;
            this.inPlugin = inPlugin;
            this.nested--;
            this.pc = savedPc;
            this.running = savedRunning && this.exitCode === null && !this.limit.over;
            this.opPc = savedOp;
        }
        return result;
    }

    // ------------------------------------------------------------ tareas

    /** Lo que cambia entre el programa y una tarea (vm_task en C). */
    saveState() {
        return {
            pc: this.pc, stack: this.stack, locals: this.locals, frames: this.frames,
            context: this.context, nested: this.nested,
            awaitCall: this.awaitCall, opPc: this.opPc, running: this.running,
            tries: this.tries, tryBase: this.tryBase, inPlugin: this.inPlugin, active: this.active, failed: this.failed,
        };
    }

    restoreState(s) {
        this.pc = s.pc; this.stack = s.stack; this.locals = s.locals; this.frames = s.frames;
        this.context = s.context; this.nested = s.nested;
        this.awaitCall = s.awaitCall; this.opPc = s.opPc; this.running = s.running;
        this.tries = s.tries; this.tryBase = s.tryBase; this.inPlugin = s.inPlugin; this.active = s.active; this.failed = s.failed;
    }

    /**
     * Llama a una función como una tarea propia (vm_call_task): con su pila,
     * así que puede hacer `await` sin bloquear (un onClick que espera). Corre
     * enseguida hasta que termina o espera algo pendiente; la promesa da su
     * resultado. Mientras tanto el programa y otras tareas siguen.
     */
    callTask(func, args = [], options = {}) {
        if (!(func instanceof UserFunction) && !closureFunction(func)) {
            return Promise.resolve(this.call(func, args));
        }
        if (this.exitCode !== null || this.limit.over) return Promise.resolve(null);
        const outer = this.saveState();
        this.stack = []; this.locals = []; this.frames = [];
        this.context = this.globals; this.nested = 0; this.awaitCall = false;
        this.tries = []; this.tryBase = 0; this.inPlugin = false; this.active = 0; this.failed = null;
        if (!this.enter(func, args, -1)) { this.restoreState(outer); return Promise.resolve(null); }
        const task = this.saveState();
        this.restoreState(outer);
        return this.runTask(task, options);
    }

    /**
     * Otra VM con el mismo programa y su propia pila, para un trabajo aparte
     * (plugin parallel): comparte los módulos (root) y recibe sus globales.
     */
    fork(globals) {
        const vm = Object.assign(Object.create(VM.prototype), this);
        vm.reset();
        vm.code = this.code;
        vm.view = this.view;
        vm.operands = this.operands;
        vm.functions = this.functions;
        vm.globals = vm.context = globals;
        return vm;
    }

    /** budget: instrucciones seguidas antes de dejar correr a los demás; stop(): ¿hay que dejarlo? */
    async runTask(task, { budget = LONG_RUN, stop = null } = {}) {
        for (;;) {
            const outer = this.saveState();
            this.restoreState(task);
            this.running = true;
            let status, stopped = false;
            try {
                status = this.execute(0, budget);
            } catch (e) {
                if (e instanceof Stopped) stopped = true;   // ya se dijo
                else {
                const internal = !(e instanceof Halt) && !(e instanceof KbcError) && !(e instanceof RangeError);
                this.report((internal ? "internal error: " : "") + (e?.message || String(e)));
                }
                status = "halt";
            }
            if (status === "await") {
                const w = this.stack[this.stack.length - 1];
                task = this.saveState();
                this.restoreState(outer);
                await w.promise;
                const top = task.stack.length - 1;
                if (task.awaitCall) { task.awaitCall = false; task.stack[top] = w.result; task.failed = w.error; }
                continue;
            }
            if (status === "budget" && this.limit.left <= 0) { this.stopOver(); stopped = true; }
            else if (status === "budget") {
                task = this.saveState();
                this.restoreState(outer);
                await new Promise((resolve) => setTimeout(resolve, 0));
                if (stop?.()) return null;
                continue;
            }
            const finished = status === "ok" && this.frames.length === 0;
            const result = finished && this.stack.length ? this.stack[this.stack.length - 1] : null;
            if (!finished && !stopped && this.exitCode === null) this.log("ERROR", "the task ended with an error");
            this.restoreState(outer);
            if (this.exitCode !== null || this.limit.over) this.running = false;
            return result;
        }
    }

    // ------------------------------------------------------------ globales

    /** Variable global del programa (vm_global_get): null si no está. */
    globalGet(name) { return this.globals instanceof KDict ? this.globals.get(name) : null; }
    globalHas(name) { return this.globals instanceof KDict && this.globals.has(name); }
    /**
     * El estado cambió fuera del programa (llegó un dato de la red): además de
     * subir stateVersion avisa a las vistas, que no tienen un evento detrás.
     */
    touch() {
        this.stateVersion++;
        for (const f of this.stateListeners) f();
    }

    /** Cambia una global y avisa a quien mira el estado (stateVersion). */
    globalSet(name, value) {
        this.globals.put(name, value === undefined ? null : value);
        this.stateVersion++;
    }

    /** El resultado de una espera ya terminada; si no, error y null. */
    takeWaiter(w) {
        if (w.done) return w.result;
        this.log("ERROR", "await: this wait cannot finish here (called from native code in the web VM)");
        return null;
    }

    // ------------------------------------------------------------ ejecución

    /**
     * Ejecuta el programa cargado. Devuelve una promesa que se cumple al
     * terminar: true si acabó bien (también con exit(code): ver exitCode),
     * false si se paró por un error.
     * yieldEvery: cada cuántas instrucciones deja correr al navegador;
     * maxSteps: tope de instrucciones (fuzzing, código que no es de fiar);
     * cuentan también las que se ejecutan dentro de un map, un sort o parallel.
     */
    async run(options = {}) {
        this.life.ended = false;
        this.limit.max = this.limit.left = options.maxSteps ?? Infinity;
        this.limit.over = false;
        try {
            return await this.runProgram(options);
        } finally {
            this.limit.left = Infinity;   // los eventos de después no tienen tope
            this.life.ended = true;   // lo que siga en segundo plano (parallel) se corta
        }
    }

    async runProgram({ yieldEvery = 1_000_000 }) {
        this.pc = 0;
        this.running = this.code.length > 0;
        while (this.running) {
            let status;
            if (this.limit.left <= 0) { this.stopOver(); return false; }
            try {
                status = this.execute(NO_DEPTH, yieldEvery);
            } catch (e) {
                if (e instanceof Stopped) { this.running = false; return false; }
                // Bytecode roto (lecturas fuera del código, pila vacía...): un
                // error de la VM, nunca una excepción para quien la usa.
                const internal = !(e instanceof Halt) && !(e instanceof KbcError) && !(e instanceof RangeError);
                this.report((internal ? "internal error: " : "") + (e?.message || String(e)));
                this.running = false;
                return false;
            }
            if (status === "await") {
                const w = this.stack[this.stack.length - 1];
                // Las esperas no retienen el proceso (una que nadie lee no
                // alarga el script); mientras la VM espera una, sí.
                const keep = setTimeout(() => {}, 2 ** 31 - 1);
                try { await w.promise; } finally { clearTimeout(keep); }
                if (this.awaitCall) {
                    this.awaitCall = false;
                    this.stack[this.stack.length - 1] = w.result;
                    this.failed = w.error;
                }
            } else if (status === "budget") {
                await new Promise((resolve) => setTimeout(resolve, 0));
            } else if (status === "halt") {
                return this.exitCode !== null;
            }
        }
        return !this.limit.over;
    }

    /** Se acabaron las instrucciones de maxSteps: se dice una vez y no se ejecuta nada más. */
    stopOver() {
        if (!this.limit.over) {
            this.limit.over = true;
            this.report(`the program ran more than ${this.limit.max} instructions; stopped`);
        }
        this.running = false;
    }

    /**
     * Ejecuta instrucciones hasta el final (o un error, o un await pendiente,
     * o `budget` instrucciones, o que la función de base_depth vuelva).
     * "ok" | "await" | "budget" | "halt".
     */
    execute(baseDepth, budget) {
        const active = this.active, { limit } = this;
        if (budget > limit.left) budget = limit.left;
        for (;;) {
            const start = this.budgetLeft = budget;
            this.active = active + 1;
            try {
                if (this.failed) this.failWait();
                return this.executeSome(baseDepth, budget);
            } catch (e) {
                if (!(e instanceof Raised) || !this.toCatch(e, baseDepth)) throw e;
                // Cada captura gasta: while (true) { try {...} } deja correr a los demás.
                budget = this.budgetLeft -= 1000;
                if (budget <= 0) return "budget";
            } finally {
                this.active = active;
                // Lo de una llamada anidada ya lo descontó ella; aquí, solo lo de este nivel.
                if (limit.left !== Infinity) limit.left -= start - this.budgetLeft;
            }
        }
    }

    executeSome(baseDepth, budget) {
        const code = this.code;
        // budget es una variable y no un campo (se resta en cada instrucción): al
        // salir, por donde sea, se apunta lo que queda.
        try { while (this.running) {
            if (this.pc >= code.length) { this.running = false; return "ok"; }
            if (this.pc < 0) throw new Halt(`jump outside the code (pc ${this.pc})`);
            if (--budget < 0) return "budget";
            const opPc = this.opPc = this.pc;
            const op = code[this.pc++];
            // Números literales y no OP.X: con constantes V8 hace un salto por
            // tabla; con OP.X compara uno a uno (los números son los de OP).
            switch (op) {
                case 0x00: /* PUSH_NULL */ this.stack.push(null); break;
                case 0x01: /* PUSH_OBJ */ this.push(this.freshOperand()); break;
                case 0x03: /* POP */ this.pop(); break;
                case 0x04: /* DUP2 */ {
                    const b = this.pop(), a = this.pop();
                    this.stack.push(a, b, a, b);
                    break;
                }
                case 0x10: /* ADD */ {
                    const b = this.pop(), a = this.pop();
                    if (typeof a === "number" && typeof b === "number") this.push(a + b);
                    else if (Array.isArray(a) && Array.isArray(b)) this.push(a.concat(b));
                    else if (a === null || b === null) this.push(null);
                    else if (typeof a === "string" || typeof b === "string") this.push(concatText(a) + concatText(b));
                    else this.push(math(this, a, b, OP.ADD));
                    break;
                }
                case 0x11: case 0x12: case 0x13: /* SUB, MUL, DIV */ {
                    const b = this.pop(), a = this.pop();
                    this.push(a === null || b === null ? null : math(this, a, b, op));
                    break;
                }
                case 0x14: /* MOD */ {
                    const b = this.pop(), a = this.pop();
                    if (a === null || b === null) { this.push(null); break; }
                    const ints = isSafeInt(a) && isSafeInt(b);
                    const x = ints ? a : toNumber(a), y = ints ? b : toNumber(b);
                    if (y === 0) {
                        this.error("Division by zero", opPc);
                        this.running = false;
                        return "halt";
                    }
                    if (ints) this.push(y === -1 ? 0 : x % y);
                    else { const r = x % y; this.push(Object.is(r, -0) ? 0 : r); }
                    break;
                }
                case 0x1d: /* POW, como math.pow: lo que no es un número cuenta como 0 */ {
                    const b = this.pop(), a = this.pop();
                    this.push(Math.pow(typeof a === "number" ? a : 0, typeof b === "number" ? b : 0));
                    break;
                }
                case 0x15: /* NEG */ {
                    const a = this.pop();
                    this.push(a === null ? null : typeof a === "number" ? (a === 0 ? 0 : -a) : -toNumber(a));
                    break;
                }
                case 0x16: /* NOT */ this.push(!truthy(this.pop())); break;
                case 0x17: case 0x18: /* EQ, NEQ */ {
                    const b = this.pop(), a = this.pop();
                    const eq = a === null || b === null ? a === null && b === null : valuesEqual(a, b);
                    this.push(op === OP.EQ ? eq : !eq);
                    break;
                }
                case 0x19: case 0x1a: case 0x1b: case 0x1c: /* LT, GT, LTE, GTE */ {
                    const b = this.pop(), a = this.pop();
                    if (a === null || b === null) { this.push(false); break; }
                    const text = typeof a === "string" && typeof b === "string";
                    const x = text ? compareText(a, b) : toNumber(a), y = text ? 0 : toNumber(b);
                    this.push(op === OP.LT ? x < y : op === OP.GT ? x > y : op === OP.LTE ? x <= y : x >= y);
                    break;
                }
                case 0x30: /* LOAD_VAR */ this.loadVar(opPc); break;
                case 0x31: /* STORE_VAR */ {
                    const key = this.operand();
                    const name = typeof key === "string" ? key : "";
                    const value = this.pop();
                    let target = this.context;
                    if (this.context !== this.globals) {
                        const local = this.context instanceof KDict && this.context.has(name);
                        if (!local && this.globals instanceof KDict && this.globals.has(name)) target = this.globals;
                    }
                    if (!(target instanceof KDict)) target = this.scope();
                    target.put(name, value);
                    if (target === this.globals) this.stateVersion++;
                    break;
                }
                case 0x34: /* DECL_VAR */ {
                    const key = this.operand();
                    const value = this.pop();
                    this.scope().put(typeof key === "string" ? key : "", value);
                    if (this.context === this.globals) this.stateVersion++;
                    break;
                }
                case 0x32: /* MAKE_ARRAY */ {
                    const count = this.u8();
                    const items = this.popN(count);
                    this.push(items.filter((x) => x !== null));
                    break;
                }
                case 0x35: /* MAKE_OBJECT */ {
                    const count = this.u8();
                    const pairs = this.popN(2 * count);
                    const object = new KDict("tree");
                    for (let i = 0; i < count; i++) {
                        const k = pairs[2 * i], v = pairs[2 * i + 1];
                        if (typeof k === "string" && v !== null) object.put(k, v);
                    }
                    this.push(object);
                    break;
                }
                case 0x36: /* SET_ITEM */ {
                    const value = this.pop(), key = this.pop(), container = this.pop();
                    if (Array.isArray(container) && typeof key === "number") {
                        const index = toInt(key), size = container.length;
                        if (index >= 0 && index < size) container[index] = value;
                        else if (index === size) container.push(value);
                        else this.error(`index ${index} is outside the array (it has ${size} items; use push to add one)`, opPc);
                    } else if (container instanceof KDict && typeof key === "string" && hiddenField(container, key)) {
                        this.error(`cannot change '${key}' of a function`, opPc);
                    } else if (container instanceof KDict && typeof key === "string") {
                        container.put(key, value);
                    } else {
                        this.error(`cannot assign into ${kindName(container)}`, opPc);
                    }
                    this.stateVersion++;
                    break;
                }
                case 0x33: case 0x3a: /* GET_INDEX, GET_INDEX_OR_NULL */ {
                    const index = this.pop(), array = this.pop();
                    let element = null;
                    if (array === null || index === null) {
                        this.error(`cannot read ${array === null ? "[ ] of null" : "an item with a null index"}`, opPc);
                    } else if (array instanceof KDict && typeof index === "string") {
                        element = hiddenField(array, index) ? null : array.get(index);
                    } else if (typeof array === "string" && typeof index === "number") {
                        const i = toInt(index);   // "año"[1]: el carácter
                        element = i < 0 ? null : chars(array)[i] ?? null;
                        if (element === null && op === OP.GET_INDEX) this.error(`index ${i} is outside the text (it has ${charCount(array)} characters)`, opPc);
                    } else if (!Array.isArray(array)) {
                        this.error(`cannot use [ ] on ${kindName(array)}`, opPc);
                    } else {
                        const i = toInt(index);
                        if (i < 0 || i >= array.length) {
                            // a[i] ?? b y a[i]?.b: null, sin error.
                            if (op === OP.GET_INDEX) this.error(`index ${i} is outside the array (it has ${array.length} items)`, opPc);
                        } else {
                            element = array[i];
                        }
                    }
                    this.push(element);
                    break;
                }
                case 0x37: /* LOAD_LOCAL */ {
                    const idx = this.u16();
                    const slot = this.localSlot(idx);
                    if (slot < 0) { this.error(`LOAD_LOCAL ${idx}: no local in this scope`, opPc); this.running = false; return "halt"; }
                    this.push(this.locals[slot]);
                    break;
                }
                case 0x38: /* STORE_LOCAL */ {
                    const idx = this.u16();
                    const slot = this.localSlot(idx);
                    const value = this.pop();
                    if (slot < 0) { this.error(`STORE_LOCAL ${idx}: no local in this scope`, opPc); this.running = false; return "halt"; }
                    this.locals[slot] = value;
                    break;
                }
                case 0x40: case 0x39: /* FOR, FOR_LOCAL */ {
                    let name = null, slot = -1;
                    if (op === OP.FOR) name = this.operand();
                    else slot = this.localSlot(this.u16());
                    const exit = this.i32();
                    const sp = this.stack.length;
                    if (sp < 2 || (op === OP.FOR_LOCAL && slot < 0)) throw new Halt("for: bad loop state");
                    const array = this.stack[sp - 2], index = this.stack[sp - 1];
                    const i = Number.isInteger(index) ? index : 0;
                    if (!Array.isArray(array) || i >= array.length) {
                        this.pc += exit;
                    } else {
                        if (op === OP.FOR) {
                            this.scope().put(typeof name === "string" ? name : "", array[i]);
                            if (this.context === this.globals) this.stateVersion++;
                        } else {
                            this.locals[slot] = array[i];
                        }
                        this.stack[sp - 1] = i + 1;
                    }
                    break;
                }
                case 0x55: /* REST */ break;
                case 0x52: /* TRY */ {
                    const off = this.i32();
                    this.tries.push({ depth: this.frames.length, sp: this.stack.length, pc: this.pc + off });
                    break;
                }
                case 0x53: /* END_TRY */ if (this.tries.length > this.tryBase) this.tries.pop(); break;
                case 0x54: /* THROW */ this.throwValue(this.pop(), opPc); break;
                case 0x47: /* ENTER */ this.pc += 2; break;
                case 0x48: /* FUNCTIONS */ {
                    const count = this.u16();
                    const table = [];
                    for (let i = 0; i < count; i++) {
                        const rel = this.i32(), params = this.u8(), flags = this.u8();
                        const name = flags & 1 ? this.operand() : null;
                        table.push([rel, params, name]);
                    }
                    for (const [rel, params, name] of table) {
                        const fn = new UserFunction(this.pc + rel, params, typeof name === "string" ? name : "");
                        this.functions.push(fn);
                        if (typeof name === "string" && this.globals instanceof KDict) this.globals.put(name, fn);
                    }
                    break;
                }
                case 0x49: /* LOAD_FN */ {
                    const idx = this.u16();
                    if (idx >= this.functions.length) { this.error(`LOAD_FN ${idx}: there is no such function`, opPc); this.running = false; return "halt"; }
                    this.push(this.functions[idx]);
                    break;
                }
                case 0x46: /* ITER */ {
                    const value = this.pop();
                    if (Array.isArray(value)) { this.push(value); break; }
                    let items = [];
                    if (value instanceof KDict) items = value.keys().filter((k) => !hiddenField(value, k));
                    else if (typeof value === "string") items = chars(value);
                    else if (Number.isInteger(value)) { for (let k = 0; k < value; k++) items.push(k); }
                    else this.error(`for: cannot iterate over a value of type ${kindName(value)}`, opPc);
                    this.push(items);
                    break;
                }
                case 0x41: /* JMP */ { const off = this.i32(); this.pc += off; break; }
                case 0x42: /* JZ */ { const off = this.i32(); if (!truthy(this.pop())) this.pc += off; break; }
                case 0x56: /* JNZ */ { const off = this.i32(); if (truthy(this.pop())) this.pc += off; break; }
                // a && b / a || b: si a decide, salta y queda; si no, se saca.
                case 0x43: case 0x4f: /* JZ_KEEP, JNZ_KEEP */ {
                    const off = this.i32();
                    if (this.stack.length === 0) throw new Halt("JZ_KEEP: empty stack");
                    if (truthy(this.stack[this.stack.length - 1]) === (op === OP.JNZ_KEEP)) this.pc += off;
                    else this.pop();
                    break;
                }
                case 0x44: /* RETURN */ {
                    const result = this.pop();
                    if (this.frames.length === 0) { this.running = false; return "ok"; }
                    this.leave(result);
                    if (baseDepth !== NO_DEPTH && this.frames.length <= baseDepth) return "ok";
                    break;
                }
                case 0x45: case 0x50: /* CALL, CALL_SPREAD */ {
                    const args = op === OP.CALL ? this.popN(this.u8()) : this.popSpread();
                    const func = this.pop();
                    const status = this.doCall(func, args, baseDepth);
                    if (status) return status;
                    break;
                }
                case 0x4d: case 0x51: /* CALL_METHOD, CALL_METHOD_SPREAD */ {
                    const name = this.operand();
                    if (typeof name !== "string") throw new Halt("CALL_METHOD: bad method name");
                    const args = op === OP.CALL_METHOD ? this.popN(this.u8()) : this.popSpread();
                    const self = this.pop();
                    if (!(self instanceof KDict)) {
                        const [found, result] = builtinMethod(this, self, name, args);
                        if (found) { this.push(result); break; }
                    }
                    const func = pathStep(self, name);
                    if (func === null && self instanceof KDict) {
                        const [found, result] = builtinMethod(this, self, name, args);
                        if (found) { this.push(result); break; }
                    }
                    if (func === null && !(self instanceof KDict)) {
                        const what = this.debug?.names.get(this.pc), kind = kindName(self);
                        this.error(!what ? `${kind} has no method '${name}'` : self === null
                            ? `'${what}' is null, so it has no method '${name}' (check where '${what}' got its value)`
                            : `'${what}' is ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}, which has no method '${name}'`, opPc);
                        this.undefinedAt = this.where(opPc);
                    }
                    const status = this.doCall(func, args, baseDepth);
                    if (status) return status;
                    break;
                }
                case 0x4b: /* CLOSURE */ {
                    const idx = this.u16(), count = this.u8();
                    const slots = [];
                    for (let i = 0; i < count; i++) slots.push(this.u16());
                    if (idx >= this.functions.length) { this.error(`CLOSURE ${idx}: there is no such function`, opPc); this.running = false; return "halt"; }
                    const values = this.popN(count);
                    const env = [];
                    for (let i = 0; i < count; i++) env.push(slots[i], values[i]);
                    const closure = new KDict("tree");
                    closure.put("__call", this.functions[idx]);
                    closure.put("__env", env);
                    this.push(closure);
                    break;
                }
                case 0x4c: /* LOAD_CALLEE */ {
                    const f = this.frames[this.frames.length - 1];
                    this.push(f ? f.callee : null);
                    break;
                }
                case 0x4e: /* AWAIT */ {
                    if (this.stack.length === 0) throw new Halt("AWAIT: empty stack");
                    const w = this.stack[this.stack.length - 1];
                    if (!(w instanceof Waiter)) break;
                    if (!w.done) {
                        if (this.nested === 0) { this.pc = opPc; return "await"; }
                        this.stack[this.stack.length - 1] = this.takeWaiter(w);
                        break;
                    }
                    this.stack[this.stack.length - 1] = w.result;
                    break;
                }
                default:
                    this.log("ERROR", `Unknown opcode: 0x${op.toString(16).padStart(2, "0").toUpperCase()} at pc=${opPc}`);
                    this.running = false;
                    return "halt";
            }
        } } finally { this.budgetLeft = budget; }
        return "ok";
    }

    /** do_call: devuelve un estado si execute tiene que volver ya. */
    doCall(func, args, baseDepth) {
        if (func instanceof UserFunction || closureFunction(func)) {
            if (!this.enter(func, args, this.pc)) this.push(null);
            return null;
        }
        let self = this.globals;
        if (func instanceof KDict && func.get("__call") instanceof NativeFunction) {
            self = func;
            func = func.get("__call");
        }
        if (!(func instanceof NativeFunction)) {
            // nada() tras "'nada' is not defined" en la misma línea: ya se dijo.
            const here = this.where(this.opPc);
            if (func !== null || here !== this.undefinedAt) {
                this.error(`cannot call ${func === null ? "null" : "a " + kindName(func)}: it is not a function`, this.opPc);
            }
            this.undefinedAt = null;
            this.push(null);
            return null;
        }
        const opPc = this.opPc;
        const result = this.callNative(func, args, self);
        this.opPc = opPc;
        if (!this.running) return "halt";
        this.push(result);
        if (result instanceof Waiter && result.auto) {
            if (!result.done && this.nested === 0) { this.awaitCall = true; return "await"; }
            this.stack[this.stack.length - 1] = this.takeWaiter(result);
        }
        void baseDepth;
        return null;
    }

    /** OP_LOAD_VAR: ruta [nombre, campo...] o [true, campo...] desde la pila. */
    loadVar(opPc) {
        let cached = this.operands[this.pc];
        if (cached === undefined) this.operands[this.pc] = cached = readOperand(this.code, this.pc);
        const path = cached[0];
        this.pc = cached[1];
        if (!Array.isArray(path)) throw new Halt("LOAD_VAR: the path is not an array");
        const n = path.length;
        const fromStack = n > 0 && path[0] === true;
        if (fromStack) {
            let current = this.pop();
            for (let i = 1; i < n && current !== null; i++) current = pathStep(current, path[i]);
            this.push(current);
            return;
        }
        const { context, globals, root } = this, key = n > 0 && typeof path[0] === "string" ? path[0] : "";
        for (let attempt = 0; attempt < 2; attempt++) {
            for (let from = 0; from < 3; from++) {
                const origin = from === 0 ? context : from === 1 ? globals : root;
                if (!(origin instanceof KDict)) continue;
                let current = origin.map.get(key);
                if (current === undefined) { if (!origin.map.has(key)) continue; current = null; }
                for (let i = 1; i < n && current !== null; i++) current = pathStep(current, path[i]);
                this.push(current);
                return;
            }
            // ¿Un módulo de un plugin que aún no se ha abierto?
            if (attempt === 0 && !this.loadPlugin(key)) break;
        }
        this.error(`'${n ? key || "?" : "?"}' is not defined (no variable or function has that name)`, opPc);
        this.undefinedAt = this.where(opPc);
        this.push(null);
    }
}

export { INT64_MAX };
