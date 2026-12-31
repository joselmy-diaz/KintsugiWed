# Trama para el DOM

El plugin `trama` de la VM web (`../vm`): las interfaces de un `.pz`
(`trama.window`, el markup `<column>...</column>`, componentes, utilidades
de estilo y temas) se pintan como HTML y CSS en el navegador. La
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
kintsugictl web app.pz --open                # lo compila y abre http://127.0.0.1:8090/app
```

La dirección acepta `?theme=nord` y `?arg=...` (para `args()`).

## Lo que da el anfitrión (`host`)

| Clave | Para qué |
|---|---|
| `mount` | Elemento donde se monta la ventana (por defecto `document.body`, y entonces ocupa la página entera; en otro, el `width` y `height` del programa) |
| `url(src)` | Dirección de imágenes y videos (`<image src>` y `srcset`). Una foto se pide al acercarse a ella; un `.svg`, enseguida |
| `readFile(ruta)` | Leer el tema de un archivo (`theme: "mi.conf"`) |
| `theme` | Tema por defecto si el script no da uno |
| `page` | La ventana del navegador, para las rutas. `null`: no tocar la dirección (una app dentro de otra página) |
| `onView(view)` | Recibe la vista (las pruebas la usan sin DOM) |

Sin DOM (Node) la ventana se construye igual y se cierra tras
`TRAMA_FRAMES` cuadros (o uno si nadie la mira): así se prueba.

## Funciones

| Función | En la web |
|---|---|
| `element`, `each`, `watch`, `markup`, `check`, `validate`, `measure`, `mouse`, `copy`, `replay`, `scroll`, `match` | Igual que en C |
| `route`, `go`, `back`, `forward` | Igual que en C, con la dirección del navegador: `/app#/notes/3`, o `/notes/3` en una página de `"/*"` de un sitio (KintsugiServer/`site`). Recargar conserva la ruta, no las variables del programa. `back` y `forward` cambian la ruta un momento después |
| `window(App, opciones)` | Monta `App` en `host.mount`. `title`, `width`, `height`, `theme`, `onframe`, `max_fps`, `frames`. Devuelve una espera que termina al cerrar |
| `screen(App, opciones)` | Igual, a pantalla completa |
| `parse`, `load`, `components` | Todavía no: dan `{error: "the .trama parser is not available in the web version yet"}` |

Los manejadores de eventos pueden usar `await` (corren con
`vm.callTask`). Tras cada evento, si cambió el estado (`vm.stateVersion`)
la vista se rehace y el DOM se actualiza con un morph. No se
espera al fotograma siguiente: al acabar cada tecla, clic, pulsación o lo que
se escribe (un oyente en `window`, el último que lo oye) se llama a
`View.flushNow()`; la rueda se junta en un fotograma y se pinta en ese mismo.
Lo que acaba más tarde (una espera, el demonio) se pinta en el fotograma
siguiente. Tras cada cambio, cada campo enseña lo que guarda su variable,
aunque su HTML no cambie (un `onChange` que rechaza lo escrito); mientras se
escribe manda el campo, salvo que el programa cambie la variable a otra cosa.

Del HTML nuevo solo se escriben los trozos que cambiaron (`changedParts` en
`dom.js`). En una lista desplazada (la rueda en un editor, una fila más o
menos) los hijos con el mismo HTML se quedan donde están, y solo se quitan y se
crean los de los bordes; con claves (`data-key`) se deja al morph. Con la
página oculta el navegador no da fotogramas: `onframe` sigue, una vez por
segundo (o menos, si el navegador frena los temporizadores), para que un
programa pueda seguir preguntando a sus módulos.

`trama.scroll(id, "top" | "bottom" | píxeles)` se hace con el DOM ya parcheado
(`scrollNow` en `view.js`), y `<scroll stick="bottom">` (`data-stick`) vuelve al
final tras cada cambio, al cambiar el tamaño y cuando carga una imagen, salvo si
la persona subió. En una página sin JavaScript (`static.js`) no hacen nada.

