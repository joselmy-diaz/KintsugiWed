#!/usr/bin/env node
// kintsugi-vm FILE.kbc: ejecuta un .kbc con la VM en JavaScript (Node).
import { readFileSync } from "node:fs";
import { VM, KbcError } from "../src/index.js";

const file = process.argv[2];
// kintsugi-vm FILE.kbc -- a b: args() en el script.
const dashes = process.argv.indexOf("--", 3);
const scriptArgs = dashes > 0 ? process.argv.slice(dashes + 1) : [];
if (!file || file === "--help" || file === "-h") {
    process.stdout.write("usage: kintsugi-vm FILE.kbc [-- ARGS...]\nRuns Kintsugi bytecode (compile it with: kintsugictl -i FILE.pz)\n");
    process.exit(file ? 0 : 2);
}
let bytes;
try {
    bytes = readFileSync(file);
} catch (e) {
    process.stderr.write(`kintsugi-vm: cannot read ${file}: ${e.message}\n`);
    process.exit(1);
}
const vm = new VM({
    host: { readFile: (path) => readFileSync(path, "utf8"), env: process.env, args: scriptArgs },
});
try {
    vm.load(bytes);
} catch (e) {
    if (!(e instanceof KbcError)) throw e;
    process.stderr.write(`kintsugi-vm: ${file}: ${e.message}\n`);
    process.exit(1);
}
const ok = await vm.run();
process.exitCode = vm.exitCode ?? (ok ? 0 : 1);
