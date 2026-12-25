// Las sesiones (una por navegador, en su cookie), el enlace con la clave y el control
// que usan Kintsugi Settings y `kintsugictl web link`. Igual que bin/sessions.js.
#define _GNU_SOURCE
#include "host.h"
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <openssl/crypto.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_SESSIONS 32   // al llegar, se cierra la que lleva más sin usarse
#define FOREVER INT64_MAX

typedef struct { char id[16], token[48], agent[301]; int64_t created, seen, expires; bool allow[ALLOW_COUNT]; } Entry;
typedef struct Open { char id[16]; int fd, kind; char* what; struct Open* next; } Open;

static const char* const KINDS[ALLOW_COUNT] = { "terminal", "apps", "daemon" };

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;   // todo lo de abajo
static Entry entries[MAX_SESSIONS];                        // por orden de llegada
static size_t entry_count;
static Open* opened;
static bool gives[ALLOW_COUNT], fresh[ALLOW_COUNT];        // lo del servidor y lo de las nuevas
static int64_t lasts, key_expires;
static char key[32], control_token[48], cookie_name[32], link_base[PATH_MAX], record[PATH_MAX];

static bool same(const char* a, const char* b) {
    size_t n = strlen(a);
    return n == strlen(b) && CRYPTO_memcmp(a, b, n) == 0;
}

static int64_t from_now(void) { return lasts == FOREVER ? FOREVER : now_ms() + lasts; }
static void new_key(void) { random_url(key, 16); key_expires = from_now(); }

// Corta las conexiones de una sesión (kind < 0: todas). Su hilo lo ve y las cierra.
static void cut(const char* id, int kind) {
    for (Open* o = opened; o; o = o->next)
        if (strcmp(o->id, id) == 0 && (kind < 0 || o->kind == kind)) shutdown(o->fd, SHUT_RDWR);
}

static Entry* by_id(const char* id) {
    for (size_t i = 0; i < entry_count; i++) if (strcmp(entries[i].id, id) == 0) return &entries[i];
    return NULL;
}

static bool close_entry(const char* id) {
    Entry* e = by_id(id);
    if (!e) return false;
    cut(e->id, -1);
    size_t at = (size_t)(e - entries);
    memmove(e, e + 1, (entry_count - at - 1) * sizeof *e);
    entry_count--;
    return true;
}

static void prune(void) {
    int64_t now = now_ms();
    for (size_t i = entry_count; i-- > 0;) if (now >= entries[i].expires) close_entry(entries[i].id);
}

void sessions_start(const bool g[ALLOW_COUNT], int64_t lasts_ms, int port, const char* link_path) {
    pthread_mutex_lock(&lock);
    memcpy(gives, g, sizeof gives);
    memcpy(fresh, g, sizeof fresh);
    lasts = lasts_ms > 0 ? lasts_ms : FOREVER;
    new_key();
    random_url(control_token, 32);
    snprintf(cookie_name, sizeof cookie_name, "kintsugi-%d=", port);   // las cookies no distinguen puertos
    snprintf(link_base, sizeof link_base, "http://127.0.0.1:%d%s?key=", port, link_path);
    pthread_mutex_unlock(&lock);
}

char* sessions_link(void) {
    char* link = NULL;
    pthread_mutex_lock(&lock);
    if (asprintf(&link, "%s%s", link_base, key) < 0) must(NULL);
    pthread_mutex_unlock(&lock);
    return link;
}

bool sessions_key_opens(const char* given) {
    pthread_mutex_lock(&lock);
    bool ok = same(given, key) && now_ms() < key_expires;
    pthread_mutex_unlock(&lock);
    return ok;
}

bool sessions_find(const char* cookies, Session* out) {
    bool found = false;
    size_t n = strlen(cookie_name);
    for (const char* c = cookies; c && *c;) {
        while (*c == ' ') c++;
        size_t len = strcspn(c, ";");
        if (len > n && strncmp(c, cookie_name, n) == 0) {
            char token[64];
            if (len - n >= sizeof token) return false;
            memcpy(token, c + n, len - n);
            token[len - n] = '\0';
            pthread_mutex_lock(&lock);
            prune();
            for (size_t i = 0; i < entry_count && !found; i++) {
                Entry* e = &entries[i];
                if (!same(token, e->token)) continue;
                found = true;
                e->seen = now_ms();
                memcpy(out->id, e->id, sizeof out->id);
                memcpy(out->allow, e->allow, sizeof out->allow);
                out->expires = e->expires;
                snprintf(out->cookie, sizeof out->cookie, "%s%s", cookie_name, e->token);
            }
            pthread_mutex_unlock(&lock);
            return found;
        }
        c += len + (c[len] == ';');
    }
    return false;
}

