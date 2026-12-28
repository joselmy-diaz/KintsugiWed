# VM de Kintsugi en JavaScript

Ejecuta los `.kbc` que compila `kintsugictl` (solo los de la versión de bytecode
de ese Kintsugi: `BYTECODE_VERSION`, en `src/kbc.js`), con la misma
semántica que la VM en C (`kit/vm/src/engine/executor.c`): números, textos
por caracteres, `null` que no se imprime, objetos con claves ordenadas,
closures, métodos de arreglos y textos, `await`.

Sin dependencias: módulos ES que valen igual en el navegador y en Node (18
o más).

```sh
kintsugictl -i app.pz                  # genera app.pz.kbc
node vm/bin/kintsugi-vm.js app.pz.kbc
```

En una página:

```js
import { VM } from "./vm/src/index.js";

const vm = new VM({ write: (text) => salida.textContent += text });
vm.load(await (await fetch("app.pz.kbc")).arrayBuffer());
await vm.run();          // true si acabó bien
```

## Opciones de `new VM({...})`

| Opción | Para qué |
|---|---|
| `write(text)` | La salida del programa (`console.log`...). Por defecto, stdout en Node y `console.log` en el navegador |
| `log(level, text)` | Errores y avisos de la VM (`"ERROR"`, `"WARN"`) |
| `plugins` | Módulos además de los estándar: `{nombre: {name, functions}}`; con `global: true` las funciones van sueltas (como `main`) |
| `host` | Lo que el anfitrión da a los plugins: `readFile(ruta)` para `open_file`, `clear()` para `console.clear`, `daemon: {url, token}` para que `daemon` se conecte solo, `WebSocket` si la plataforma no lo tiene, y lo de Trama (`mount`, `url`, `theme`: ver `../trama/README.md`) |
| `name`, `root` | Nombre del ámbito del programa y el `root` compartido (varias VMs en una página) |

`vm.run({ yieldEvery, maxSteps })`: cada cuántas instrucciones deja correr
al navegador (por defecto 1 000 000) y un tope de instrucciones para código
que no es de fiar. El tope cuenta todo lo que ejecuta el programa, también
dentro de un `map`, un `sort` o `parallel`; al llegar a él lo dice una vez y
`run` da `false`. Sin tope, un bucle sin fin dentro de un `map` no deja correr
a la página: ahí la VM no puede parar a medias.

Un plugin es un objeto de funciones `(ctx, args, self) => valor`; `ctx.vm`
es la VM. Una función que tarda devuelve un `Waiter` (una promesa): `await`
en el script la espera sin bloquear la página. Con `new Waiter(p, {auto:
true})` el script recibe el valor sin escribir `await` (así lo hace
`daemon`).

`vm.callTask(funcion, args)` llama a una función del programa como una
tarea aparte (con su pila) y devuelve una promesa: la función puede usar
`await` y, mientras espera, la página y otras tareas siguen. Lo usa Trama
para los manejadores de eventos. `vm.call` es la llamada normal, que no
puede esperar.

## Qué tiene y qué no

