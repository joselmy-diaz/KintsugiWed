// El transporte de la pasarela (canal.h).
#define _GNU_SOURCE
#include "canal.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <openssl/err.h>
#include <poll.h>
#include <stdio.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

// TLS 1.3 y nada anterior, con AES-256 o ChaCha20 y un acuerdo de claves híbrido (curva elíptica
// más ML-KEM): lo que se grabe hoy no lo abre mañana un ordenador cuántico. Igual que en el cliente
// (kit/vm/src/remoto/remoto.c de Kintsugi).
#define TLS_GRUPOS "SecP384r1MLKEM1024:X25519MLKEM768"
#define TLS_CIFRADOS "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"

static bool tls_fuerte(SSL_CTX* ctx) {
    return SSL_CTX_set_min_proto_version(ctx, TLS1_3_VERSION) == 1 && SSL_CTX_set1_groups_list(ctx, TLS_GRUPOS) == 1 &&
           SSL_CTX_set_ciphersuites(ctx, TLS_CIFRADOS) == 1;
}

SSL_CTX* canal_tls(const char* cert, const char* clave, char* err, size_t err_size) {
    ERR_clear_error();
    SSL_CTX* ctx = SSL_CTX_new(TLS_server_method());
    if (!ctx || !tls_fuerte(ctx)) {
        snprintf(err, err_size, "cannot start TLS 1.3 with ML-KEM (OpenSSL 3.5 or later is needed)");
    } else if (SSL_CTX_use_certificate_chain_file(ctx, cert) != 1 || SSL_CTX_use_PrivateKey_file(ctx, clave, SSL_FILETYPE_PEM) != 1 ||
               SSL_CTX_check_private_key(ctx) != 1) {
        unsigned long e = ERR_get_error();
        const char* motivo = e ? ERR_reason_error_string(e) : NULL;
        snprintf(err, err_size, "could not load the certificate: %s", motivo ? motivo : "unknown error");
    } else {
        return ctx;
    }
    SSL_CTX_free(ctx);
    return NULL;
}

double canal_ahora(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + ts.tv_nsec / 1e9;
}

bool canal_esperar(int fd, short que, double hasta) {
    for (;;) {
        double queda = hasta - canal_ahora();
        if (queda <= 0) return false;
        struct pollfd p = { fd, que, 0 };
        int r = poll(&p, 1, (int)(queda * 1000) + 1);
        if (r > 0) return true;
        if (r < 0 && errno != EINTR) return false;
    }
}

bool canal_preparar(Canal* c) {
    int modo = fcntl(c->fd, F_GETFL);
    return modo >= 0 && fcntl(c->fd, F_SETFL, modo | O_NONBLOCK) == 0;
}

// Qué espera OpenSSL para seguir; 0 si no es cuestión de esperar.
static short falta(SSL* ssl, int r) {
    int e = SSL_get_error(ssl, r);
    return e == SSL_ERROR_WANT_READ ? POLLIN : e == SSL_ERROR_WANT_WRITE ? POLLOUT : 0;
}

bool canal_aceptar(Canal* c, SSL_CTX* ctx, double hasta) {
    c->ssl = SSL_new(ctx);
    if (!c->ssl || !SSL_set_fd(c->ssl, c->fd)) return false;
    for (;;) {
        ERR_clear_error();
        int r = SSL_accept(c->ssl);
        if (r > 0) return true;
        short que = falta(c->ssl, r);
        if (!que || !canal_esperar(c->fd, que, hasta)) return false;
    }
}

ssize_t canal_leer(Canal* c, void* buf, size_t n) {
    if (!c->ssl) {
        ssize_t r;
        do r = recv(c->fd, buf, n, 0);
        while (r < 0 && errno == EINTR);
        return r;
    }
    ERR_clear_error();
    int r = SSL_read(c->ssl, buf, n > INT_MAX ? INT_MAX : (int)n);
    if (r > 0) return r;
    if (SSL_get_error(c->ssl, r) == SSL_ERROR_ZERO_RETURN) return 0;
    errno = falta(c->ssl, r) ? EAGAIN : EIO;
    return -1;
}

bool canal_escribir(Canal* c, const void* buf, size_t n, double hasta) {
    const char* p = buf;
    while (n > 0) {
        ssize_t w;
        short que = 0;
        if (c->ssl) {
            ERR_clear_error();
            int r = SSL_write(c->ssl, p, n > INT_MAX ? INT_MAX : (int)n);
            if (r <= 0 && !(que = falta(c->ssl, r))) return false;
            w = r;
        } else {
            w = send(c->fd, p, n, MSG_NOSIGNAL);
            if (w < 0 && errno == EINTR) continue;
            if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) que = POLLOUT;
            else if (w <= 0) return false;
        }
        if (que) {
            if (!canal_esperar(c->fd, que, hasta)) return false;
            continue;
        }
        p += w;
        n -= (size_t)w;
    }
    return true;
}

bool canal_pendiente(const Canal* c) {
    return c->ssl && SSL_pending(c->ssl) > 0;
}

void canal_cerrar(Canal* c) {
    if (c->ssl) {
        ERR_clear_error();
        SSL_shutdown(c->ssl);
        SSL_free(c->ssl);
    }
    close(c->fd);
}
