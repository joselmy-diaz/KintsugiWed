#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <fcntl.h>
#include <openssl/evp.h>
#include <openssl/rand.h>
#include <signal.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

extern char** environ;

void fail(const char* format, ...) {
    va_list args;
    va_start(args, format);
    fputs("kintsugi-web: ", stderr);
    vfprintf(stderr, format, args);
    fputc('\n', stderr);
    va_end(args);
    exit(1);
}

void* must(void* p) {
    if (!p) { fputs("kintsugi-web: out of memory\n", stderr); abort(); }
    return p;
}

void buf_add(Buf* b, const void* data, size_t len) {
    if (b->off > 0 && b->off >= b->len / 2) {   // el hueco del principio, si ya compensa
        memmove(b->data, b->data + b->off, b->len - b->off);
        b->len -= b->off;
        b->off = 0;
    }
    if (b->len + len + 1 > b->cap) {
        size_t cap = b->cap ? b->cap * 2 : 256;
        while (cap < b->len + len + 1) cap *= 2;
        b->data = must(realloc(b->data, cap));
        b->cap = cap;
    }
    if (len) memcpy(b->data + b->len, data, len);
    b->len += len;
    b->data[b->len] = '\0';
}

void buf_text(Buf* b, const char* text) { buf_add(b, text, strlen(text)); }

void buf_printf(Buf* b, const char* format, ...) {
    va_list args;
    va_start(args, format);
    char* text = NULL;
    int n = vasprintf(&text, format, args);
    va_end(args);
    if (n < 0) must(NULL);
    buf_add(b, text, (size_t)n);
    free(text);
}

void buf_html(Buf* b, const char* text) {
    for (; *text; text++) {
        if (strchr("&<>\"", *text)) buf_printf(b, "&#%d;", *text);
        else buf_add(b, text, 1);
    }
}

void buf_json(Buf* b, const char* text) {
    buf_add(b, "\"", 1);
    for (; *text; text++) {
        unsigned char c = (unsigned char)*text;
        if (c < 0x20 || c == '"' || c == '\\' || c == '<') buf_printf(b, "\\u%04x", c);
        else buf_add(b, text, 1);
    }
    buf_add(b, "\"", 1);
}

void buf_uri(Buf* b, const char* text) {
    for (; *text; text++) {
        unsigned char c = (unsigned char)*text;
        bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || strchr("-_.!~*'()", c);
        if (plain) buf_add(b, text, 1);
        else buf_printf(b, "%%%02X", c);
    }
}

void buf_drop(Buf* b, size_t len) {
    b->off += len;
    if (b->off >= b->len) b->off = b->len = 0;
}

void buf_free(Buf* b) {
    free(b->data);
    *b = (Buf){ 0 };
}

static int64_t clock_of(clockid_t id) {
    struct timespec t;
    clock_gettime(id, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
int64_t now_ms(void) { return clock_of(CLOCK_REALTIME); }
int64_t clock_ms(void) { return clock_of(CLOCK_MONOTONIC); }

static void random_bytes(unsigned char* out, size_t bytes) {
    if (RAND_bytes(out, (int)bytes) != 1) fail("no random numbers");
}

void random_url(char* out, size_t bytes) {
    unsigned char raw[48];
    if (bytes > sizeof raw) abort();
    random_bytes(raw, bytes);
    EVP_EncodeBlock((unsigned char*)out, raw, (int)bytes);
    for (char* c = out; *c; c++) {
        if (*c == '+') *c = '-';
        else if (*c == '/') *c = '_';
        else if (*c == '=') { *c = '\0'; break; }
    }
}

void random_hex(char* out, size_t bytes) {
    unsigned char raw[32];
    if (bytes > sizeof raw) abort();
    random_bytes(raw, bytes);
    for (size_t i = 0; i < bytes; i++) snprintf(out + i * 2, 3, "%02x", raw[i]);
}

bool read_file(const char* path, Buf* out) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return false;
    char part[16384];
    ssize_t n;
    while ((n = read(fd, part, sizeof part)) > 0 || (n < 0 && errno == EINTR))
        if (n > 0) buf_add(out, part, (size_t)n);
    close(fd);
    buf_add(out, "", 0);
    return n == 0;
}

bool ends_with(const char* text, const char* end) {
    size_t n = strlen(text), m = strlen(end);
    return n >= m && strcmp(text + n - m, end) == 0;
}

static bool same_name(const char* var, const char* name) {
    size_t n = strcspn(name, "=");
    return strncmp(var, name, n) == 0 && var[n] == '=';
}

char** environment(const char* const* set, const char* const* drop) {
    size_t count = 0, extra = 0, n = 0;
    while (environ[count]) count++;
    while (set && set[extra]) extra++;
    char** env = must(calloc(count + extra + 1, sizeof *env));
    for (size_t i = 0; i < count; i++) {
        bool skip = false;
        for (size_t k = 0; set && set[k]; k++) skip = skip || same_name(environ[i], set[k]);
        for (size_t k = 0; drop && drop[k]; k++) skip = skip || same_name(environ[i], drop[k]);
        if (!skip) env[n++] = must(strdup(environ[i]));
    }
    for (size_t k = 0; k < extra; k++) env[n++] = must(strdup(set[k]));
    return env;
}

void environment_free(char** env) {
    for (size_t i = 0; env && env[i]; i++) free(env[i]);
    free(env);
}

int launch(pid_t* pid, const char* program, char* const* argv, char** env, const char* cwd, const int* fds, int count) {
    // Los que se pasan, por encima de los de destino: dup2 en orden no pisa ninguno.
    int high[8];
    if (count > 8) return EINVAL;
    int error = 0;
    for (int i = 0; i < count; i++) {
        high[i] = -1;
        if (fds[i] >= 0 && !error && (high[i] = fcntl(fds[i], F_DUPFD_CLOEXEC, 16)) < 0) error = errno;
    }
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attr;
    posix_spawn_file_actions_init(&actions);
    posix_spawnattr_init(&attr);
    if (cwd) posix_spawn_file_actions_addchdir_np(&actions, cwd);
    for (int i = 0; i < count; i++) {
        if (fds[i] < 0) posix_spawn_file_actions_addopen(&actions, i, "/dev/null", O_RDWR, 0);
        else posix_spawn_file_actions_adddup2(&actions, high[i], i);
    }
    // Aquí las señales están bloqueadas (las espera main) y SIGPIPE, ignorada.
    sigset_t none, normal;
    sigemptyset(&none);
    sigemptyset(&normal);
    sigaddset(&normal, SIGPIPE);
    posix_spawnattr_setsigmask(&attr, &none);
    posix_spawnattr_setsigdefault(&attr, &normal);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
    if (!error) error = posix_spawnp(pid, program, &actions, &attr, argv, env ? env : environ);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attr);
    for (int i = 0; i < count; i++) if (high[i] >= 0) close(high[i]);
    return error;
}
