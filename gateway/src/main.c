// kintsugi-gateway: la pasarela entre los programas de otros equipos
// (`daemon.connect`) y el demonio kintsugid. Cada conexión WebSocket abre la
// suya al socket del demonio y la empieza con `remote TOKEN`: el demonio
// comprueba el token y le da sus permisos y nada más. La pasarela no tiene
// permisos propios ni decide qué orden vale; solo pasa líneas enteras.
// Quien aún no tiene token puede empezar con `pair` y un código (pair.c).
// Cómo funciona: README.md
#define _GNU_SOURCE
#include "canal.h"
#include "pair.h"
#include "websocket.h"
#include <arpa/inet.h>
#include <errno.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <fcntl.h>
#include <openssl/x509.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define SOCKET_DEMONIO "/run/kintsugi/kintsugi.sock"
#define TOKEN_MAX 4096                    // en base64, como en el cliente
#define RESPUESTA_MAX (2u * 1024 * 1024)  // una línea del demonio (KLINEA_MAX y algo)
#define ORIGENES_MAX 16
#define MENSAJES_POR_SEGUNDO 100
#define SALIDA_INICIAL (16u * 1024)       // crece hasta RESPUESTA_MAX y vuelve al vaciarse
#define JUNTAR_MAX 4096                   // hasta aquí, cabecera y datos salen en un envío
#define SIN_TOKEN_MAX 64                  // conexiones que aún no han dicho quién son
// Plazos, en segundos. Los tres primeros cuentan desde que se acepta la conexión.
#define PLAZO_TLS 10
#define PLAZO_CABECERA 20
#define PLAZO_TOKEN 30
#define PLAZO_ENVIO 30                    // un mensaje entero hacia el otro equipo
#define PLAZO_DEMONIO 30
#define AVISO_CADUCA (30 * 24 * 3600)     // antes de que caduque el certificado

// --- configuración (solo se escribe antes de aceptar conexiones) -----------

static struct {
    char        host[256];
    char        puerto[16];
    const char* cert;
    const char* clave;
    const char* origenes[ORIGENES_MAX];
    int         n_origenes;
    const char* socket;
    int         max_conexiones;
    int         max_por_ip;
    int         inactivo_s;
    bool        confiar_proxy;
} cfg = { .host = "127.0.0.1", .puerto = "7443", .max_conexiones = 200, .max_por_ip = 16, .inactivo_s = 600 };

static SSL_CTX* ctx_tls;   // con lock: SIGHUP lo cambia
static atomic_bool parar, recargar;
static int tubo[2] = { -1, -1 };   // lo que dicen las señales, al bucle de main

// --- conexiones abiertas: cuántas en total y por IP --------------------------

typedef struct {
    char ip[64];
    int  n;
} PorIp;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t  sin_conexiones = PTHREAD_COND_INITIALIZER;
static int    activas;     // hilos vivos (también los que aún no pasaron la cabecera)
static int    sin_token;   // de esas, las que el demonio aún no ha aceptado
static PorIp* por_ip;
static size_t n_por_ip;

