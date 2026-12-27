// Un canal con el otro equipo: TCP o TLS, siempre sin bloquear y con plazos absolutos.
// El plazo es de la operación entera, no de cada byte: quien manda o lee a goteo no lo
// alarga. No sabe nada de WebSocket ni de tokens. Los tiempos, en segundos de canal_ahora().
#ifndef KINTSUGI_GATEWAY_CANAL_H
#define KINTSUGI_GATEWAY_CANAL_H

#include <openssl/ssl.h>
#include <stdbool.h>
#include <stddef.h>
#include <sys/types.h>

typedef struct {
    int  fd;
    SSL* ssl;   // NULL: sin TLS
} Canal;

/** Segundos de un reloj que no salta. */
double canal_ahora(void);

/** Espera a que `fd` pueda leer o escribir (POLLIN, POLLOUT). false: pasó el plazo, o falló. */
bool canal_esperar(int fd, short que, double hasta);

/** TLS 1.3 con acuerdo híbrido, y el certificado de esos archivos. NULL y el motivo en err. */
SSL_CTX* canal_tls(const char* cert, const char* clave, char* err, size_t err_size);

/** Deja el socket sin bloquear. Antes de cualquier otra cosa. */
bool canal_preparar(Canal* c);

/** El saludo de TLS entero en su plazo. */
bool canal_aceptar(Canal* c, SSL_CTX* ctx, double hasta);

/** Lo que haya: bytes, 0 si el otro lado cerró, o -1 (con errno EAGAIN si aún no hay nada). */
ssize_t canal_leer(Canal* c, void* buf, size_t n);

/** Todo, o false si no cupo en su plazo o se cortó. */
bool canal_escribir(Canal* c, const void* buf, size_t n, double hasta);

/** ¿Hay algo ya descifrado que poll no ve? */
bool canal_pendiente(const Canal* c);

/** Despide TLS sin esperar y cierra el socket. */
void canal_cerrar(Canal* c);

#endif