Los tamaños salen como en la ventana (`fillFree` en `render.js`): un `<scroll>` a lo
alto, un campo a lo ancho y lo que lleva `min-w-0` o `min-h-0` no cuentan en lo que
mide quien los contiene, siempre que el tamaño de este no dependa de lo de dentro
(`sized`: un número, o `fill` dentro de otro así). Si depende (`h-auto`), cuentan:
si no, se quedarían en nada.

## Archivos

| Archivo | Qué hace | Viene de |
|---|---|---|
| `src/index.js` | El plugin | `trama_plugin.c` |
| `src/node.js` | Nodos y componentes | `tk_node.c`, `tk_values.c` |
| `src/markup.js` | Atributos, utilidades y validación | `markup.c`, `markup_utilities.c`, `ui_style.c` |
| `src/order.js` | El orden de los atributos: gana la última utilidad | `tk_order.c` |
| `src/input_type.js` | Los `type` de `<input>`: qué se escribe y cuándo vale | `input_type.c` |
| `src/ansi.js` | Los colores y estilos de `<text ansi>`, y su cursor | `ansi.c` |
| `src/theme.js` | Temas, colores derivados y contraste | `theme.c` |
| `src/document.js` | Árbol → documento; `trama.markup` | `tk_document.c` |
| `src/render.js` | Documento → HTML y CSS | |
| `src/view.js` | Vista, eventos y `watch` | `tk_view.c`, `tk_events.c`, `tk_watch.c` |
| `src/dom.js` | Montar en el DOM, ratón, menú, lienzos | |
| `src/morph.js` | Llevar el DOM al HTML nuevo; un `id` es el mismo elemento aunque se mueva | |
| `src/motion.js` | `layout`, `enter-expand`, `exit-*`, `trama.replay` | `ui.c`, `animation.c` |
| `src/gestures.js` | `drag`, `resize`, arrastrar y soltar | `ui.c` |
| `src/fields.js` | Lo que se escribe en los campos, `onChange`, `onSubmit`; lo que enseña cada campo tras un cambio | `ui.c` |
| `src/routes.js` | Las rutas: la dirección y el historial | `tk_route.c` |
| `src/keys.js` | Teclas, foco y ventanas modales | `ui.c` |
| `src/format.js` | `%g`, `float` y lectura de números como en C | |

Si cambia una utilidad o un tema en Trama, hay que cambiarlo
aquí también: `WebTrama` compara con los `.esperado` de la versión en C.

## Pruebas

```sh
node trama/tests/run_trama.js [kintsugictl]
```

En CTest: `WebTrama`. Compara los `tests/scripts/*.pz` con su `.esperado` (lo que
imprime la Trama de C) y prueba sin navegador los eventos, los campos, los tipos
de `<input>` y el HTML.

```sh
node trama/tests/run_dom.js [kintsugictl] [segundos]   # TRAMA_BROWSER=orden del navegador
```

En CTest: `WebTramaDom`, en un Chromium o Brave sin ventana (se salta si no hay
ninguno). Lo que solo pasa con un DOM (`tests/dom/dom_cases.js`, con los
programas de `tests/dom/`): que un clic o una tecla se pinten antes del
fotograma siguiente y la rueda en el suyo, los campos que el programa cambia,
la rueda sobre un elemento que se cambió, los tamaños de `layout.pz` (los mismos que
`Trama/tests/shrink_test.c`), `trama.scroll`, `stick`, las líneas que parte un
`<textarea>`, con la rueda y las teclas de verdad (`Input.dispatch*`), algo más
dentro de la raíz, que una tecla no recorra la página, y miles de cambios al azar
(`richTree` de `random_tree.js`) comparando el DOM parcheado con el dibujado de cero.
`motion.js` y `gestures.js` siguen sin prueba propia.

## Falta

- El parser de `.trama` (`trama.load`, `trama.parse`, `<outlet>`).
- `<textarea colors>`: el texto se ve, sin sus colores.
- De `trama.window`: `widget`, `transparent` y `vsync` son del escritorio.
- Las fechas y las horas se escriben con el campo del navegador, en su formato.
