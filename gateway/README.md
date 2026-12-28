# kintsugi-gateway

La pasarela entre un programa de otra máquina (`daemon.connect`) y el
demonio `kintsugid` de esta. Las páginas de `kintsugi-web` no la usan: no abren WebSockets. El demonio no abre puertos: la
pasarela habla WebSocket (con TLS) por fuera y el protocolo de líneas del
socket por dentro. No tiene permisos propios: cada conexión empieza con un
**token remoto** y el demonio le da los permisos de ese token y nada más.

```
programa .pz     ──wss://casa:7443/──▶  kintsugi-gateway  ──socket──▶  kintsugid
   1.er mensaje: el token                remote <token>               comprueba firma,
   luego: una orden por mensaje          y luego las líneas           caducidad y permisos
```

## Ponerla en marcha

El servicio (dinit o systemd, el que use el equipo) se instala con el
programa y **sin activar**. Lo configura una orden que añade a `kintsugictl` (`kintsugi-gateway.plugin` y
`gateway.pz`; prueba `GatewayOrder`), que pide la contraseña:

```sh
kintsugictl gateway setup      # usuario, certificado, y arrancar con el PC
kintsugictl gateway renew      # otro certificado para un año, sin cortar a nadie
kintsugictl gateway status     # avisa si le quedan menos de 30 días
kintsugictl gateway off
```

`setup` crea el usuario `kintsugi-gateway`, el certificado y su clave
(`/etc/kintsugi/gateway/cert.pem` y `key.pem`) y apunta ese usuario en
`/etc/kintsugi/gateway.conf` (`gateway_user = kintsugi-gateway`): el
demonio lo lee al arrancar y solo acepta conexiones remotas de él.
`kintsugid --gateway-user NOMBRE` hace lo mismo y gana.

El servicio arranca el demonio si hace falta, pero no se para con él: cada
conexión abre la suya al socket, y al volver el demonio todo sigue. Escucha
en toda la red, por IPv4 e IPv6 (`*:7443`).

### Renovar el certificado

Dura un año. Se renueva desde cualquiera de los dos equipos, y nadie tiene que
emparejarse otra vez: el nuevo lleva la misma clave, que es en lo que confían los
que ya se conectaron.

```sh
kintsugictl gateway renew          # en este equipo
kintsugictl remote renew casa      # desde otro (con el permiso admin y `kintsugictl access admin on` aquí)
```

Vale también con el certificado caducado. `gateway renew --new-key` cambia
además la clave (si alguien ha podido verla): entonces sí hay que emparejar otra
vez. La pasarela lo lee con `SIGHUP`, sin cerrar las conexiones abiertas; si el
archivo no vale, sigue con el que tenía y lo dice en el registro. También avisa ahí,
al arrancar y cada día, cuando faltan menos de 30 días.

Cada equipo que se conecta necesita un token. Hay dos formas de dárselo: con
un código (lo siguiente) o a mano, con `kintsugictl remote add phone --allow
"state.read home.*" --allow "state.write home.light" --expires 30d`, que lo
imprime **una sola vez**. `kintsugictl remote list` lista los que hay (sin el
token) y `kintsugictl remote remove phone` lo revoca y cierra sus conexiones.

Un token remoto puede llevar `state.read`, `state.write`, `state.delete` (alcance:
claves como `home.*`), `modules.use` (módulos), `scripts.view`, `scripts.control`
(scripts), `system.view`, `shares.read`, `shares.write` (carpetas compartidas) y
`admin` (administrar el equipo desde otro). Nunca `memory.*`. Caduca como mucho al año.

## Emparejar con un código

```sh
kintsugictl remote pair laptop --allow "modules.use fileshare"   # aquí: enseña un código
kintsugictl remote connect 192.168.1.20                          # en el otro equipo: lo pide
```

El otro equipo recibe el token y el certificado, y desde ahí todo va como con
cualquier token. El código vale una vez y 10 minutos, y a los 5 fallos se anula.

El código no viaja. El primer mensaje es `pair NONCE PROOF`: la prueba es un
HMAC-SHA256 hecho con el código sobre la huella (SHA-256) del certificado que
vio el cliente y un número al azar. La pasarela comprueba que esté bien
formado, le añade la huella de **su** certificado y manda `pair FP NONCE
PROOF` al demonio en una conexión aparte; su respuesta vuelve tal cual (el
token y otra prueba, que demuestra al cliente que habla con quien tiene el
código) y se cierra todo. Si alguien se pone en medio con otro certificado, la
huella no coincide y no hay token.

- Hace falta TLS (`--cert` y `--key`): sin él, error `pair`. Tampoco vale con
  un proxy delante que ponga su propio certificado: ahí, `remote add`.
- TLS 1.3 siempre, con AES-256-GCM o ChaCha20-Poly1305 y un acuerdo de claves híbrido con
  ML-KEM (`SecP384r1MLKEM1024` o `X25519MLKEM768`). Lo que no lo tenga (OpenSSL anterior a
  3.5, aparatos antiguos) no conecta; un proxy TLS delante también tiene que ofrecerlo.
