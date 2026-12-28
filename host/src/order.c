// Lo que hace `kintsugictl web` sin ser el servidor:
//   link [PORT] [--new]   el enlace con la clave de los kintsugi-web en marcha. Cada uno deja
//                         en $XDG_RUNTIME_DIR/kintsugi-web/PUERTO.json (solo lo lee tu usuario)
//                         su puerto y el secreto de su control; lo demás se le pregunta a él
//                         (sessions.c), con HTTP/1.0 a 127.0.0.1
//   user ...              quién entra con nombre y contraseña: serve/user.pz
#define _GNU_SOURCE
#include "host.h"
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_ANSWER (1024 * 1024)
#define WAIT_SECONDS 3

// Van dentro de la petición: ni espacios ni saltos de línea.
static bool simple(const char* s) {
    return s[strspn(s, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")] == '\0';
}

static int connect_local(int port) {
    int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct timeval wait = { .tv_sec = WAIT_SECONDS };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof wait);
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, sizeof wait);
    struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons((uint16_t)port) };
    to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(fd, (struct sockaddr*)&to, sizeof to) == 0) return fd;
    close(fd);
    return -1;
}

// Hasta que el servidor cierra (HTTP/1.0); NULL si falla o es demasiado.
static char* read_all(int fd) {
    size_t used = 0, size = 4096;
    char* data = malloc(size);
    while (data) {
        ssize_t n = recv(fd, data + used, size - used - 1, 0);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) break;
        if (n == 0) {
            data[used] = '\0';
            return data;
        }
        used += (size_t)n;
        if (used + 1 < size) continue;
        if (size >= MAX_ANSWER) break;
        char* bigger = realloc(data, size * 2);
        if (!bigger) break;
        data = bigger;
        size *= 2;
    }
    free(data);
    return NULL;
}

static char* control(int port, const char* token, const char* order) {
    if (port < 1 || port > 65535 || !*token || !simple(token) || !simple(order)) return NULL;
    char request[1024];
    int length = snprintf(request, sizeof request,
        "%s /_control%s%s HTTP/1.0\r\nHost: 127.0.0.1:%d\r\nAuthorization: Bearer %s\r\nContent-Length: 0\r\n\r\n",
        *order ? "POST" : "GET", *order ? "/" : "", order, port, token);
    if (length < 0 || (size_t)length >= sizeof request) return NULL;
    int fd = connect_local(port);
    if (fd < 0) return NULL;
    char* answer = send_all(fd, request, (size_t)length) ? read_all(fd) : NULL;
    close(fd);
    if (!answer) return NULL;
    int status = 0;
    char* body = strstr(answer, "\r\n\r\n");
    char* json = NULL;
    if (body && sscanf(answer, "HTTP/1.%*1d %d", &status) == 1 && status == 200) json = strdup(body + 4);
    free(answer);
    return json;
}

// Lo de detrás de "key": en el JSON del control, que es plano y sin escapes en lo que se
// mira; NULL si no está.
static const char* value_of(const char* json, const char* key) {
    char name[32];
    int n = snprintf(name, sizeof name, "\"%s\"", key);
    const char* at = strstr(json, name);
    if (!at) return NULL;
    at += n;
    at += strspn(at, " ");
    return *at == ':' ? at + 1 + strspn(at + 1, " ") : NULL;
}

static bool text_of(const char* json, const char* key, char* out, size_t size) {
    const char* v = value_of(json, key);
    size_t n = v && *v == '"' ? strcspn(v + 1, "\"\\") : 0;
    if (!n || v[1 + n] != '"' || n >= size) return false;
    memcpy(out, v + 1, n);
    out[n] = '\0';
    return true;
}

static void problem(const char* format, ...) __attribute__((format(printf, 1, 2)));
static void problem(const char* format, ...) {
    va_list args;
    va_start(args, format);
    fputs("✖ ", stderr);
    vfprintf(stderr, format, args);
    fputc('\n', stderr);
    va_end(args);
}

// El enlace de uno; false si no lo da, y ya se dijo por qué.
static bool show_link(int port, const char* token, bool fresh) {
    char* state = control(port, token, fresh ? "link" : "");
    char link[PATH_MAX + 128];
    bool ok = state && text_of(state, "link", link, sizeof link);
    const char* expires = ok ? value_of(state, "link_expires") : NULL;
    if (!ok) problem("port %d: kintsugi-web does not answer", port);
    else if (expires && strncmp(expires, "null", 4) != 0 && atoll(expires) <= now_ms() / 1000) {
        problem("port %d: the link expired. Make a new one with: kintsugictl web link %d --new", port, port);
        ok = false;
    } else puts(link);
    free(state);
    return ok;
}

static int is_record(const struct dirent* e) { return e->d_name[0] != '.' && ends_with(e->d_name, ".json"); }

int order_link(int argc, char** argv) {
    int only = 0;
    bool fresh = false;
    for (int i = 0; i < argc; i++) {
        char* end;
        long n = strtol(argv[i], &end, 10);
        if (strcmp(argv[i], "--new") == 0) fresh = true;
        else if (!only && *argv[i] && !*end && n > 0 && n <= 65535) only = (int)n;
        else { problem("web link: unexpected argument \"%s\"", argv[i]); return 1; }
    }
    const char* base = getenv("XDG_RUNTIME_DIR");
    char dir[PATH_MAX], path[PATH_MAX + NAME_MAX + 2];
    snprintf(dir, sizeof dir, "%s/kintsugi-web", base ? base : "");
    struct dirent** files = NULL;
    int count = base && *base ? scandir(dir, &files, is_record, alphasort) : 0, found = 0, shown = 0;
    for (int i = 0; i < count; i++) {
        Buf record = { 0 };
        char token[128];
        snprintf(path, sizeof path, "%s/%s", dir, files[i]->d_name);
        const char* at = read_file(path, &record) && record.data ? value_of(record.data, "port") : NULL;
        int port = at ? atoi(at) : 0;
        if (port > 0 && (!only || port == only)) {
            found++;
            if (!text_of(record.data, "token", token, sizeof token)) token[0] = '\0';
            shown += show_link(port, token, fresh);
        }
        buf_free(&record);
        free(files[i]);
    }
    free(files);
    if (!found && only) problem("kintsugi-web is not running on port %d", only);
    else if (!found) problem("kintsugi-web is not running");
    return found && shown == found ? 0 : 1;
}

int order_user(int argc, char** argv) {
    // Con Ctrl+C termina el que pregunta la contraseña, y aquí se borra lo temporal.
    sigset_t stop;
    sigemptyset(&stop);
    sigaddset(&stop, SIGINT);
    sigaddset(&stop, SIGTERM);
    sigaddset(&stop, SIGHUP);
    pthread_sigmask(SIG_BLOCK, &stop, NULL);
    host_work();
    char program[PATH_MAX + 32];
    char** args = must(calloc((size_t)argc + 4, sizeof *args));
    int n = 0, status = -1;
    args[n++] = (char*)host.kintsugictl;
    args[n++] = program;
    args[n++] = "--";
    for (int i = 0; i < argc; i++) args[n++] = argv[i];
    pid_t pid;
    int error = parts_program("user.pz", program, sizeof program) ? launch(&pid, host.kintsugictl, args, NULL, NULL, (int[]){ 0, 1, 2 }, 3) : errno;
    if (error) problem("%s: %s", host.kintsugictl, strerror(error));
    else while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    free(args);
    host_clean();
    return !error && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
