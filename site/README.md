# Una página web en Kintsugi

El sitio entero se escribe en Kintsugi: las páginas, su configuración y las
funciones que corren en el servidor.

```sh
kintsugictl web --site site/example/site.pz --open
```

`site.pz` es un programa normal que da un objeto `site`:

```js
!# import "fs"
!# export site

var visits = 0;
var site = {
    title: "My site",
    pages: {"/": "home.pz", "/notes/:id": "note.pz"},
    files: {"/public": "public"},
    api: {
        "/api/visits": request => { visits += 1; return {visits: visits}; }
    }
};
```

Al guardar un `.pz` o el `.conf` del tema, la página abierta se carga sola, en la misma ruta; si hay un error, lo enseña
y vuelve al arreglarlo. Con `public: true` hay que pedirlo, solo para trabajar en él: `kintsugictl web --site site.pz --reload`
(`host/README.md`). `port`,
`public`, `apps` y `hours` solo se leen al arrancar; si `public` cambia, el
sitio deja de contestar hasta que lo reinicies.

## La configuración

| Clave | Qué es |
|---|---|
| `title`, `description`, `lang`, `icon` | Los de las páginas; `icon`, un archivo |
| `head` | HTML tal cual para el `<head>` de todas |
| `pages` | `{"/ruta": "programa.pz"}` o `{program, title, description, head}`. Lo de `:nombre` llega en `args()` |
| `not_found` | El programa para lo que no existe (con un 404); la ruta, en `args()` |
| `files` | `{"/ruta": "carpeta"}`: lo único que se sirve de la carpeta del sitio. Las imágenes de un programa también tienen que estar ahí. No puede ser una carpeta que tenga los programas |
| `api` | `{"POST /ruta/:id": función}`; sin método, GET y POST |
| `redirects` | `{"/vieja": "/nueva"}` |
| `theme` | Un tema (`"nord"`), un `.conf`, un objeto de colores o `{light: ..., dark: ...}`: el que pida el navegador |
| `first_html` | `false`: no mandar la página ya dibujada. Se acepta, pero hoy nunca se manda (ver abajo) |
| `headers` | Cabeceras para todas las respuestas |
| `port` | 8090 si no se dice |
| `public` | `true`: sin clave. Si no, se entra como en los programas (`?key=`) |
| `domains` | Los nombres con los que se llega, detrás de un proxy: `["example.com"]` |
| `apps`, `hours` | Como las opciones; no en un sitio público |

Una clave mal escrita o un archivo que no existe se dice al arrancar. Lo que va en
la línea de órdenes gana a `site.pz`.

## Los módulos de las páginas

Lo que una página necesita del servidor lo pide a un módulo (`!# connect "./notes.pz" in notes`), igual que en una
ventana: `docs/web.md` de Kintsugi, y el ejemplo con cuentas, `notes/`. En un sitio público, al arrancar es un error que
un módulo no esté aceptado (`kintsugictl module allow`), que un `!# export` no diga `for everyone` o `for users`, o
que pida `!# permission computer`. Las cuentas (`accounts`) son de todo el sitio.

## Las funciones de `api`

Para quien no es una página de Kintsugi: otro programa, un aviso de pagos, un formulario sin JavaScript.

Reciben `{method, path, params, query, headers, body, json}` y dan:

- un objeto, una lista o un número: JSON;
- un texto: texto;
- `null`: un 404;
- `{status, body, type, headers}`: lo que se quiera (HTML: `type: "text/html"`).

Corren en el servidor con todos los plugins (`fs`, `daemon`, `http`...) y pueden
usar `await`. Van **de una en una**: una que tarda hace esperar a las demás (30 s
como mucho). Lo que guardan en variables se pierde al reiniciarse o al cambiar un
`.pz`; lo que tenga que durar, a un archivo o al demonio. `KINTSUGI_REMOTE` y su token
son para las páginas: `site.pz` no los recibe.

## En las páginas

- `!# import "http"`: `await http.get("/api/visits")`, `post`, `request`, `query`.
- `!# import "web"`: `web.go("/notes")`, `web.address()` (`{path, query, host}`) y
  `web.theme("light" | "dark" | "auto")`, que se recuerda en ese navegador. Solo
  existe en el navegador, y lo conoce este servidor: `kintsugictl check` a solas dice
  que no está instalado si no se le da `KINTSUGI_PLUGIN_PATH=site/plugin`.

## Publicarla

El servidor solo escucha en 127.0.0.1. Para que entre gente de fuera: `public: true`,
`domains` con tu nombre y delante un proxy con HTTPS (Caddy, nginx) que conserve la
cabecera `Host`. Un sitio público nunca da las apps a las
páginas. Las funciones de `api` son públicas: comprueban ellas lo que reciben y quién
puede qué, y no hay límite de peticiones por visitante (ponlo en el proxy).

## HTML y CSS de verdad

**Pendiente.** Hoy la página llega vacía y se dibuja al arrancar en el navegador: sin
JavaScript no se ve. Lo hacía el servidor de Node, que ya no está; el HTML lo sigue sabiendo
escribir `trama/src/static.js`. Lo que tendrá que hacer el de C:

La página llega **ya dibujada**: el servidor ejecuta el programa hasta que abre su
ventana y manda el HTML y su CSS en clases, con `@media` para los anchos (`md:`) y para
el tema claro y oscuro. Se lee sin JavaScript y la ven los buscadores; cuando el
programa arranca en el navegador, toma ese mismo HTML.

Para que las etiquetas digan lo que son, Trama tiene:

| Atributo | En | Qué hace |
|---|---|---|
| `as="h1"` | `text`: `h1`-`h6`, `p`, `strong`, `em`, `li`; cajas: `header`, `nav`, `main`, `section`, `article`, `aside`, `footer`, `ul`, `ol`, `li`, `label` | La etiqueta HTML; no cambia cómo se ve |
| `href="/notes"` | `text`, `button` y cajas | Un enlace (`http`, `https`, `mailto`, `tel` o una ruta) |
| `action="/api/notes"` | cajas y `ui` | Un formulario: sin JavaScript manda sus campos con un POST |
| `type="submit"` | `button` | El botón que lo envía |

En un formulario, el nombre de cada campo es su `id` (sin él, no se envía) y la función de `api` los recibe en `request.json`. Sin JavaScript, si va bien se vuelve a
la página y, si no, se enseña su `error`. Con JavaScript manda el programa (`onClick`,
`onSubmit`).

En el servidor el programa solo puede pedir (`GET`) a su propia `api`, y tiene 2 s. Si usa
el demonio o la terminal, pide otra cosa o falla, la página se manda sin dibujar, como
con `first_html: false`, y se dice en la salida del servidor.

## Cómo funciona

`host/src/site.c` lanza `site.pz` con `server/bridge.pz`, que comprueba su configuración y
contesta a la `api`; lo demás lo sirve él. `src/web.js` es el módulo `web`. Pruebas:
`tests/run_site.js [kintsugictl] [kintsugi-web]`.