void sessions_create(const char* agent, char* cookie, size_t size) {
    pthread_mutex_lock(&lock);
    prune();
    if (entry_count >= MAX_SESSIONS) {
        Entry* oldest = &entries[0];
        for (size_t i = 1; i < entry_count; i++) if (entries[i].seen < oldest->seen) oldest = &entries[i];
        char id[16];
        memcpy(id, oldest->id, sizeof id);
        close_entry(id);
    }
    Entry* e = &entries[entry_count++];
    *e = (Entry){ .created = now_ms(), .seen = now_ms(), .expires = from_now() };
    random_hex(e->id, 6);
    random_url(e->token, 32);
    snprintf(e->agent, sizeof e->agent, "%s", agent ? agent : "");
    memcpy(e->allow, fresh, sizeof fresh);
    snprintf(cookie, size, "%s%s", cookie_name, e->token);
    pthread_mutex_unlock(&lock);
}

bool sessions_track(const char* id, int fd, int kind, const char* what) {
    pthread_mutex_lock(&lock);
    prune();
    Entry* e = by_id(id);
    bool ok = e && e->allow[kind];
    if (ok) {
        Open* o = must(calloc(1, sizeof *o));
        memcpy(o->id, e->id, sizeof o->id);
        o->fd = fd;
        o->kind = kind;
        o->what = must(strdup(what));
        o->next = opened;
        opened = o;
    }
    pthread_mutex_unlock(&lock);
    return ok;
}

void sessions_untrack(int fd) {
    pthread_mutex_lock(&lock);
    for (Open** at = &opened; *at; at = &(*at)->next) {
        Open* o = *at;
        if (o->fd != fd) continue;
        Entry* e = by_id(o->id);
        if (e) e->seen = now_ms();
        *at = o->next;
        free(o->what);
        free(o);
        break;
    }
    pthread_mutex_unlock(&lock);
}

// ---------------------------------------------------------------- el control

// "Firefox on Linux": para reconocerla; lo dice el propio navegador.
static void browser_name(const char* agent, char* out, size_t size) {
    static const char* const BROWSERS[][2] = { { "Edg", "Edge" }, { "OPR/", "Opera" }, { "Firefox/", "Firefox" }, { "Chrome/", "Chrome" }, { "Chromium/", "Chrome" }, { "Safari/", "Safari" } };
    static const char* const SYSTEMS[][2] = { { "Android", "Android" }, { "iPhone", "iPhone" }, { "iPad", "iPhone" }, { "Windows", "Windows" }, { "Mac OS", "Mac" }, { "Linux", "Linux" } };
    const char *browser = "Browser", *system = NULL;
    for (size_t i = 0; i < sizeof BROWSERS / sizeof *BROWSERS; i++) if (strstr(agent, BROWSERS[i][0])) { browser = BROWSERS[i][1]; break; }
    for (size_t i = 0; i < sizeof SYSTEMS / sizeof *SYSTEMS; i++) if (strstr(agent, SYSTEMS[i][0])) { system = SYSTEMS[i][1]; break; }
    snprintf(out, size, "%s%s%s", browser, system ? " on " : "", system ? system : "");
}

static void add_seconds(Buf* b, const char* name, int64_t ms) {
    if (ms == FOREVER) buf_printf(b, "\"%s\":null", name);
    else buf_printf(b, "\"%s\":%lld", name, (long long)(ms / 1000));
}

static void add_allow(Buf* b, const bool allow[ALLOW_COUNT]) {
    for (int k = 0; k < ALLOW_COUNT; k++) buf_printf(b, "%s\"%s\":%s", k ? "," : "", KINDS[k], allow[k] ? "true" : "false");
}

static void add_state(Buf* b) {
    prune();
    buf_text(b, "{");
    add_allow(b, gives);
    buf_printf(b, ",\"link\":\"%s%s\",", link_base, key);
    add_seconds(b, "link_expires", key_expires);
    buf_text(b, ",\"new_sessions\":{");
    add_allow(b, fresh);
    buf_text(b, "},\"sessions\":[");
    for (size_t i = 0; i < entry_count; i++) {
        const Entry* e = &entries[i];
        char browser[64];
        browser_name(e->agent, browser, sizeof browser);
        Buf using = { 0 };
        for (Open* o = opened; o; o = o->next) {
            if (strcmp(o->id, e->id) != 0) continue;
            if (using.len) buf_text(&using, ",");
            buf_json(&using, o->what);
        }
        buf_printf(b, "%s{\"id\":\"%s\",\"browser\":\"%s\",", i ? "," : "", e->id, browser);
        add_seconds(b, "created", e->created);
        buf_text(b, ",");
        add_seconds(b, "seen", using.len ? now_ms() : e->seen);
        buf_text(b, ",");
        add_seconds(b, "expires", e->expires);
        buf_text(b, ",\"allow\":{");
        add_allow(b, e->allow);
        buf_printf(b, "},\"using\":[%s]}", using.len ? using.data : "");
        buf_free(&using);
    }
    buf_text(b, "]}");
}