- La huella es la del certificado que vio esa conexión, aunque se renueve en medio.
- Cada dirección tiene **4 intentos fallidos cada 10 minutos** (error `limit`),
  uno menos de los que anulan un código: así un solo equipo no puede gastarlo.
  Los que salen bien, los mal formados y los que no llegan al demonio no
  cuentan. Quien tenga varias direcciones sí puede anular un código, pero no
  consigue entrar: se hace otro.
- El registro dice quién emparejó o por qué no; nunca la prueba ni el token.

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
| `--listen HOST:PORT` | Dónde escucha (`127.0.0.1:7443`; `*`: en todas, IPv4 e IPv6; puerto 0: uno libre, que imprime al arrancar) |
| `--cert FILE --key FILE` | TLS (`wss://`). Sin ellos solo escucha en 127.0.0.1 o ::1: el token no viaja en claro por la red |
| `--origin ORIGIN` | Solo páginas de ese origen (se puede repetir). Por defecto, cualquiera: el que manda es el token |
| `--socket PATH` | El socket del demonio (`KINTSUGI_SOCKET` o `/run/kintsugi/kintsugi.sock`) |
| `--max-connections N` | Conexiones abiertas en total (200; el demonio acepta 256 de la pasarela) |
| `--max-per-ip N` | Conexiones desde una dirección (16) |
| `--idle SECONDS` | Cierra una conexión sin mensajes tras este tiempo (600; el plugin manda `hello` cada 4 min) |
| `--trust-proxy` | Detrás de un proxy local: la dirección sale de `X-Forwarded-For` |

Además, sin opción: como mucho 64 conexiones que aún no han dado su token, y plazos
que no se alargan mandando poco a poco (10 s para TLS, 20 s para la cabecera, 30 s para
el token, 30 s para que el otro lado lea cada respuesta). El demonio deja 16
conexiones y 100 órdenes por segundo a cada equipo, entre todas las suyas.

`GET /health` responde `ok` (para un proxy o un monitor).

## Qué hace con cada mensaje

- `pair NONCE PROOF` como primer mensaje: ver «Emparejar con un código».
  Contesta una vez y cierra (1000 si salió bien, 1008 si no, 1011 si el
  demonio no está o no contesta en 10 s); lo que venga detrás no se mira.
- Si no, el primero tiene que ser el token (base64; también vale `remote TOKEN`),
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
  UTF-8), del lado del servidor. Lo prueba `GatewayFuzz` (`tests/fuzz/`), que
  solo está con `-DKINTSUGI_GATEWAY_FUZZ=ON` y Clang. El cliente en C (plugin `daemon` y
  `kintsugictl remote check`) es de Kintsugi: `kit/vm/src/remoto/`.
- `src/pair.c`: emparejar con un código: el formato, la huella, los intentos por
  dirección y la conexión con el demonio.
- `src/canal.c`: TLS (OpenSSL) y los sockets, con plazos. `tls_fuerte` está también en
  `kit/vm/src/remoto/remoto.c` de Kintsugi: se cambian a la vez.
- `src/main.c`: opciones, un hilo por conexión, límites, y releer el certificado.
- En el demonio (Kintsugi): `kit/vm/src/demonio/protocolo.c` (orden `remote` y lo que
  puede una conexión remota) y `token.c` (tokens remotos).

## Compilar y probar

Desde la carpeta de KintsugiWed (necesita OpenSSL):

```sh
cmake --preset debug-asan && cmake --build --preset debug-asan && ctest --preset debug-asan
```

Ninguna toca el demonio ni los servicios del sistema:

- `GatewayPair` (`tests/pair.py`, con `python3` y `openssl`): la pasarela con un demonio de mentira
  y un certificado temporal: emparejar, sus errores y límites, y el token.
- `GatewayLimits` (`tests/limits.py`): los mensajes que se rechazan, `/health`, los plazos, los sitios, la
  memoria tras una respuesta grande, quedarse sin descriptores y renovar el certificado.
- `GatewayReal` (`tests/real.py`): con el demonio, `kintsugictl` y el instalador de Kintsugi (los de la
  carpeta de `KINTSUGICTL`): poner la pasarela, emparejar, casi 200 conexiones a la vez y renovar
  desde los dos equipos. En una red y con usuarios propios (`unshare`); si no se puede, se salta.
  `tests/gateway.py` es lo que comparten las tres.
- `GatewayPairUnit` (`tests/pair_test.c`): el formato exacto y cuándo se olvida un intento.
- `GatewayInstall_dinit` y `GatewayInstall_systemd` (`tests/install.sh`): el archivo que
  se instala con cada sistema de inicio (`-DKINTSUGI_INIT=dinit`, `systemd` o
  `none`; por defecto, el que esté en marcha).