static void registro(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
static void registro(const char* fmt, ...) {
    char texto[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(texto, sizeof texto, fmt, ap);
    va_end(ap);
    // Una sola llamada: las líneas de varios hilos no se mezclan.
    fprintf(stderr, "kintsugi-gateway: %s\n", texto);
}

// Cuenta una conexión más desde esa IP; false si ya tiene el máximo.
static bool ip_entrar(const char* ip) {
    pthread_mutex_lock(&lock);
    size_t i = 0;
    while (i < n_por_ip && strcmp(por_ip[i].ip, ip) != 0) i++;
    bool ok = true;
    if (i < n_por_ip) {
        if (por_ip[i].n >= cfg.max_por_ip) ok = false;
        else por_ip[i].n++;
    } else {
        PorIp* mas = realloc(por_ip, (n_por_ip + 1) * sizeof *por_ip);
        if (!mas) ok = false;
        else {
            por_ip = mas;
            snprintf(por_ip[n_por_ip].ip, sizeof por_ip[n_por_ip].ip, "%s", ip);
            por_ip[n_por_ip++].n = 1;
        }
    }
    pthread_mutex_unlock(&lock);
    return ok;
}

static void ip_salir(const char* ip) {
    pthread_mutex_lock(&lock);
    for (size_t i = 0; i < n_por_ip; i++)
        if (strcmp(por_ip[i].ip, ip) == 0) {
            if (--por_ip[i].n == 0) por_ip[i] = por_ip[--n_por_ip];
            break;
        }
    pthread_mutex_unlock(&lock);
}

// --- mensajes hacia el otro equipo --------------------------------------------

static bool enviar_trama(Canal* c, int opcode, const void* datos, size_t len) {
    double hasta = canal_ahora() + PLAZO_ENVIO;
    uint8_t junto[10 + JUNTAR_MAX];
    size_t n = ws_trama_cabecera(junto, opcode, len);
    if (len <= JUNTAR_MAX) {
        if (len) memcpy(junto + n, datos, len);
        return canal_escribir(c, junto, n + len, hasta);
    }
    return canal_escribir(c, junto, n, hasta) && canal_escribir(c, datos, len, hasta);
}

static void enviar_cierre(Canal* c, int codigo, const char* motivo) {
    uint8_t datos[125];
    size_t n = strlen(motivo);
    if (n > sizeof datos - 2) n = sizeof datos - 2;
    datos[0] = (uint8_t)(codigo >> 8);
    datos[1] = (uint8_t)codigo;
    memcpy(datos + 2, motivo, n);
    enviar_trama(c, WS_CIERRE, datos, n + 2);
}

static void enviar_error(Canal* c, const char* codigo, const char* error) {
    char linea[256];
    int n = snprintf(linea, sizeof linea, "{\"version\":1,\"ok\":false,\"code\":\"%s\",\"error\":\"%s\"}", codigo, error);
    enviar_trama(c, WS_TEXTO, linea, (size_t)n);
}

static void responder_http(Canal* c, const char* estado, const char* texto) {
    char r[512];
    int n = snprintf(r, sizeof r,
                     "HTTP/1.1 %s\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: %zu\r\n"
                     "Connection: close\r\n\r\n%s",
                     estado, strlen(texto), texto);
    canal_escribir(c, r, (size_t)n, canal_ahora() + PLAZO_CABECERA);
}

// ¿Es una dirección IP de esta máquina? Un nombre no vale, aunque empiece por 127.
static bool es_local(const char* ip) {
    struct in_addr v4;
    struct in6_addr v6;
    if (inet_pton(AF_INET, ip, &v4) == 1) return ntohl(v4.s_addr) >> 24 == 127;
    return inet_pton(AF_INET6, ip, &v6) == 1 &&
           (IN6_IS_ADDR_LOOPBACK(&v6) || (IN6_IS_ADDR_V4MAPPED(&v6) && v6.s6_addr[12] == 127));
}

static void texto_ip(const struct sockaddr_storage* de, char* out, size_t size) {
    const struct in6_addr* v6 = &((const struct sockaddr_in6*)de)->sin6_addr;
    if (de->ss_family != AF_INET6) inet_ntop(AF_INET, &((const struct sockaddr_in*)de)->sin_addr, out, (socklen_t)size);
    else if (IN6_IS_ADDR_V4MAPPED(v6)) inet_ntop(AF_INET, v6->s6_addr + 12, out, (socklen_t)size);
    else inet_ntop(AF_INET6, v6, out, (socklen_t)size);
}

static int conectar_demonio(void) {
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct sockaddr_un dir = { .sun_family = AF_UNIX };
    if (strlen(cfg.socket) >= sizeof dir.sun_path) {
        close(fd);
        return -1;
    }
    memcpy(dir.sun_path, cfg.socket, strlen(cfg.socket) + 1);
    if (connect(fd, (struct sockaddr*)&dir, sizeof dir) != 0) {
        close(fd);
        return -1;
    }
    return fd;
}

// --- una conexión ------------------------------------------------------------

typedef struct {
    int  fd;
    char ip[64];
} Nueva;

typedef struct {
    Canal    canal;
    char     ip[64];
    bool     ip_contada;
    int      demonio;
    uint8_t* entrada;     // bytes del otro equipo sin procesar
    size_t   entrada_len;
    uint8_t* mensaje;     // mensaje en curso (fragmentos)
    size_t   mensaje_len;
    bool     en_mensaje;
    char*    salida;      // bytes del demonio hasta el siguiente \n
    size_t   salida_len;
    size_t   salida_cap;
    double   ultimo;      // último mensaje del otro equipo
    double   segundo;
    int      mensajes;
    bool     remota;      // el demonio aceptó el token
    char     nombre[64];  // del token (para el registro)
} Conexion;

// Lee del otro equipo lo que haya, sin esperar; false si se cerró.
static bool leer_equipo(Conexion* c) {
    size_t cap = WS_MENSAJE_MAX + 64;
    if (c->entrada_len >= cap) return false;
    ssize_t r = canal_leer(&c->canal, c->entrada + c->entrada_len, cap - c->entrada_len);
    if (r < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return true;
    if (r <= 0) return false;
    c->entrada_len += (size_t)r;
    return true;
}

// Manda una línea al demonio, con su \n, en un solo envío si cabe.
static bool al_demonio(Conexion* c, const uint8_t* linea, size_t len) {
    double hasta = canal_ahora() + PLAZO_DEMONIO;
    for (size_t hecho = 0; hecho < len + 1;) {
        struct iovec partes[2] = { { (void*)(linea + (hecho < len ? hecho : len)), hecho < len ? len - hecho : 0 }, { "\n", 1 } };
        struct msghdr m = { .msg_iov = partes, .msg_iovlen = 2 };
        ssize_t w = sendmsg(c->demonio, &m, MSG_NOSIGNAL | MSG_DONTWAIT);
        if (w < 0 && errno == EINTR) continue;
        if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) && canal_esperar(c->demonio, POLLOUT, hasta)) continue;
        if (w <= 0) return false;
        hecho += (size_t)w;
    }
    return true;
}

// Sitio para leer más del demonio. false: la línea pasa de RESPUESTA_MAX, o no hay memoria.
static bool hueco_salida(Conexion* c) {
    if (c->salida_len < c->salida_cap) return true;
    if (c->salida_cap >= RESPUESTA_MAX) return false;
    size_t cap = c->salida_cap ? c->salida_cap * 2 : SALIDA_INICIAL;
    char* mas = realloc(c->salida, cap);
    if (!mas) return false;
    c->salida = mas;
    c->salida_cap = cap;
    return true;
}

// Quita lo ya enviado. Una respuesta grande no se queda con su memoria.
static void soltar_salida(Conexion* c, size_t n) {
    c->salida_len -= n;
    if (c->salida_len) {
        memmove(c->salida, c->salida + n, c->salida_len);
    } else if (c->salida_cap > SALIDA_INICIAL) {
        free(c->salida);
        c->salida = NULL;
        c->salida_cap = 0;
    }
}

// Espera una línea del demonio.
static char* linea_demonio(Conexion* c) {
    double hasta = canal_ahora() + PLAZO_DEMONIO;
    for (;;) {
        char* nl = c->salida_len ? memchr(c->salida, '\n', c->salida_len) : NULL;
        if (nl) {
            size_t n = (size_t)(nl - c->salida);
            char* linea = strndup(c->salida, n);
            soltar_salida(c, n + 1);
            return linea;
        }
        if (!hueco_salida(c) || !canal_esperar(c->demonio, POLLIN, hasta)) return NULL;
        ssize_t r = recv(c->demonio, c->salida + c->salida_len, c->salida_cap - c->salida_len, MSG_DONTWAIT);
        if (r < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (r <= 0) return NULL;
        c->salida_len += (size_t)r;
    }
}

// El primer mensaje es el token: se lo pasa al demonio con `remote`.
static bool abrir_remota(Conexion* c, const uint8_t* token, size_t len) {
    while (len > 0 && (token[len - 1] == ' ' || token[len - 1] == '\t')) len--;
    if (len > 7 && memcmp(token, "remote ", 7) == 0) {   // también "remote TOKEN"
        token += 7;
        len -= 7;
    }
    if (len > TOKEN_MAX || !ws_base64_valido((const char*)token, len)) {
        enviar_error(&c->canal, "invalid_token", "the first message must be the remote token");
        enviar_cierre(&c->canal, 1008, "invalid token");
        return false;
    }
    c->demonio = conectar_demonio();
    if (c->demonio < 0) {
        enviar_error(&c->canal, "no_daemon", "the daemon is not running");
        enviar_cierre(&c->canal, 1011, "no daemon");
        return false;
    }
    size_t n = len + 8;
    uint8_t* orden = malloc(n);
    if (!orden) return false;
    memcpy(orden, "remote ", 7);
    memcpy(orden + 7, token, len);
    bool ok = al_demonio(c, orden, len + 7);
    free(orden);
    char* respuesta = ok ? linea_demonio(c) : NULL;
    if (!respuesta) {
        enviar_error(&c->canal, "no_daemon", "the daemon did not answer");
        enviar_cierre(&c->canal, 1011, "no daemon");
        return false;
    }
    enviar_trama(&c->canal, WS_TEXTO, respuesta, strlen(respuesta));
    const char* ok_txt = strstr(respuesta, "\"ok\":");
    c->remota = ok_txt && strncmp(ok_txt + 5, "true", 4) == 0;
    if (c->remota) {
        pthread_mutex_lock(&lock);
        sin_token--;
        pthread_mutex_unlock(&lock);
        const char* nombre = strstr(respuesta, "\"remote\":\"");
        if (nombre) {
            nombre += 10;
            size_t k = strcspn(nombre, "\"");
            snprintf(c->nombre, sizeof c->nombre, "%.*s", (int)(k < 63 ? k : 63), nombre);
        }
        registro("%s: remote \"%s\" connected", c->ip, c->nombre);
    } else {
        registro("%s: token refused", c->ip);
        enviar_cierre(&c->canal, 1008, "token refused");
    }
    free(respuesta);
    return c->remota;
}

// El primer mensaje es `pair`: contesta y cierra, sin dejar nada abierto con el demonio.
static void emparejar(Conexion* c, const uint8_t* datos, size_t len) {
    PairRespuesta r;
    char huella[PAIR_HUELLA + 1] = "";
    if (c->canal.ssl) pair_huella(c->canal.ssl, huella);
    pair_atender(datos, len, c->ip, huella, conectar_demonio, &r);
    if (r.linea) enviar_trama(&c->canal, WS_TEXTO, r.linea, strlen(r.linea));
    else enviar_error(&c->canal, r.codigo, r.error);
    // Ni la prueba ni el token: solo el motivo y, si se emparejó, el nombre.
    if (r.nombre[0]) registro("%s: %s \"%s\"", c->ip, r.motivo, r.nombre);
    else registro("%s: pair: %s", c->ip, r.motivo);
    enviar_cierre(&c->canal, r.cierre, r.motivo);
    pair_soltar(&r);
}

// Un mensaje entero del otro equipo. false: cerrar.
static bool mensaje(Conexion* c, const uint8_t* datos, size_t len) {
    if (!ws_utf8_valido(datos, len)) {
        enviar_cierre(&c->canal, 1007, "invalid UTF-8");
        return false;
    }
    if (!c->remota && pair_es(datos, len)) {
        emparejar(c, datos, len);
        return false;
    }
    if (!c->remota) return abrir_remota(c, datos, len);
    double t = canal_ahora();
    if (t - c->segundo >= 1.0) {
        c->segundo = t;
        c->mensajes = 0;
    }
    if (++c->mensajes > MENSAJES_POR_SEGUNDO) {
        enviar_error(&c->canal, "limit", "too many messages (at most 100 per second)");
        return true;
    }
    if (!ws_linea_valida(datos, len, WS_MENSAJE_MAX)) {
        enviar_error(&c->canal, "usage", "one command per message, without line breaks");
        return true;
    }
    return al_demonio(c, datos, len);
}

// Procesa las tramas enteras que haya en la entrada. false: cerrar.
static bool tramas(Conexion* c) {
    size_t pos = 0;
    bool seguir = true;
    while (seguir) {
        WsTrama t;
        int r = ws_trama_leer(c->entrada + pos, c->entrada_len - pos, &t);
        if (r == 0) break;
        if (r < 0) {
            enviar_cierre(&c->canal, -r, r == -1009 ? "message too big" : "protocol error");
            return false;
        }
        uint8_t* datos = c->entrada + pos + t.cabecera;
        size_t len = (size_t)t.largo;
        ws_desenmascarar(datos, len, t.mascara);
        pos += t.cabecera + len;
        c->ultimo = canal_ahora();
        switch (t.opcode) {
            case WS_PING:
                seguir = enviar_trama(&c->canal, WS_PONG, datos, len);
                break;
            case WS_PONG:
                break;
            case WS_CIERRE:
                enviar_trama(&c->canal, WS_CIERRE, datos, len >= 2 ? 2 : 0);
                return false;
            case WS_BINARIO:
                enviar_cierre(&c->canal, 1003, "text messages only");
                return false;
            case WS_TEXTO:
            case WS_CONTINUA:
                if ((t.opcode == WS_TEXTO) == c->en_mensaje) {
                    enviar_cierre(&c->canal, 1002, "bad fragment");
                    return false;
                }
                if (c->mensaje_len + len > WS_MENSAJE_MAX) {
                    enviar_cierre(&c->canal, 1009, "message too big");
                    return false;
                }
                memcpy(c->mensaje + c->mensaje_len, datos, len);
                c->mensaje_len += len;
                c->en_mensaje = !t.fin;
                if (t.fin) {
                    seguir = mensaje(c, c->mensaje, c->mensaje_len);
                    c->mensaje_len = 0;
                }
                break;
        }
    }
    memmove(c->entrada, c->entrada + pos, c->entrada_len - pos);
    c->entrada_len -= pos;
    return seguir;
}

// Pasa al otro equipo las líneas enteras que mandó el demonio. false: cerrar.
static bool del_demonio(Conexion* c) {
    if (!hueco_salida(c)) {
        enviar_cierre(&c->canal, 1009, "answer too big");
        return false;
    }
    ssize_t r = recv(c->demonio, c->salida + c->salida_len, c->salida_cap - c->salida_len, MSG_DONTWAIT);
    if (r < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK)) return true;
    if (r <= 0) {
        enviar_cierre(&c->canal, 1008, "closed by the daemon");
        return false;
    }
    c->salida_len += (size_t)r;
    size_t pos = 0;
    for (char* nl; (nl = memchr(c->salida + pos, '\n', c->salida_len - pos));) {
        size_t n = (size_t)(nl - (c->salida + pos));
        if (!enviar_trama(&c->canal, WS_TEXTO, c->salida + pos, n)) return false;
        pos += n + 1;
    }
    if (pos) soltar_salida(c, pos);
    return true;
}

// Cuenta la conexión en su IP. false: ya tiene el máximo.
static bool contar_ip(Conexion* c) {
    c->ip_contada = ip_entrar(c->ip);
    if (!c->ip_contada) registro("%s: too many connections from this address", c->ip);
    return c->ip_contada;
}

// El certificado de ahora, con una referencia propia; NULL sin TLS.
static SSL_CTX* tls_actual(void) {
    pthread_mutex_lock(&lock);
    SSL_CTX* ctx = ctx_tls;
    if (ctx) SSL_CTX_up_ref(ctx);
    pthread_mutex_unlock(&lock);
    return ctx;
}

static void atender(Conexion* c) {
    double inicio = canal_ahora();
    if (!canal_preparar(&c->canal)) return;
    // Desde el principio: las que no llegan a decir nada también ocupan sitio.
    // Detrás de un proxy (--trust-proxy) la IP se sabe al leer la cabecera.
    bool tras_proxy = cfg.confiar_proxy && es_local(c->ip);
    if (!tras_proxy && !contar_ip(c)) {
        if (cfg.cert) return;
        responder_http(&c->canal, "429 Too Many Requests", "too many connections\n");
        // Lo que ya mandó, para que cerrar no le borre la respuesta.
        shutdown(c->canal.fd, SHUT_WR);
        if (canal_esperar(c->canal.fd, POLLIN, canal_ahora() + 1)) (void)!canal_leer(&c->canal, c->entrada, WS_MENSAJE_MAX);
        return;
    }
    if (cfg.cert) {
        SSL_CTX* ctx = tls_actual();
        bool ok = canal_aceptar(&c->canal, ctx, inicio + PLAZO_TLS);
        SSL_CTX_free(ctx);   // la conexión tiene su referencia
        if (!ok) return;
    }
    // La cabecera HTTP, con su plazo.
    WsPeticion pet;
    long cabecera = 0;
    double hasta = cfg.cert ? inicio + PLAZO_CABECERA : inicio + PLAZO_CABECERA - PLAZO_TLS;
    while (cabecera == 0) {
        if (!canal_pendiente(&c->canal) && !canal_esperar(c->canal.fd, POLLIN, hasta)) return;
        if (canal_ahora() > hasta || !leer_equipo(c)) return;
        cabecera = ws_peticion_leer((const char*)c->entrada, c->entrada_len, &pet);
    }
    if (cabecera < 0) {
        responder_http(&c->canal, "400 Bad Request", "bad request\n");
        return;
    }
    if (!pet.websocket) {
        if (strcmp(pet.ruta, "/health") == 0) responder_http(&c->canal, "200 OK", "ok\n");
        else responder_http(&c->canal, "426 Upgrade Required", "kintsugi-gateway: connect with a WebSocket\n");
        return;
    }
    if (cfg.n_origenes > 0) {
        bool vale = false;
        for (int i = 0; i < cfg.n_origenes && !vale; i++) vale = strcmp(pet.origen, cfg.origenes[i]) == 0;
        if (!vale) {
            registro("%s: origin not allowed: %s", c->ip, pet.origen[0] ? pet.origen : "(none)");
            responder_http(&c->canal, "403 Forbidden", "origin not allowed\n");
            return;
        }
    }
    if (tras_proxy) {   // la IP es la que él dice
        if (pet.ip_real[0]) snprintf(c->ip, sizeof c->ip, "%s", pet.ip_real);
        if (!contar_ip(c)) {
            responder_http(&c->canal, "429 Too Many Requests", "too many connections\n");
            return;
        }
    }
    char aceptar[32];
    ws_aceptar(pet.clave, aceptar, sizeof aceptar);
    char r[256];
    int n = snprintf(r, sizeof r,
                     "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                     "Sec-WebSocket-Accept: %s\r\n\r\n", aceptar);
    if (!canal_escribir(&c->canal, r, (size_t)n, inicio + PLAZO_TOKEN)) return;
    memmove(c->entrada, c->entrada + cabecera, c->entrada_len - (size_t)cabecera);
    c->entrada_len -= (size_t)cabecera;

    // Desde aquí: tramas.
    c->ultimo = canal_ahora();
    double token_hasta = inicio + PLAZO_TOKEN;
    if (!tramas(c)) return;
    while (!atomic_load(&parar)) {
        struct pollfd pf[2] = { { c->canal.fd, POLLIN, 0 }, { c->demonio, POLLIN, 0 } };
        int espera = canal_pendiente(&c->canal) ? 0 : 1000;
        int listos = poll(pf, c->demonio >= 0 ? 2 : 1, espera);
        if (listos < 0 && errno != EINTR) break;
        if (canal_pendiente(&c->canal) || (pf[0].revents & (POLLIN | POLLHUP | POLLERR))) {
            if (!leer_equipo(c) || !tramas(c)) break;
        }
        if (c->demonio >= 0 && (pf[1].revents & (POLLIN | POLLHUP | POLLERR)) && !del_demonio(c)) break;
        double t = canal_ahora();
        if (!c->remota && t > token_hasta) {
            enviar_cierre(&c->canal, 1008, "no token");
            break;
        }
        if (t - c->ultimo > cfg.inactivo_s) {
            enviar_cierre(&c->canal, 1001, "idle");
            break;
        }
    }
    if (atomic_load(&parar)) enviar_cierre(&c->canal, 1001, "gateway stopping");
}

static void* hilo(void* arg) {
    Nueva* nueva = arg;
    Conexion c = { .canal = { nueva->fd, NULL }, .demonio = -1 };
    snprintf(c.ip, sizeof c.ip, "%s", nueva->ip);
    free(nueva);
    c.entrada = malloc(WS_MENSAJE_MAX + 64);
    c.mensaje = malloc(WS_MENSAJE_MAX);
    if (c.entrada && c.mensaje) atender(&c);
    if (c.remota) registro("%s: remote \"%s\" disconnected", c.ip, c.nombre);
    if (c.ip_contada) ip_salir(c.ip);
    canal_cerrar(&c.canal);
    if (c.demonio >= 0) close(c.demonio);
    free(c.entrada);
    free(c.mensaje);
    free(c.salida);
    pthread_mutex_lock(&lock);
    if (!c.remota) sin_token--;
    if (--activas == 0) pthread_cond_broadcast(&sin_conexiones);
    pthread_mutex_unlock(&lock);
    return NULL;
}

// --- arranque ------------------------------------------------------------------

static void al_llegar(int sig) {
    int antes = errno;
    atomic_store(sig == SIGHUP ? &recargar : &parar, true);
    (void)!write(tubo[1], "x", 1);
    errno = antes;
}

// Avisa si el certificado caducó o está cerca. Con uno caducado no entra nadie.
static void avisar_caducidad(SSL_CTX* ctx) {
    const ASN1_TIME* fin = X509_get0_notAfter(SSL_CTX_get0_certificate(ctx));
    int dias = 0, segundos = 0;
    if (!ASN1_TIME_diff(&dias, &segundos, NULL, fin)) return;
    if (dias < 0 || segundos < 0) registro("the certificate EXPIRED: make another with kintsugictl gateway renew");
    else if (dias * 86400L + segundos < AVISO_CADUCA)
        registro("the certificate expires in %d days: renew it with kintsugictl gateway renew", dias);
}

// SIGHUP: el certificado de ahora vale para las conexiones nuevas; las abiertas siguen.
static void releer_certificado(void) {
    if (!cfg.cert) return;
    char err[256];
    SSL_CTX* nuevo = canal_tls(cfg.cert, cfg.clave, err, sizeof err);
    if (!nuevo) {
        registro("%s; it goes on with the one it had", err);
        return;
    }
    pthread_mutex_lock(&lock);
    SSL_CTX* viejo = ctx_tls;
    ctx_tls = nuevo;
    pthread_mutex_unlock(&lock);
    SSL_CTX_free(viejo);
    registro("certificate read again");
    avisar_caducidad(nuevo);
}

// Un socket que escucha, o -1 (errno). Host "*": todas las direcciones, IPv6 e IPv4 a la
// vez, o solo IPv4 si el equipo no tiene IPv6.
static int escuchar(char* err, size_t err_size) {
    bool todas = strcmp(cfg.host, "*") == 0;
    static const char* const TODAS[] = { "::", "0.0.0.0" };
    int fd = -1;
    for (int i = 0; i < (todas ? 2 : 1) && fd < 0; i++) {
        struct addrinfo pista = { .ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM, .ai_flags = AI_PASSIVE };
        struct addrinfo* dirs = NULL;
        int e = getaddrinfo(todas ? TODAS[i] : cfg.host, cfg.puerto, &pista, &dirs);
        if (e != 0) {
            snprintf(err, err_size, "%s: %s", cfg.host, gai_strerror(e));
            continue;
        }
        for (struct addrinfo* d = dirs; d && fd < 0; d = d->ai_next) {
            fd = socket(d->ai_family, d->ai_socktype | SOCK_CLOEXEC | SOCK_NONBLOCK, d->ai_protocol);
            int uno = 1, cero = 0;
            bool ok = fd >= 0 && setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &uno, sizeof uno) == 0 &&
                      (!todas || d->ai_family != AF_INET6 || setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &cero, sizeof cero) == 0) &&
                      bind(fd, d->ai_addr, d->ai_addrlen) == 0 && listen(fd, 64) == 0;
            if (ok) break;
            snprintf(err, err_size, "could not listen on %s:%s: %s", cfg.host, cfg.puerto, strerror(errno));
            if (fd >= 0) close(fd);
            fd = -1;
        }
        freeaddrinfo(dirs);
    }
    return fd;
}

