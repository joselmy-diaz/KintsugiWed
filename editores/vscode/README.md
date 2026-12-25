# Kintsugi para Visual Studio Code

Colores y autocompletado básico para los scripts de Kintsugi (`.pz`) y los
documentos de Trama (`.trama`).

## Qué hace

**Colores**
- `.pz`: palabras clave, cadenas, números, comentarios (`//`, `/* */`, `#`),
  directivas (`!# include`, `!# import ... in nombre`, `!# charget`...),
  funciones, flechas (`=>`), el ternario (`c ? a : b`), los plugins
  (`console.`, `trama.`, `fs.`, `daemon.`, `http.`, `dbus.`...), los métodos
  (`.map`, `.filter`, `.length`...) y el marcado de Trama dentro del código
  (etiquetas, componentes como `<ui.Tarjeta/>`, atributos, utilidades como
  `p-4 bg-primary/50` y `{expresiones}`).
- `.trama`: etiquetas, atributos (también los adaptables como `sm:padding`),
  utilidades (`md:flex-col`, `bg-[#ff8800]`), colores `#RRGGBB`, valores como
  `fill`/`auto` y las acciones de los eventos (`inc contador; render pagina.trama`).

**Autocompletado**
- `console.`, `trama.`, `fs.`, `ffi.`, `daemon.`, `vm.`, `math.`, `parallel.` y los plugins
  `http.`, `dbus.` y `terminal.` → sus funciones, con descripción; una palabra suelta →
  las que no son de un módulo (`wait`, `to_json`, `args`...).
- `algo.` → métodos de arreglos, textos y números (`map`, `filter`, `split`, `toFixed`, `length`...).
- `!#` → directivas; `!# permission` → los permisos.
- `trama.window(App, {` → opciones (`title`, `width`, `theme`...); `theme: "` → los presets.
- `<` → etiquetas de Trama; dentro de una etiqueta, sus atributos **y las
  utilidades de estilo** (`p-4`, `bg-primary`, `rounded-lg`, `md:flex-col`...),
  cada una con el atributo que da; dentro de un atributo, sus valores
  (`align="` → `left`, `center`, `right`).
- En `.trama`, dentro de `onClick="` → acciones (`set`, `inc`, `render`...).

**Al pasar el ratón** por una utilidad se ve el atributo que da en esa
etiqueta: `p-4` → `padding="16"`, `items-center` en un `<row>` → `valign="center"`.

**El demonio** (se conecta solo a su socket, `/run/kintsugi/kintsugi.sock`)
- En la barra de estado, `Kintsugi` dice si el demonio está en marcha; al
  pulsarlo (o con la orden **Kintsugi: Show daemon**, o el botón del título
  de un `.pz`) se abre un panel con los scripts instalados y su estado, los
  programas conectados y cada módulo con el valor actual de sus variables
  exportadas. Se actualiza cada 3 s mientras se ve.
- La primera vez en cada sesión de VS Code el panel pide la autorización de
  ver (polkit, como `kintsugictl status`). Sin ella solo se ven los módulos.
- Al pasar el ratón por un módulo de `!# connect` o `!# import` (el nombre o
  `nombre.algo`, también los de `project.pz`): lo que exporta, la firma y el
  comentario de cada función, si está instalado y sirviendo, cuántas
  llamadas atendió, si el `.pz` cambió después de instalarlo y, con la
  autorización del panel, el valor actual de la variable.
- Leer desde el editor nunca llama funciones del módulo ni suma a `calls`.
- Ajustes: `kintsugi.daemon.socket` (otro socket; vacío usa
  `KINTSUGI_SOCKET`) y `kintsugi.daemon.refreshSeconds`.

**Snippets** (escribe el prefijo y pulsa Tab)

| `.pz` | | `.trama` | |
|---|---|---|---|
| `function` | función | `ui` | documento con contexto |
| `componente` | componente con props | `column`, `row`, `grid` | contenedores |
| `ventana` | programa con ventana de Trama | `scroll` | contenedor desplazable |
| `map` | un elemento por cada dato | `card` | tarjeta (`bg-surface`, borde) |
| `arrow`, `arrowb` | funciones flecha | `text`, `button`, `input` | elementos |
| `onClick` | evento con closure | `image`, `video`, `spacer`, `separator` | elementos |
| `filter`, `tern` | filtrar, ternario | `outlet`, `context` | subpáginas y variables |
| `if`, `ifelse`, `for`, `forin`, `while` | control | | |
| `import`, `include`, `charget`, `permission`, `module`, `app` | directivas | | |
| `log`, `each`, `watch` | funciones comunes | | |

## Instalar

```sh
cd editores/vscode
python3 empaquetar.py
code --install-extension kintsugi-0.4.1.vsix
```

Para probar cambios sin instalar: abre esta carpeta en VS Code y pulsa
<kbd>F5</kbd> (abre otra ventana con la extensión cargada).

## Archivos

- `package.json`: declara los lenguajes, gramáticas y snippets.
- `syntaxes/`: gramáticas de colores (TextMate).
- `snippets/`: plantillas.
- `extension.js`: autocompletado y ayudas al pasar el ratón (sin
  dependencias). Sus tablas copian las del código; si cambian allí,
  cámbialas aquí:
  - `TAGS`: etiquetas y atributos (`Trama/src/markup.c`);
  - `expandUtility` y `UTILITIES`: utilidades (`Trama/src/markup_utilities.c`);
  - `THEME_COLORS` y `THEME_PRESETS`: el tema (`Trama/src/theme.c`);
  - `METHODS`: métodos (`kit/vm/src/engine/methods.c`).
- `daemon.js`: conexión con el demonio (protocolo de líneas JSON,
  `kit/vm/src/demonio/protocolo.c`), panel, barra de estado y hover de módulos.