| Plugin | En la VM web |
|---|---|
| `console` | Todo, sin colores ANSI. En el navegador no hay terminal: `input` y `key` dan null, `tty` false y `width` 80 |
| `math` | Todo |
| `main` | `number`, `time`, `date`, `now`, `wait`, `wait_for`, `check`, `result`, `cancel`, `type`, `to_json`, `from_json`, `exit` (`vm.exitCode`); `env` y `args` si el anfitrión da `env` (objeto o función) y `args`; `open_file` si da `readFile` |
| `vm` | `version`, `info`, `has`, `modules`, `functions`, `memory`, `memory_set` |
| `parallel` | `map`, `run` y `cores`, con los mismos resultados pero en un solo hilo (por turnos): no va más deprisa |
| `trama` | En `../trama` (se pasa con `plugins: {trama}`): ver su README |
| `daemon` | Por `kintsugi-gateway` con un token remoto: `daemon.connect(url, token)`, `read`, `write`, `delete`, `wait`, `modules`, `module_exists`, `connected`, `info`, `close` y los módulos con `!# connect`. Sin conectar avisa una vez y da null. Ver el `README.md` de KintsugiGateway |
| `http` | `get`, `post`, `request` y `query`, con `fetch`: el mismo resultado que en C; una dirección relativa es de la página. A otro sitio, solo si él lo permite (CORS). Sin `download` |
| `terminal` | En `../terminal`: están las funciones, pero en una página no hay terminal (`open` da null y lo dice) |
| `pick` | Los archivos que elige quien mira la página: `file`, `files`, `text`, `base64` y `save`. Como el de KintsugiPlugins, pero solo se abre tras un clic (lo exige el navegador) |
| `fs`, `ffi`, `dbus` | No: el navegador no da acceso a archivos ni a programas o bibliotecas nativas. `kintsugi-web` lo dice al compilar, con la línea del `!# import` (`site/plugin/place` es la lista de los que hay); esa parte va en un módulo (`!# connect`) |

Límites que vienen de JavaScript (un solo hilo y sin bloquear):

- `await` dentro de una función que llama código nativo (`a.map(x => await
  x)`, un `sort` con `await`) no puede suspender: da `null` con un error.
  Fuera de eso (`await` en el programa y en sus funciones) funciona igual
  que en C.
- `vm.run` y `vm.state` (VMs en otros hilos) no están.
- Un entero de más de 2^53 no es exacto (en C lo es hasta 64 bits):
  `9007199254740993` es ya `9007199254740992` al cargar el programa.
- Un número decimal con valor entero (`2.0`) se trata como entero: solo
  cambia cómo se imprime dentro de un arreglo a partir de 1e6.

## Pruebas

```sh
node vm/tests/run_lenguaje.js [kintsugictl] [nombre...]
node vm/tests/run_limit.js [kintsugictl]
node vm/tests/run_pick.js [kintsugictl]
node vm/tests/fuzz_kbc.js [segundos] [semilla] [kintsugictl]
```

- `run_lenguaje.js`: los `tests/lenguaje/*.pz` de Kintsugi, con su `.esperado` (salta los que piden otra máquina, procesos
  o archivos de verdad), y los propios de `tests/scripts/`, cuyo `.esperado` es lo
  que imprime la VM en C. También que un `.kbc` de otra versión no se carga.
- `run_limit.js`: `maxSteps` corta los programas sin fin, también dentro de un `map` o de `parallel`.
- `run_pick.js`: el plugin `pick` con una página de mentira.
- `fuzz_kbc.js`: `.kbc` cambiados al azar: tienen que acabar en un error, nunca en
  una excepción ni en un cuelgue.

Buscan Kintsugi en `~/Desktop/Kintsugi` (al lado de la carpeta de los
proyectos) o en `KINTSUGI_DIR`. En CTest: `WebVmLanguage`, `WebVmLimit`, `WebVmPick` y `WebVmFuzz`.

## Archivos

- `src/kbc.js`: lee el `.kbc` (cabecera, valores serializados de DataCore,
  operandos con referencias).
- `src/values.js`: los valores (`KDict`, funciones, `Waiter`) y cómo se
  imprimen y se comparan.
- `src/vm.js`: el executor, las llamadas y `await`.
- `src/json.js`: `to_json` y `from_json`.
- `src/methods.js`: métodos de arreglos, textos y números.
- `src/plugins/`: `console`, `math`, `main`, `vm`, `daemon` (cliente WebSocket de
  la pasarela), que tiene siempre una VM (`core.js`), y `parallel`, `http` y
  `pick`, opcionales. Node y las pruebas importan `src/index.js`, que los trae
  todos; una página (`trama/src/page.js`) solo baja los que nombra el programa
  (`pluginsNamed` en `core.js`, que busca el nombre exacto en el `.kbc`), como
  `terminal`, `web` y `karakuri`.

Si cambia el formato del bytecode o un opcode, hay que cambiarlo aquí
también (y en la VM de Android cuando exista).
