// Plugins que trae la VM web. Otros (trama, fs del navegador) los añade el
// anfitrión con new VM({plugins: {...}}). daemon va siempre: sin
// daemon.connect se porta como el de C sin demonio (avisa y da null).

import console from "./console.js";
import math from "./math.js";
import main from "./main.js";
import vm from "./vm.js";
import daemon from "./daemon.js";
import parallel from "./parallel.js";
import http from "./http.js";

export const standardPlugins = { console, math, main, vm, daemon, parallel, http };