// /allow/ID/QUÉ/on|off. Da NULL si se pudo, o por qué no.
static const char* change_allow(char* rest, char* problem, size_t size) {
    char *save = NULL, *id = strtok_r(rest, "/", &save), *what = strtok_r(NULL, "/", &save), *value = strtok_r(NULL, "/", &save);
    if (!value || strtok_r(NULL, "/", &save) || (strcmp(value, "on") != 0 && strcmp(value, "off") != 0)) return "unknown order";
    bool on = strcmp(value, "on") == 0, new = strcmp(id, "new") == 0;
    Entry* e = new ? NULL : by_id(id);
    if (!new && !e) return "that session is already closed";
    int kind = 0;
    while (kind < ALLOW_COUNT && strcmp(KINDS[kind], what) != 0) kind++;
    if (kind == ALLOW_COUNT) return "unknown permission";
    if (on && !gives[kind]) {
        snprintf(problem, size, "this web server does not give %s: start it with that option", KINDS[kind]);
        return problem;
    }
    (new ? fresh : e->allow)[kind] = on;
    if (!on && e) cut(e->id, kind);
    return NULL;
}

int sessions_control(const char* method, const char* path, const char* authorization, bool from_page, Buf* out) {
    // Un navegador manda Origin en un POST: de una página, nunca.
    if (!authorization || from_page || strncmp(authorization, "Bearer ", 7) != 0 || !same(authorization + 7, control_token)) {
        buf_text(out, "{\"error\":\"forbidden\"}");
        return 403;
    }
    const char* order = path + strlen("/_control");
    bool get = strcmp(method, "GET") == 0;
    if (strcmp(method, "POST") != 0 && !(get && !*order)) {
        buf_text(out, "{\"error\":\"method not allowed\"}");
        return 405;
    }
    int status = 200;
    const char* error = NULL;
    char problem[128];
    pthread_mutex_lock(&lock);
    if (get) { /* solo el estado */ }
    else if (strncmp(order, "/close/", 7) == 0) { if (!close_entry(order + 7)) status = 404, error = "that session is already closed"; }
    else if (strcmp(order, "/close-all") == 0) { new_key(); while (entry_count) close_entry(entries[entry_count - 1].id); }
    else if (strcmp(order, "/link") == 0) new_key();
    else if (strcmp(order, "/stop") == 0) status = 0;
    else if (strncmp(order, "/allow/", 7) == 0) {
        char* rest = must(strdup(order + 7));
        prune();
        error = change_allow(rest, problem, sizeof problem);
        if (error) status = 409;
        free(rest);
    }
    else status = 404, error = "unknown order";
    if (status == 0) buf_text(out, "{\"stopping\":true}");
    else if (error) { buf_text(out, "{\"error\":"); buf_json(out, error); buf_text(out, "}"); }
    else add_state(out);
    pthread_mutex_unlock(&lock);
    return status;   // 0: 200 y a parar
}

bool sessions_publish(void) {
    const char* base = getenv("XDG_RUNTIME_DIR");
    if (!base || base[0] != '/') return false;
    char dir[PATH_MAX - 16];
    if (snprintf(dir, sizeof dir, "%s/kintsugi-web", base) >= (int)sizeof dir) return false;
    char path[PATH_MAX];
    snprintf(path, sizeof path, "%s/%d.json", dir, host.port);
    struct stat s;
    int fd = -1;
    if ((mkdir(dir, 0700) == 0 || errno == EEXIST) && lstat(dir, &s) == 0 && S_ISDIR(s.st_mode) && s.st_uid == getuid() && chmod(dir, 0700) == 0) {
        unlink(path);   // el de uno que no terminó bien
        fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    }
    if (fd < 0) {
        fprintf(stderr, "kintsugi-web: Kintsugi Settings will not see the sessions: %s: %s\n", path, strerror(errno));
        return false;
    }
    snprintf(record, sizeof record, "%s", path);
    dprintf(fd, "{\"pid\":%d,\"port\":%d,\"url\":\"http://127.0.0.1:%d/_control\",\"token\":\"%s\"}", (int)getpid(), host.port, host.port, control_token);
    close(fd);
    return true;
}

void sessions_unpublish(void) { if (record[0]) unlink(record); }
