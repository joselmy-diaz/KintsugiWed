// WebSocket mínimo (RFC 6455) para kintsugi-gateway: lo justo para mandar
// líneas del protocolo del demonio. Sin extensiones ni subprotocolos; solo
// tramas de texto, ping/pong y cierre; mensajes de hasta WS_MENSAJE_MAX.
// Funciones puras (sin sockets): las prueba GatewayFuzz (tests/fuzz).
#ifndef KINTSUGI_GATEWAY_WEBSOCKET_H
#define KINTSUGI_GATEWAY_WEBSOCKET_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define WS_CABECERA_MAX (8u * 1024)     // la petición HTTP entera
#define WS_MENSAJE_MAX  (64u * 1024)    // un mensaje (sumando sus fragmentos)

typedef struct {
    char ruta[256];
    char clave[64];       // Sec-WebSocket-Key
    char origen[256];     // Origin ("" si no vino)
    char ip_real[64];     // X-Forwarded-For (solo se usa si se confía en un proxy)
    bool websocket;       // Upgrade: websocket + Connection: upgrade + versión 13
} WsPeticion;

/**
 * Lee la petición HTTP (hasta "\r\n\r\n", incluido). Devuelve el largo de la
 * cabecera si está entera, 0 si faltan bytes y -1 si no vale (o es mayor que
 * WS_CABECERA_MAX).
 */
long ws_peticion_leer(const char* datos, size_t len, WsPeticion* out);

/** Sec-WebSocket-Accept: base64(SHA-1(clave + GUID)). out: 29 bytes o más. */
bool ws_aceptar(const char* clave, char* out, size_t size);

enum {
    WS_CONTINUA = 0x0,
    WS_TEXTO = 0x1,
    WS_BINARIO = 0x2,
    WS_CIERRE = 0x8,
    WS_PING = 0x9,
    WS_PONG = 0xA,
};

typedef struct {
    bool     fin;
    int      opcode;
    size_t   cabecera;    // bytes de la cabecera de la trama
    uint64_t largo;       // bytes de datos
    uint8_t  mascara[4];
    bool     enmascarada;
} WsTrama;

/**
 * Lee la cabecera de una trama. Devuelve 1 si está entera (y los datos
 * caben: cabecera + largo <= len), 0 si faltan bytes, o un código de cierre
 * negativo si no vale: -1002 (protocolo), -1009 (muy grande).
 * del_cliente: las del navegador vienen enmascaradas (si no, -1002).
 */
int ws_trama_leer(const uint8_t* datos, size_t len, bool del_cliente, WsTrama* out);
/** Como ws_trama_leer, con otro tope de datos (el cliente recibe hasta 2 MiB). */
int ws_trama_leer_max(const uint8_t* datos, size_t len, bool del_cliente, uint64_t max, WsTrama* out);

/** Quita la máscara de los datos de una trama (en su sitio). */
void ws_desenmascarar(uint8_t* datos, size_t len, const uint8_t mascara[4]);

/** Cabecera de una trama del servidor (sin máscara). Devuelve sus bytes (2..10). */
size_t ws_trama_cabecera(uint8_t out[10], int opcode, size_t largo);

/**
 * Lo que responde el servidor a la petición de un cliente (kintsugi-remote):
 * "HTTP/1.1 101", Upgrade: websocket, Connection: upgrade y
 * Sec-WebSocket-Accept de `clave`. Devuelve el largo de la cabecera si está
 * entera y vale, 0 si faltan bytes y -1 si no vale. En `estado` deja el
 * código HTTP (0 si no se pudo leer), para decir por qué no.
 */
long ws_respuesta_leer(const char* datos, size_t len, const char* clave, int* estado);

/** ¿Es UTF-8 válido? (los mensajes de texto tienen que serlo: si no, 1007). */
bool ws_utf8_valido(const uint8_t* s, size_t len);

/** ¿Es base64 (A-Z a-z 0-9 + / y '=' al final)? Así se reconoce un token. */
bool ws_base64_valido(const char* s, size_t len);

/**
 * Una orden del navegador para el demonio: una línea sin \r, \n ni \0 y de
 * hasta `max` bytes. La pasarela no mira qué orden es (eso lo decide el
 * demonio), solo que no pueda colar otra.
 */
bool ws_linea_valida(const uint8_t* s, size_t len, size_t max);

#endif