static void ayuda(FILE* f) {
    fprintf(f,
            "Usage: kintsugi-gateway [options]\n"
            "\n"
            "Lets programs on other computers use the daemon of this one (daemon.connect).\n"
            "Each connection starts with a remote token (kintsugictl remote add) and gets\n"
            "its permissions and nothing more. Another computer can get its token with a code\n"
            "(kintsugictl remote pair here, kintsugictl remote connect there).\n"
            "To set it up as a service: kintsugictl gateway setup\n"
            "\n"
            "Options:\n"
            "  --listen HOST:PORT     where to listen (127.0.0.1:7443; port 0: any free port;\n"
            "                         host *: every address, IPv4 and IPv6)\n"
            "  --cert FILE --key FILE TLS certificate and key (wss://); without them it only\n"
            "                         listens on this machine (127.0.0.1 or ::1). SIGHUP reads\n"
            "                         them again, without closing any connection\n"
            "  --origin ORIGIN        only pages from this origin (repeat for more; default: any)\n"
            "  --socket PATH          the daemon socket (KINTSUGI_SOCKET or " SOCKET_DEMONIO ")\n"
            "  --max-connections N    open connections in total (200)\n"
            "  --max-per-ip N         open connections from one address (16)\n"
            "  --idle SECONDS         close a connection without messages after this (600)\n"
            "  --trust-proxy          behind a local proxy: take the address from X-Forwarded-For\n"
            "  -h, --help             show this help\n");
}

