# Trama para el DOM

El plugin `trama` de la VM web (`../vm`): las interfaces de un `.pz`
(`trama.window`, el markup `<column>...</column>`, componentes, utilidades
de estilo y temas) se pintan como HTML y CSS en el navegador. El HTML y el
CSS son los de TramaWeb (`../server`), así que se ve igual que allí, y la
validación da los mismos errores que la Trama de C.

```js
import { VM } from "../vm/src/index.js";
import trama from "./src/index.js";

const vm = new VM({ plugins: { trama }, host: { mount: document.getElementById("app") } });
vm.load(await (await fetch("app.pz.kbc")).arrayBuffer());
await vm.run();     // termina cuando se cierra la ventana (exit() o trama.window acaba)
```

Para probar un `.pz`:

```sh
kintsugictl -i app.pz                     # app.pz.kbc
node trama/bin/serve.js                   # http://127.0.0.1:8090 (--root, --port)
# y abrir http://127.0.0.1:8090/trama/index.html?kbc=/ruta/app.pz.kbc
# más corto: node bin/kintsugi-web.js app.pz (compila y da http://127.0.0.1:8090/app)
```

`index.html` acepta `?theme=nord`, `?arg=...` (para `args()`) y, para usar
el demonio de otra máquina, `?gateway=wss://casa:7443/#token=TOKEN` (ver
`../gateway/README.md`; el token va tras `#` para que no llegue al
servidor, y la página lo quita de la barra).

## Lo que da el anfitrión (`host`)

| Clave | Para qué |
|---|---|
| `mount` | Elemento donde se monta la ventana (por defecto `document.body`, y entonces ocupa la página entera; en otro, el `width` y `height` del programa) |
| `url(src)` | Dirección de imágenes y videos (`<image src>`) |
| `readFile(ruta)` | Leer el tema de un archivo (`theme: "mi.conf"`) |
| `theme` | Tema por defecto si el script no da uno |
| `page` | La ventana del navegador, para las rutas. `null`: no tocar la dirección (una app dentro de otra página) |
| `onView(view)` | Recibe la vista (las pruebas la usan sin DOM) |

Sin DOM (Node) la ventana se construye igual y se cierra tras
`TRAMA_FRAMES` cuadros (o uno si nadie la mira): así se prueba.

## Funciones

| Función | En la web |
|---|---|
| `element`, `each`, `watch`, `markup`, `check`, `validate`, `measure`, `replay`, `match` |
| `route`, `go`, `back`, `forward` | Igual que en C, con la dirección del navegador: `index.html?kbc=app.pz.kbc#/notes/3`. Recargar conserva la ruta, no las variables del programa. `back` y `forward` cambian la ruta un momento después | Igual que en C |
| `window(App, opciones)` | Monta `App` en `host.mount`. `title`, `width`, `height`, `theme`, `onframe`, `max_fps`, `frames`. Devuelve una espera que termina al cerrar |
| `screen(App, opciones)` | Igual, a pantalla completa |
| `parse`, `load`, `components` | Todavía no: dan `{error: "the .trama parser is not available in the web version yet"}` |

Los manejadores de eventos pueden usar `await` (corren con
`vm.callTask`). Tras cada evento, si cambió el estado (`vm.stateVersion`)
la vista se rehace y el DOM se actualiza con un morph, como TramaWeb.

## Archivos

| Archivo | Qué hace | Viene de |
|---|---|---|
| `src/index.js` | El plugin | `trama_plugin.c` |
| `src/node.js` | Nodos y componentes | `tk_node.c`, `tk_values.c` |
| `src/markup.js` | Atributos, utilidades y validación | `markup.c`, `markup_utilities.c`, `ui_style.c` |
| `src/order.js` | El orden de los atributos: gana la última utilidad | `tk_order.c` |
| `src/input_type.js` | Los `type` de `<input>`: qué se escribe y cuándo vale | `input_type.c` |
| `src/ansi.js` | Los colores de `<text ansi>` | `ansi.c` |
| `src/theme.js` | Temas, colores derivados y contraste | `theme.c` |
| `src/document.js` | Árbol → documento; `trama.markup` | `tk_document.c` |
| `src/render.js` | Documento → HTML y el CSS de TramaWeb | `web_app.c`, `web_client.c` |
| `src/view.js` | Vista, eventos y `watch` | `tk_view.c`, `tk_events.c`, `tk_watch.c` |
| `src/dom.js` | Montar en el DOM, ratón, menú, lienzos | `web_client.c` |
| `src/morph.js` | Llevar el DOM al HTML nuevo; un `id` es el mismo elemento aunque se mueva | `web_client.c` |
| `src/motion.js` | `layout`, `enter-expand`, `exit-*`, `trama.replay` | `ui.c`, `animation.c` |
| `src/gestures.js` | `drag`, `resize`, arrastrar y soltar | `ui.c` |
| `src/fields.js` | Lo que se escribe en los campos, `onChange`, `onSubmit` | `ui.c` |
| `src/routes.js` | Las rutas: la dirección y el historial | `tk_route.c` |
| `src/keys.js` | Teclas, foco y ventanas modales | `ui.c` |
| `src/format.js` | `%g`, `float` y lectura de números como en C | |

Si cambia una utilidad, un tema o el HTML de TramaWeb, hay que cambiarlo
aquí también: `WebTrama` compara con los `.esperado` de la versión en C.

## Pruebas

```sh
node trama/tests/run_trama.js [kintsugictl]
```

En CTest: `WebTrama`. Compara los `tests/scripts/*.pz` con su `.esperado` (lo que
imprime la Trama de C) y prueba sin navegador los eventos, los campos, los tipos
de `<input>` y el HTML. Lo que solo pasa en un navegador (`morph.js`, `motion.js`,
`gestures.js`, `fields.js`, `keys.js`) no tiene prueba automática.

## Falta

- El parser de `.trama` (`trama.load`, `trama.parse`, `<outlet>`).
- `<textarea colors>`: el texto se ve, sin sus colores.
- De `trama.window`: `widget`, `transparent` y `vsync` son del escritorio.
- Las fechas y las horas se escriben con el campo del navegador, en su formato.
