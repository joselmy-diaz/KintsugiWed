// Todos los plugins de la VM web, para Node y las pruebas: los de siempre (core.js)
// y los opcionales, ya cargados. Otros (trama, fs del navegador) los añade el
// anfitrión con new VM({plugins: {...}}). Una página no importa este archivo: baja
// los opcionales que nombra el programa (pluginsNamed en core.js).

import { registeredPlugins } from "./core.js";
import parallel from "./parallel.js";
import http from "./http.js";
import pick from "./pick.js";

Object.assign(registeredPlugins, { parallel, http, pick });

export const standardPlugins = registeredPlugins;
