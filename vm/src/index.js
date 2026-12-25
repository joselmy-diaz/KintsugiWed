// VM de Kintsugi en JavaScript: ejecuta los .kbc que compila kintsugictl.
//
//   import { VM } from "./src/index.js";
//   const vm = new VM({ write: (t) => salida.append(t) });
//   vm.load(await (await fetch("app.pz.kbc")).arrayBuffer());
//   await vm.run();

export { VM, OP, VERSION, readDebugMap } from "./vm.js";
export { loadKbc, KbcError, BYTECODE_VERSION } from "./kbc.js";
export * from "./values.js";
export { standardPlugins } from "./plugins/index.js";
export { createDaemonPlugin, DaemonConnection } from "./plugins/daemon.js";
