// Emparejar con un código: el primer mensaje `pair NONCE PROOF_C` en vez de un token
// (README.md, «Emparejar con un código»). La pasarela no ve el código ni sabe si la
// prueba vale: le añade la huella de su certificado, se lo pasa al demonio en una
// conexión propia y devuelve su respuesta.
#ifndef KINTSUGI_GATEWAY_PAIR_H
#define KINTSUGI_GATEWAY_PAIR_H

#include <openssl/ssl.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define PAIR_INTENTOS  4        // fallidos por dirección en PAIR_VENTANA (el demonio anula un código a los 5)
#define PAIR_VENTANA   600.0    // segundos: lo que dura un código
#define PAIR_HUELLA    64       // cifras
#define PAIR_PLAZO     10.0     // segundos para que conteste el demonio

/** La huella (SHA-256 del DER) del certificado que vio el cliente de esta conexión. */
bool pair_huella(SSL* ssl, char huella[PAIR_HUELLA + 1]);

/** ¿El primer mensaje pide emparejar? (aunque esté mal formado: entonces no es un token) */
bool pair_es(const uint8_t* msg, size_t len);

/** ¿Es exactamente `pair NONCE PROOF_C`, con dos veces 64 cifras hex en minúsculas? */
bool pair_formato(const uint8_t* msg, size_t len);

/** Apunta un intento de esa dirección; false si ya gastó los suyos. `t`: segundos, reloj monótono. */
bool pair_intento(const char* ip, double t);

/** Quita el último intento apuntado de esa dirección (no fue un fallo). */
void pair_perdonar(const char* ip);

typedef struct {
    char*       linea;      // respuesta del demonio, tal cual; NULL si no la hay (lleva el token: pair_soltar)
    const char* codigo;     // sin respuesta: el error que hay que mandar
    const char* error;
    int         cierre;     // código de cierre del WebSocket y su motivo
    const char* motivo;
    char        nombre[64]; // del token, si se emparejó (para el registro)
} PairRespuesta;

/** Atiende el mensaje entero. huella: "" sin TLS. `conectar` abre una conexión nueva con el demonio (o -1). */
void pair_atender(const uint8_t* msg, size_t len, const char* ip, const char* huella, int (*conectar)(void),
                  PairRespuesta* r);

/** Borra de la memoria la respuesta y la libera. */
void pair_soltar(PairRespuesta* r);

#endif
