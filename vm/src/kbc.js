// Lector del bytecode de Kintsugi (.kbc, formato v7) y de la serialización
// binaria de DataCore (kit/DataCore/src/serializer.c), en JavaScript.
//
//   "KINT" (u32 LE) | versión (u32 LE) | cabecera (valor de DataCore) | código
//
// Los operandos del código son valores de DataCore ([tipo][datos]) o una
// referencia hacia atrás (BC_OPERAND_REF + varint con la distancia hasta el
// byte de tipo del mismo operando escrito antes).

import { KDict, KTime, KEntry } from "./values.js";

export const KINTSUGI_MAGIC = 0x4b494e54;   // "KINT"
// Se leen los .kbc de esta versión y los anteriores hasta MIN_VM_VERSION
// (las mismas reglas que kit/vm/include/bytecode.h de Kintsugi).
export const BYTECODE_VERSION = 10;
export const MIN_VM_VERSION = 8;
export const BC_OPERAND_REF = 0x7e;

export const TYPE = Object.freeze({
    NULL: 0, BOOL_F: 1, BOOL_T: 2, NUM: 3, NUMFL: 4, TIME: 5, ENTRY: 6, STRING: 7,
    ARRAY: 8, AVL_TREE: 9, HASH_TABLE: 10, BUFFER: 12,
});

const MAX_DEPTH = 64;
const decoder = new TextDecoder("utf-8");

export class KbcError extends Error {}

/** Cursor sobre los bytes (como DcBuffer: `pos` es el tail). */
export class Reader {
    constructor(bytes, pos = 0) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.pos = pos;
    }
    get length() { return this.bytes.length; }
    need(n) { if (this.pos + n > this.bytes.length) throw new KbcError("truncated bytecode"); }
    u8() { this.need(1); return this.bytes[this.pos++]; }
    i8() { this.need(1); return this.view.getInt8(this.pos++); }
    u16() { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
    u32() { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
    i32() { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
    f64() { this.need(8); const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
    raw(n) { this.need(n); const b = this.bytes.subarray(this.pos, this.pos + n); this.pos += n; return b; }

    /** Varint de hasta 64 bits como BigInt. */
    varintBig() {
        let v = 0n;
        for (let shift = 0n; shift < 70n; shift += 7n) {
            const byte = this.u8();
            if (shift === 63n && (byte & 0x7e)) throw new KbcError("varint overflow");
            v |= BigInt(byte & 0x7f) << shift;
            if (!(byte & 0x80)) return v;
        }
        throw new KbcError("varint too long");
    }
    /** Varint como Number (longitudes y distancias: caben de sobra). */
    varint() {
        let v = 0, mul = 1;
        for (let i = 0; i < 10; i++) {
            const byte = this.u8();
            v += (byte & 0x7f) * mul;
            if (!(byte & 0x80)) return v;
            mul *= 128;
        }
        throw new KbcError("varint too long");
    }
    length_() {
        const n = this.varint();
        if (n > this.bytes.length - this.pos) throw new KbcError("length past the end");
        return n;
    }
    text() { return decoder.decode(this.raw(this.length_())); }
}

/** Entero con zigzag (dc_unzigzag), como Number. */
function unzigzag(z) {
    const v = (z >> 1n) ^ -(z & 1n);
    return Number(v);
}

/** Un valor de DataCore cuyo byte de tipo ya se leyó (dc_deserialize). */
export function deserialize(r, type, depth = 0) {
    if (depth > MAX_DEPTH) throw new KbcError("value nested too deep");
    switch (type & 0xff) {
        case TYPE.NULL: return null;
        case TYPE.BOOL_F: return false;
        case TYPE.BOOL_T: return true;
        case TYPE.NUM: return unzigzag(r.varintBig());
        case TYPE.NUMFL: return r.f64();
        case TYPE.STRING: return r.text();
        case TYPE.ARRAY: {
            const n = r.varint();
            if (n > r.length - r.pos) throw new KbcError("array past the end");
            const out = [];
            for (let i = 0; i < n; i++) out.push(deserialize(r, r.i8(), depth + 1));
            return out;
        }
        case TYPE.AVL_TREE:
        case TYPE.HASH_TABLE: {
            const n = r.varint();
            if (n > r.length - r.pos) throw new KbcError("object past the end");
            const d = new KDict(type === TYPE.AVL_TREE ? "tree" : "table");
            for (let i = 0; i < n; i++) {
                const key = r.text();
                d.put(key, deserialize(r, r.i8(), depth + 1));
            }
            return d;
        }
        case TYPE.ENTRY: {
            const key = r.text();
            return new KEntry(key, deserialize(r, r.i8(), depth + 1));
        }
        case TYPE.TIME: {
            const sec = unzigzag(r.varintBig());
            const nsec = r.varint();
            return new KTime(sec, nsec);
        }
        case TYPE.BUFFER: return r.raw(r.length_()).slice();
        default: throw new KbcError(`unknown value type ${type & 0xff}`);
    }
}

/** Un valor con su byte de tipo (dc_deserialize_any). */
export function deserializeAny(r) { return deserialize(r, r.i8()); }

/**
 * Un operando del código en `pos` (su byte de tipo). Devuelve [valor, fin].
 * Sigue BC_OPERAND_REF hasta el operando escrito antes.
 */
export function readOperand(bytes, pos) {
    const r = new Reader(bytes, pos);
    const type = r.u8();
    if (type !== BC_OPERAND_REF) {
        const value = deserialize(r, type);
        return [value, r.pos];
    }
    const distance = r.varint();
    const end = r.pos;
    if (distance === 0 || distance > pos) throw new KbcError("bad operand reference");
    const target = pos - distance;
    if (bytes[target] === BC_OPERAND_REF) throw new KbcError("reference to a reference");
    const t = new Reader(bytes, target + 1);
    return [deserialize(t, bytes[target]), end];
}

/**
 * Carga un .kbc: { header, code, version }. `code` es el bytecode (lo que va
 * tras la cabecera); los saltos y las funciones se cuentan desde su principio.
 */
export function loadKbc(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length < 8) throw new KbcError("file too small to be a .kbc");
    const r = new Reader(bytes);
    if (r.u32() !== KINTSUGI_MAGIC) throw new KbcError("not a Kintsugi bytecode file (bad magic)");
    const version = r.u32();
    const reads = `this VM reads v${MIN_VM_VERSION} to v${BYTECODE_VERSION}`;
    if (version > BYTECODE_VERSION) {
        throw new KbcError(`bytecode version ${version} needs a newer Kintsugi (${reads}); update the web VM`);
    }
    if (version < MIN_VM_VERSION) {
        throw new KbcError(`bytecode version ${version} is too old (${reads}); compile the .pz again`);
    }
    const header = deserializeAny(r);
    if (!(header instanceof KDict)) throw new KbcError("the bytecode header is not an object");
    return { header, version, code: bytes.subarray(r.pos) };
}
