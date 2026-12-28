# Módulos: la parte de un programa que corre en este equipo

Un programa abierto con `kintsugictl web app.pz` corre entero en el navegador, donde no
hay archivos. Lo que necesita de este equipo lo pide a un módulo:

```js
// photos.pz: corre aquí, con tu usuario
!# module
!# export list
!# permission files.read "~/Photos"
!# import "fs"
function list() { return fs.list("~/Photos").map(f => f.name); }
```

```js
// app.pz: corre en el navegador
!# connect "./photos.pz" in photos
var names = photos.list();
```

El ejemplo entero, con subir un archivo: `example/files.pz`.

```sh
kintsugictl module allow modules/example/folder.pz   # una vez: enseña qué pide
kintsugictl web modules/example/files.pz --open
```

- Un proceso por módulo, que comparten las páginas: sus variables valen para todas
  y se pierden al parar o al cambiar un archivo suyo.
- Solo ve las carpetas de sus `!# permission files.read` y `files.write` (leer y
  cambiar). Lo limita el núcleo de Linux (Landlock) en `kintsugictl module`, y
  también le quita la red. Sin Landlock no se ejecuta. De lo de fuera solo puede
  saber si una ruta existe.
- Tiene `fs`, `console`, `math` y `parallel`; no puede conectar otros módulos.
- La página solo llama a lo que está en `!# export` de los módulos que conecta.
- Un `throw` del módulo, o uno de sus fallos, llega al `catch` de la página; sin red, `No connection with
  the server`. Lo que imprime el módulo sale en la terminal de `kintsugi-web`.
- Una llamada lleva como mucho 32 MB y 30 s: uno más grande se manda por trozos
  (`pick.base64` y `fs.append_base64`, o `fs.read_base64`).
- `!# export all for users` solo deja pasar a quien ha entrado con `accounts`, y `for everyone`, a cualquiera.
  En un sitio público (`public: true`) hay que decirlo en todos, y no valen los de `computer`
  (`docs/web.md` de Kintsugi; el ejemplo, `site/notes/`).

**En una ventana** no hay servidor: un módulo con `!# permission files...` o `computer`
va dentro del programa, como con `!# import`, y sin límites. El mismo `!# connect` vale
para los dos sitios.

**Cuándo se puede llamar.** En el navegador la llamada espera al servidor: vale en eventos,
en `onframe` y al empezar, pero no al dibujar ni dentro de `map` o `filter`. Lo que se
dibuja se lee antes y se guarda; lo que haya que hacer con una lista, dentro del módulo.

## El equipo entero

Un programa de ajustes no cabe en unas carpetas. Su módulo pide `!# permission computer`:
hace lo que tú puedes hacer, con todos los plugins y sin Landlock. Hacen falta dos permisos:

```sh
kintsugictl module allow computer.pz
kintsugictl web main.pz --computer --open
```

Quien tenga el enlace puede entonces todo lo que tú. Lo usan Kintsugi Settings
(`computer.pz`) y la guía (`library.pz`, que ejecuta los ejemplos).

Un módulo atiende una llamada detrás de otra: lo que tarda se empieza con una y se recoge
con otra (`begin_...` y `news` en `computer.pz`), para no parar a las demás páginas.

Prueba: `node modules/tests/run_modules.js [kintsugictl] [kintsugi-web]` (`WebModules`); el
servidor, en `host/src/modules.c`.
