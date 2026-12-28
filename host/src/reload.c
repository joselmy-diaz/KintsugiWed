// La página se vuelve a cargar sola al guardar uno de sus .pz (host/README.md).
//
// La página deja abierta una petición (site/src/reload.js, con EventSource) y su hilo
// espera a que el sistema avise de un cambio en las carpetas de los archivos (inotify):
// nadie pregunta cada poco. Lleva la hora en que se hizo la página (`since`), así que
// también se ve lo que cambió mientras no había nadie esperando.
#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define MAX_WAITING 48      // páginas esperando: que quede sitio para lo demás (MAX_CONNECTIONS)
#define BEAT_MS 25000       // cada cuánto se escribe algo, por si al otro lado ya no hay nadie
#define LIFE_MS 600000      // luego la página lo pide otra vez, y se vuelve a mirar su sesión
#define SETTLE_MS 60        // guardar varios archivos es un solo cambio
#define LOOK_MS 1000        // sin inotify

static atomic_int waiting;

typedef struct { char** at; size_t count; bool folders; } Sources;   // folders: también los .pz de al lado

bool reload_on(void) { return host.reload || !(host.site && site_public()); }

// El reloj de las fechas de los archivos.
int64_t reload_clock(void) {
    struct timespec t;
    clock_gettime(CLOCK_REALTIME_COARSE, &t);
    return (int64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

void reload_script(Buf* b, const char* address, int64_t since) {
    if (!reload_on()) return;
    buf_text(b, "<script type=\"module\">import { reload } from \"/_web/site/src/reload.js\"; reload(");
    buf_json(b, address);
    buf_printf(b, ", \"%lld\");</script>", (long long)since);
}

static void add(Sources* s, const char* path, size_t len) {
    s->at = must(realloc(s->at, (s->count + 1) * sizeof *s->at));
    s->at[s->count++] = must(strndup(path, len));
}

static void sources_free(Sources* s) {
    for (size_t i = 0; i < s->count; i++) free(s->at[i]);
    free(s->at);
}

// Los archivos de `file`, que dice kintsugictl. `here`: corre en este equipo (site.pz).
static void sources_of(Sources* s, const char* file, bool here) {
    Buf said = { 0 };
    size_t before = s->count;
    // Si no compila, puede arreglarlo un archivo que aún no existe.
    if (!programs_tool((char*[]){ (char*)host.kintsugictl, "module", "sources", (char*)file, here ? "--here" : NULL, NULL }, &said)) s->folders = true;
    for (const char* line = said.data; line && *line; line += strcspn(line, "\n"), line += *line == '\n')
        if (strncmp(line, "source /", 8) == 0) add(s, line + 7, strcspn(line + 7, "\n"));
    if (s->count == before) add(s, file, strlen(file));
    buf_free(&said);
}

static size_t folder_len(const char* path) {
    const char* slash = strrchr(path, '/');
    return slash && slash > path ? (size_t)(slash - path) : 1;
}

static int64_t changed_at(const struct timespec* t) { return (int64_t)t->tv_sec * 1000000000 + t->tv_nsec; }

static bool newer(const char* path, int64_t since, int64_t now) {
    struct stat st;
    int64_t at = stat(path, &st) == 0 ? changed_at(&st.st_ctim) : 0;
    return at > since && at <= now;   // una fecha del futuro no: la página se cargaría sin parar
}

/** ¿Cambió alguno después de `since`? Cuenta la fecha del nodo: un archivo viejo puesto encima
 *  también es un cambio. Uno que no está: la de su carpeta, que dice cuándo se quitó. */
static bool changed(const Sources* s, int64_t since) {
    int64_t now = reload_clock();
    for (size_t i = 0; i < s->count; i++) {
        if (newer(s->at[i], since, now)) return true;
        if (!s->folders && access(s->at[i], F_OK) == 0) continue;
        char* folder = must(strndup(s->at[i], folder_len(s->at[i])));
        bool other = newer(folder, since, now);
        free(folder);
        if (other) return true;
    }
    return false;
}

static int watch(const Sources* s) {
    int fd = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
    for (size_t i = 0; fd >= 0 && i < s->count; i++) {
        // La carpeta y no el archivo: muchos editores guardan otro y le cambian el nombre.
        char* folder = must(strndup(s->at[i], folder_len(s->at[i])));
        int w = inotify_add_watch(fd, folder, IN_CLOSE_WRITE | IN_MOVED_TO | IN_MOVED_FROM | IN_CREATE | IN_DELETE | IN_ATTRIB | IN_ONLYDIR);
        free(folder);
        if (w < 0) { close(fd); fd = -1; }
    }
    return fd;
}

static void drain(int fd) {
    char events[4096];
    while (read(fd, events, sizeof events) > 0) { }
}

/** Espera. true: hay que cargar la página otra vez. */
static bool wait_change(int fd, const Sources* s, int64_t since) {
    int notify = watch(s);   // antes de mirar: que no se escape nada en medio
    bool yes = changed(s, since);
    int64_t end = clock_ms() + LIFE_MS, beat = clock_ms() + BEAT_MS;
    while (!yes && clock_ms() < end) {
        struct pollfd p[2] = { { .fd = fd, .events = POLLIN | POLLRDHUP }, { .fd = notify, .events = POLLIN } };
        int64_t left = beat - clock_ms();
        if (notify < 0 && left > LOOK_MS) left = LOOK_MS;
        int n = poll(p, 2, left > 0 ? (int)left : 0);
        if (n < 0 && errno != EINTR) break;
        if (n > 0 && p[0].revents) break;   // cerró la pestaña (o la ocultó): no manda nada más
        if (n > 0 && p[1].revents) {
            usleep(SETTLE_MS * 1000);
            drain(notify);
        }
        yes = changed(s, since);
        if (!yes && clock_ms() >= beat) {
            if (!send_all(fd, ":\n\n", 3)) break;
            beat = clock_ms() + BEAT_MS;
        }
    }
    if (notify >= 0) close(notify);
    return yes;
}

void reload_answer(int fd, const Request* r, const char* program, const char* site, const char* const* more, void (*then)(int64_t since)) {
    // Solo las páginas de aquí. Un navegador lo dice siempre; la sesión ya se miró.
    const char* rest;
    bool ours = (!r->origin || (same_site(r->origin, r->host, &rest) && !*rest)) && (!r->fetch_site || strcmp(r->fetch_site, "same-origin") == 0);
    char* end = NULL;
    const char* text = strstr(r->query, "since=");
    long long since = text ? strtoll(text + 6, &end, 10) : 0;
    if (!ours) { respond(fd, r, 403, TYPE_TEXT, NULL, "", "forbidden\n", 10); return; }
    if (strcmp(r->method, "GET") != 0) { respond(fd, r, 405, TYPE_TEXT, NULL, "", "method not allowed\n", 19); return; }
    if (since <= 0) { respond(fd, r, 400, TYPE_TEXT, NULL, "", "bad request\n", 12); return; }
    if (atomic_fetch_add(&waiting, 1) >= MAX_WAITING) {
        respond(fd, r, 503, TYPE_TEXT, NULL, "", "too many pages\n", 15);
    } else if (respond_open(fd, "text/event-stream") && send_all(fd, "retry: 1000\n\n", 13)) {
        Sources s = { 0 };
        if (program) sources_of(&s, program, false);
        if (site) sources_of(&s, site, true);
        for (; more && *more; more++) add(&s, *more, strlen(*more));
        if (wait_change(fd, &s, since)) {
            if (then) then(since);
            static const char EVENT[] = "event: reload\ndata:\n\n";
            send_all(fd, EVENT, sizeof EVENT - 1);
        }
        sources_free(&s);
    }
    atomic_fetch_sub(&waiting, 1);
}
