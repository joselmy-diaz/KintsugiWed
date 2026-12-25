# kintsugi-gateway

La pasarela entre páginas web (la VM en JavaScript con el plugin `daemon`)
y el demonio `kintsugid` de una máquina. El demonio no abre puertos: la
pasarela habla WebSocket (con TLS) por fuera y el protocolo de líneas del
socket por dentro. No tiene permisos propios: cada conexión empieza con un
**token remoto** y el demonio le da los permisos de ese token y nada más.

```
página (VM web)  ──wss://casa:7443/──▶  kintsugi-gateway  ──socket──▶  kintsugid
   1.er mensaje: el token                remote <token>               comprueba firma,
   luego: una orden por mensaje          y luego las líneas           caducidad y permisos
```

## Ponerla en marcha

1. El demonio, con el usuario de la pasarela:
   `kintsugid --user kintsugi --gateway-user kintsugi-gateway` (añadirlo a
   la orden del servicio `kintsugi`). Sin esa opción no acepta conexiones
   remotas.
2. Un certificado TLS y su clave en `/etc/kintsugi/gateway/` (`cert.pem`,
   `key.pem`), legibles por `kintsugi-gateway`.
3. `sudo dinitctl enable kintsugi-gateway` (o `systemctl enable
   kintsugi-gateway`). Los servicios se instalan sin activar.
4. Un token: `kintsugictl remote add phone --allow "state.read home.*"
   --allow "state.write home.light" --expires 30d`. Se imprime **una sola
   vez**; `kintsugictl remote list` lista los que hay (sin el token) y
   `kintsugictl remote remove phone` lo revoca y cierra sus conexiones.

Un token remoto solo puede llevar `state.read`, `state.write`,
`state.delete` (alcance: claves como `home.*`) y `modules.use` (alcance:
módulos). Caduca como mucho al año.

En la página:

```
!# import "daemon"
daemon.connect("wss://casa:7443/", "TOKEN");
console.log(daemon.read("home.light"));
daemon.write("home.light", "on");
```

o `trama/index.html?kbc=app.pz.kbc&gateway=wss://casa:7443/#token=TOKEN`.

## Desde otra máquina con kintsugictl (la VM de C)

El mismo token sirve a un script normal de otra máquina
(`kit/vm/src/remoto/` de Kintsugi, en el plugin `daemon` y en `kintsugictl`):

```sh
kintsugictl remote check wss://casa:7443/      # pide el token sin mostrarlo; dice nombre y permisos
export KINTSUGI_REMOTE_TOKEN=TOKEN
KINTSUGI_REMOTE=wss://casa:7443/ kintsugictl app.pz
```

Con `KINTSUGI_REMOTE`, `daemon.read`, `write`, `delete`, `wait`, `modules`
y los módulos de `!# connect` van a ese demonio, con los permisos del
token; al demonio de la máquina local no se le pide nada. En el script:
`daemon.connect("wss://casa:7443/")` (el token, de `KINTSUGI_REMOTE_TOKEN`
o como segundo argumento), `daemon.info()` (`{url, name, expires,
permissions}`) y `daemon.close()` (vuelve al demonio local).

- Certificados: los del sistema; con uno propio,
  `KINTSUGI_REMOTE_CA=/ruta/cert.pem` (se comprueba que sea del nombre o
  la IP de la dirección).
- `ws://` solo con 127.0.0.1, ::1 o localhost (por ejemplo `ssh -L
  7443:127.0.0.1:7443 casa` y `ws://127.0.0.1:7443/`): por la red, el token
  iría en claro.
- La conexión se reabre sola si se cerró o lleva 5 min sin usarse (la
  pasarela cierra a los 10). Si no se puede conectar, avisa una vez y cada
  llamada da null.

## Opciones

| Opción | Para qué |
|---|---|
| `--listen HOST:PORT` | Dónde escucha (`127.0.0.1:7443`; puerto 0: uno libre, que imprime al arrancar) |
| `--cert FILE --key FILE` | TLS (`wss://`). Sin ellos solo escucha en 127.0.0.1 o ::1: el token no viaja en claro por la red |
| `--origin ORIGIN` | Solo páginas de ese origen (se puede repetir). Por defecto, cualquiera: el que manda es el token |
| `--socket PATH` | El socket del demonio (`KINTSUGI_SOCKET` o `/run/kintsugi/kintsugi.sock`) |
| `--max-connections N` | Conexiones abiertas en total (200; el demonio acepta 256 de la pasarela) |
| `--max-per-ip N` | Conexiones desde una dirección (16) |
| `--idle SECONDS` | Cierra una conexión sin mensajes tras este tiempo (600; el plugin manda `hello` cada 4 min) |
| `--trust-proxy` | Detrás de un proxy local: la dirección sale de `X-Forwarded-For` |

`GET /health` responde `ok` (para un proxy o un monitor).

## Qué hace con cada mensaje

- El primero tiene que ser el token (base64; también vale `remote TOKEN`),
  en 30 s. La pasarela abre su conexión al demonio y le manda `remote
  TOKEN`; la respuesta vuelve tal cual. Si el demonio lo niega, cierra con
  1008.
- Los demás: una orden del protocolo por mensaje de texto (UTF-8, hasta
  64 KiB, sin `\r`, `\n` ni `\0`). La pasarela no mira qué orden es, eso lo
  decide el demonio. Cada línea de respuesta va en un mensaje.
- Más de 100 mensajes por segundo: error `limit`. Tramas binarias: cierre
  1003. Sin máscara, RSV, control fragmentado o largo mal codificado: 1002.
  UTF-8 malo: 1007. Mayor de 64 KiB: 1009.
- Si el demonio cierra (token quitado o caducado), cierra con 1008; al
  parar (SIGTERM), con 1001.

## Código

- `src/websocket.c`: lo de RFC 6455 sin sockets (cabecera HTTP, tramas,
  UTF-8): lo prueba `fuzz_gateway` de Kintsugi (allí hay una copia, la que usa
  el cliente: si se cambia una, cambiar la otra).
- `src/main.c`: opciones, TLS (OpenSSL), un hilo por conexión, límites.
- `src/remoto.c`: copia del cliente en C. El que se usa (plugin `daemon` y
  `kintsugictl remote check`) es el de Kintsugi, `kit/vm/src/remoto/`.
- En el demonio (Kintsugi): `kit/vm/src/demonio/protocolo.c` (orden `remote` y lo que
  puede una conexión remota) y `token.c` (tokens remotos).

## Compilar y probar

Desde la carpeta de KintsugiWed (necesita OpenSSL):

```sh
cmake --preset debug-asan && cmake --build --preset debug-asan && ctest --preset debug-asan
```

`GatewayTests` (`tests/run_gateway.js`) arranca la pasarela con un demonio de
mentira en una carpeta temporal: el token, las órdenes, los mensajes que se
rechazan y `/health`. No toca el demonio del sistema.