static int entero(const char* texto, int min, int max) {
    char* fin = NULL;
    long v = strtol(texto, &fin, 10);
    return fin && fin != texto && !*fin && v >= min && v <= max ? (int)v : -1;
}

int main(int argc, char** argv) {
    cfg.socket = getenv("KINTSUGI_SOCKET");
    if (!cfg.socket || !cfg.socket[0]) cfg.socket = SOCKET_DEMONIO;
    for (int i = 1; i < argc; i++) {
        const char* a = argv[i];
        const char* v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!strcmp(a, "-h") || !strcmp(a, "--help")) {
            ayuda(stdout);
            return 0;
        } else if (!strcmp(a, "--trust-proxy")) {
            cfg.confiar_proxy = true;
            continue;
        } else if (!v) {
            fprintf(stderr, "kintsugi-gateway: invalid option: %s\n\n", a);
            ayuda(stderr);
            return 2;
        }
        i++;
        if (!strcmp(a, "--listen")) {
            const char* dos = strrchr(v, ':');
            size_t n = dos ? (size_t)(dos - v) : 0;
            if (n >= 2 && v[0] == '[' && v[n - 1] == ']') {   // [::1]:7443
                v++;
                n -= 2;
            }
            if (!dos || n == 0 || n >= sizeof cfg.host || entero(dos + 1, 0, 65535) < 0) {
                fprintf(stderr, "kintsugi-gateway: --listen wants HOST:PORT\n");
                return 2;
            }
            memcpy(cfg.host, v, n);
            cfg.host[n] = '\0';
            snprintf(cfg.puerto, sizeof cfg.puerto, "%s", dos + 1);
        } else if (!strcmp(a, "--cert")) {
            cfg.cert = v;
        } else if (!strcmp(a, "--key")) {
            cfg.clave = v;
        } else if (!strcmp(a, "--origin")) {
            if (cfg.n_origenes >= ORIGENES_MAX) {
                fprintf(stderr, "kintsugi-gateway: at most %d --origin\n", ORIGENES_MAX);
                return 2;
            }
            cfg.origenes[cfg.n_origenes++] = v;
        } else if (!strcmp(a, "--socket")) {
            cfg.socket = v;
        } else if (!strcmp(a, "--max-connections") && (cfg.max_conexiones = entero(v, 1, 100000)) > 0) {
        } else if (!strcmp(a, "--max-per-ip") && (cfg.max_por_ip = entero(v, 1, 100000)) > 0) {
        } else if (!strcmp(a, "--idle") && (cfg.inactivo_s = entero(v, 1, 86400 * 7)) > 0) {
        } else {
            fprintf(stderr, "kintsugi-gateway: invalid option: %s %s\n\n", a, v);
            ayuda(stderr);
            return 2;
        }
    }
    if (!cfg.cert != !cfg.clave) {
        fprintf(stderr, "kintsugi-gateway: --cert and --key go together\n");
        return 2;
    }
    bool local = !strcmp(cfg.host, "localhost") || es_local(cfg.host);
    if (!cfg.cert && !local) {
        // Sin TLS el token viajaría en claro.
        fprintf(stderr, "kintsugi-gateway: without --cert and --key it only listens on 127.0.0.1 or ::1\n"
                        "(give a certificate, or put a TLS proxy in front)\n");
        return 2;
    }
    if (cfg.cert) {
        char err[256];
        ctx_tls = canal_tls(cfg.cert, cfg.clave, err, sizeof err);
        if (!ctx_tls) {
            fprintf(stderr, "kintsugi-gateway: %s\n", err);
            return 1;
        }
        avisar_caducidad(ctx_tls);
    }

    char motivo[400] = "";
    int escucha = escuchar(motivo, sizeof motivo);
    if (escucha < 0) {
        fprintf(stderr, "kintsugi-gateway: %s\n", motivo);
        return 1;
    }
    struct sockaddr_storage dir;
    socklen_t dir_len = sizeof dir;
    getsockname(escucha, (struct sockaddr*)&dir, &dir_len);
    int puerto = dir.ss_family == AF_INET6 ? ntohs(((struct sockaddr_in6*)&dir)->sin6_port)
                                           : ntohs(((struct sockaddr_in*)&dir)->sin_port);

    if (pipe2(tubo, O_CLOEXEC | O_NONBLOCK) != 0) return 1;
    struct sigaction sa = { .sa_handler = al_llegar };
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
    // Lo primero que imprime: las pruebas leen el puerto de aquí.
    printf("kintsugi-gateway: listening on %s:%d (%s), daemon at %s\n", cfg.host, puerto, ctx_tls ? "wss" : "ws",
           cfg.socket);
    fflush(stdout);

    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    while (!atomic_load(&parar)) {
        struct pollfd pf[2] = { { escucha, POLLIN, 0 }, { tubo[0], POLLIN, 0 } };
        int listos = poll(pf, 2, 24 * 3600 * 1000);
        if (listos < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (listos == 0 && ctx_tls) avisar_caducidad(ctx_tls);
        if (pf[1].revents) {
            char nada[16];
            while (read(tubo[0], nada, sizeof nada) > 0) {}
            if (atomic_exchange(&recargar, false)) releer_certificado();
            continue;
        }
        if (!(pf[0].revents & POLLIN)) continue;
        struct sockaddr_storage de;
        socklen_t de_len = sizeof de;
        int fd = accept4(escucha, (struct sockaddr*)&de, &de_len, SOCK_CLOEXEC);
        if (fd < 0) {
            // Sin descriptores o sin memoria, la conexión sigue en la cola y poll volvería al
            // momento: un respiro, que una señal corta.
            if (errno == EMFILE || errno == ENFILE || errno == ENOBUFS || errno == ENOMEM) canal_esperar(tubo[0], POLLIN, canal_ahora() + 0.1);
            continue;
        }
        Nueva* nueva = calloc(1, sizeof *nueva);
        if (!nueva) {
            close(fd);
            continue;
        }
        nueva->fd = fd;
        texto_ip(&de, nueva->ip, sizeof nueva->ip);
        int uno = 1;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &uno, sizeof uno);
        pthread_mutex_lock(&lock);
        bool cabe = activas < cfg.max_conexiones && sin_token < SIN_TOKEN_MAX;
        if (cabe) activas++, sin_token++;
        pthread_mutex_unlock(&lock);
        pthread_t h;
        if (!cabe || pthread_create(&h, &attr, hilo, nueva) != 0) {
            if (cabe) {
                pthread_mutex_lock(&lock);
                activas--, sin_token--;
                pthread_mutex_unlock(&lock);
            }
            static const char LLENO[] = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            if (!cfg.cert) (void)!send(fd, LLENO, sizeof LLENO - 1, MSG_NOSIGNAL | MSG_DONTWAIT);
            close(fd);
            free(nueva);
        }
    }
    pthread_attr_destroy(&attr);
    atomic_store(&parar, true);
    close(escucha);
    // Cada hilo mira `parar` al menos una vez por segundo.
    struct timespec hasta;
    clock_gettime(CLOCK_REALTIME, &hasta);
    hasta.tv_sec += 5;
    pthread_mutex_lock(&lock);
    while (activas > 0 && pthread_cond_timedwait(&sin_conexiones, &lock, &hasta) == 0) {}
    int quedan = activas;
    pthread_mutex_unlock(&lock);
    if (quedan == 0) {
        free(por_ip);
        SSL_CTX_free(ctx_tls);
    }
    return 0;
}
