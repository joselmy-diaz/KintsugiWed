// Los módulos de los programas (!# connect "./photos.pz"): corren en este equipo,
// con tu usuario, en un proceso que solo ve las carpetas que aceptaste
// (kintsugictl module). Uno por módulo, que comparten todas las páginas; se arranca
// con la primera llamada y otra vez si cambia uno de sus archivos.
#define _GNU_SOURCE
#include "host.h"
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#define NOT_ALLOWED 3   // con el que sale kintsugictl module serve
#define SESSION_DAYS 7   // como DAYS en lib/accounts/store.pz, de Kintsugi
#define START_MS 15000
#define CALL_MS 30000
#define MAX_QUEUE 100   // llamadas esperando a un módulo
#define MAX_CALL (32 * 1024 * 1024)   // un archivo entero, o lo que quedó sin guardar en un editor

typedef struct Module {
    struct Module* next;
    char* path;
    atomic_int waiting;
    pthread_mutex_t turn;   // una llamada detrás de otra; lo de abajo es de quien la tiene
    Buf version;            // cuándo cambió cada uno de sus archivos
    Worker worker;
} Module;

static Module* modules;   // no se quitan
static pthread_mutex_t modules_lock = PTHREAD_MUTEX_INITIALIZER;

// ---------------------------------------------------------------- lo que dice kintsugictl

// `found` son líneas "CLAVE VALOR"; cada módulo empieza en su "module NOMBRE".
typedef struct { const char *key, *value; size_t key_len, len; } Line;

static bool next_line(const char** at, Line* line) {
    while (*at && **at) {
        size_t n = strcspn(*at, "\n"), key = strcspn(*at, " \n");
        *line = (Line){ *at, *at + key + 1, key, key < n ? n - key - 1 : 0 };
        *at += n + ((*at)[n] == '\n');
        if (key < n) return true;
    }
    return false;
}
static bool is(const Line* line, const char* key) { return line->key_len == strlen(key) && strncmp(line->key, key, line->key_len) == 0; }

bool modules_find(const Program* p, Buf* out) {
    return programs_tool((char*[]){ (char*)host.kintsugictl, "module", "of", p->file, NULL }, out);
}

static void text_of(const Line* line, Buf* out, void (*add)(Buf*, const char*)) {
    char* text = must(strndup(line->value, line->len));
    add(out, text);
    free(text);
}

void modules_json(const Program* p, const Buf* found, Buf* out) {
    Line line;
    const char* at = found->data;
    bool any = false;
    buf_text(out, "{");
    while (next_line(&at, &line)) {
        if (!is(&line, "module")) continue;
        if (any) buf_text(out, ",");
        any = true;
        text_of(&line, out, buf_json);
        buf_printf(out, ":\"%s/_module/", p->url);
        text_of(&line, out, buf_uri);
        buf_text(out, "\"");
    }
    buf_text(out, "}");
}

void modules_names(const Buf* found, Buf* out) {
    Line line;
    const char* at = found->data;
    while (next_line(&at, &line)) {
        if (!is(&line, "module")) continue;
        if (out->len) buf_text(out, ", ");
        buf_add(out, line.value, line.len);
    }
}

// 'ruta' para la shell.
static void shell_quoted(Buf* html, const Line* path) {
    Buf quoted = { 0 };
    buf_text(&quoted, "'");
    for (size_t i = 0; i < path->len; i++) {
        if (path->value[i] == '\'') buf_text(&quoted, "'\\''");
        else buf_add(&quoted, path->value + i, 1);
    }
    buf_text(&quoted, "'");
    buf_html(html, quoted.data);
    buf_free(&quoted);
}

void modules_missing(const Buf* found, bool computer, Buf* html) {
    Line line, name = { 0 }, path = { 0 };
    const char* at = found->data;
    Buf wants = { 0 };
    while (next_line(&at, &line)) {
        if (is(&line, "module")) { name = line; wants.len = 0; }
        else if (is(&line, "path")) path = line;
        else if (is(&line, "read") || is(&line, "write")) {
            buf_text(&wants, is(&line, "read") ? "  read             " : "  read and change  ");
            text_of(&line, &wants, buf_html);
            buf_text(&wants, "\n");
        }
        if (is(&line, "computer")) {
            buf_text(&wants, "  everything       files, programs and settings: whatever you can do\n");
            if (!computer) {
                buf_text(html, html->len ? "" : "<main>");
                buf_text(html, "<h1>It uses this computer</h1><pre>The module ");
                text_of(&name, html, buf_html);
                buf_text(html, " can do whatever you can on this computer. This session cannot use it: start kintsugi-web with --computer, or allow it in Kintsugi Settings, Web sessions.</pre>");
            }
        }
        bool wrong = is(&line, "error");
        if (!wrong && !(is(&line, "accepted") && line.len == 2)) continue;   // "no"
        buf_text(html, html->len ? "" : "<main>");
        buf_text(html, wrong ? "<h1>A module cannot run</h1><pre>" : "<h1>It needs your permission</h1><pre>");
        if (wrong) {
            text_of(&line, html, buf_html);
        } else {
            buf_text(html, "The module ");
            text_of(&name, html, buf_html);
            buf_text(html, " wants to use, on this computer and as you:\n");
            buf_text(html, wants.data);
            buf_text(html, "\nIf you agree, run this in a terminal and reload the page:\n  kintsugictl module allow ");
            shell_quoted(html, &path);
        }
        buf_text(html, "</pre>");
    }
    if (html->len) buf_text(html, "</main>");
    buf_free(&wants);
}

char* modules_unsafe(const Buf* found) {
    Line line, name = { 0 };
    const char* at = found->data;
    char* why = NULL;
    while (!why && next_line(&at, &line)) {
        int n = 0;
        if (is(&line, "module")) name = line;
        else if (is(&line, "error")) n = asprintf(&why, "%.*s", (int)line.len, line.value);
        else if (is(&line, "computer")) n = asprintf(&why, "the module %.*s can do whatever you can (!# permission computer): a public site cannot use it", (int)name.len, name.value);
        else if (is(&line, "open")) n = asprintf(&why, "the module %.*s does not say who can call %.*s: write  !# export %.*s for everyone  or  for users",
                                                 (int)name.len, name.value, (int)line.len, line.value, (int)line.len, line.value);
        else if (is(&line, "accepted") && line.len == 2) n = asprintf(&why, "the module %.*s is not allowed yet: kintsugictl module allow", (int)name.len, name.value);
        if (n < 0) must(NULL);
    }
    return why;
}

// La ruta de ese módulo y cuándo cambió cada archivo suyo. false si no lo conecta.
static bool look_up(const Buf* found, const char* name, char** path, Buf* version, bool* computer) {
    Line line;
    const char* at = found->data;
    bool here = false;
    *path = NULL;
    while (next_line(&at, &line)) {
        if (is(&line, "module")) here = strlen(name) == line.len && strncmp(name, line.value, line.len) == 0;
        else if (here && is(&line, "path") && !*path) *path = must(strndup(line.value, line.len));
        else if (here && is(&line, "computer")) *computer = true;
        else if (here && is(&line, "source")) {
            char* file = must(strndup(line.value, line.len));
            struct stat s = { 0 };
            if (stat(file, &s) != 0) s = (struct stat){ 0 };
            buf_printf(version, "%lld.%ld,", (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec);
            free(file);
        }
    }
    return *path != NULL;
}

// ---------------------------------------------------------------- el proceso

// Da NULL, o por qué no arrancó.
static const char* start(Module* m) {
    worker_mark(&m->worker);
    char* argv[] = { (char*)host.kintsugictl, "module", "serve", m->path, "--mark", m->worker.mark, site_public() ? "--public" : NULL, NULL };
    char** env = environment((const char*[]){ "NO_COLOR=1", NULL }, NULL);
    Buf ready = { 0 };
    bool ok = worker_start(&m->worker, argv, env, NULL, false) && worker_talk(&m->worker, NULL, 0, clock_ms() + START_MS, &ready, NULL);
    environment_free(env);
    buf_free(&ready);
    if (ok) return NULL;
    return worker_stop(&m->worker) == NOT_ALLOWED ? "the module is not allowed yet: reload the page to see how"
                                                  : "the module did not start: see the terminal of kintsugi-web";
}

static Module* module_at(const char* path) {
    pthread_mutex_lock(&modules_lock);
    Module* m = modules;
    while (m && strcmp(m->path, path) != 0) m = m->next;
    if (!m) {
        m = must(calloc(1, sizeof *m));
        m->path = must(strdup(path));
        pthread_mutex_init(&m->turn, NULL);
        m->next = modules;
        modules = m;
    }
    pthread_mutex_unlock(&modules_lock);
    return m;
}

// ---------------------------------------------------------------- la llamada

static void reply(int fd, const Request* r, int status, const char* error) {
    Buf b = { 0 };
    buf_text(&b, "{\"error\":");
    buf_json(&b, error);
    buf_text(&b, "}");
    respond(fd, r, status, "application/json", NULL, "", b.data, b.len);
    buf_free(&b);
}

// La sesión de quien entró en la app (accounts), en su cookie. La abre y la mira kintsugictl module.
static void cookie_name(char* out, size_t size) { snprintf(out, size, "kintsugi-user-%d", host.port); }

static void session_of(const Request* r, char* out, size_t size) {
    char name[32];
    cookie_name(name, sizeof name);
    size_t n = strlen(name);
    *out = '\0';
    for (const char* c = r->cookie; c && *c;) {
        c += strspn(c, " ;");
        size_t len = strcspn(c, ";");
        if (len > n && strncmp(c, name, n) == 0 && c[n] == '=') {
            size_t value = len - n - 1;
            if (value < size && strspn(c + n + 1, "0123456789abcdef") == value) snprintf(out, size, "%.*s", (int)value, c + n + 1);
            return;
        }
        c += len;
    }
}

// La cabecera que la pone, o la quita ("").
static void set_session(const Request* r, const char* session, const char* at, Buf* headers) {
    char name[32];
    cookie_name(name, sizeof name);
    buf_printf(headers, "Set-Cookie: %s=%s; Path=%s; HttpOnly; SameSite=Strict; Max-Age=%d%s\r\n", name, session, at,
               *session ? SESSION_DAYS * 86400 : 0, strncmp(r->origin, "https:", 6) == 0 ? "; Secure" : "");
}

// Manda la llamada y espera su respuesta. En `headers`, la sesión si cambió.
static bool talk(Module* m, const Request* r, const Buf* send, const char* at, Buf* answer, Buf* headers) {
    static const char SESSION[] = "session ";
    if (!worker_talk(&m->worker, send->data, send->len, clock_ms() + CALL_MS, answer, NULL)) return false;
    char *start = answer->data, *json = strchr(start, '{');
    if (strncmp(start, SESSION, sizeof SESSION - 1) != 0 || !json) return true;
    json[-1] = '\0';
    set_session(r, start + sizeof SESSION - 1, at, headers);
    buf_drop(answer, (size_t)(json - start));
    return true;
}

void modules_answer(int fd, Request* r, Program* p, const char* name, const Session* s, const char* folder, const char* at) {
    // Origin: que otra página no use la cookie. application/json: que un formulario tampoco.
    // from_http: un programa solo llama a los suyos, con !# connect; con http.post podría a los de otro.
    const char* rest;
    bool ours = r->origin && same_site(r->origin, r->host, &rest) && !*rest && (site_public() || strncmp(r->origin, "http:", 5) == 0);
    if (r->from_http || !ours || !r->type || strcmp(r->type, "application/json") != 0) { reply(fd, r, 403, "forbidden"); return; }
    Buf found = { 0 }, version = { 0 }, answer = { 0 }, headers = { 0 }, send = { 0 };
    char* path = NULL;
    programs_modules(p, &found);
    bool computer = false, known = look_up(&found, name, &path, &version, &computer);
    buf_free(&found);
    if (known && computer && !s->apps) {
        reply(fd, r, 403, "this session cannot use this computer");
        free(path);
        buf_free(&version);
        return;
    }
    int status = known ? request_body(fd, r, MAX_CALL) : 404;
    // El módulo recibe una línea por llamada: un salto dentro serían dos.
    const char* body = r->rest.len ? r->rest.data : "";
    for (size_t i = 0; !status && i < r->rest.len; i++) if ((unsigned char)body[i] < ' ') status = 400;
    // Como la escribe la página (vm/src/plugins/daemon.js); lo de dentro lo mira el módulo.
    static const char BEGIN[] = "{\"name\":\"";
    if (!status && (strncmp(body, BEGIN, sizeof BEGIN - 1) != 0 || body[r->rest.len - 1] != '}')) status = 400;
    if (status) {
        reply(fd, r, status, status == 404 ? "the program does not connect that module" :
              status == 413 ? "the call is too long (at most 32 MB): send it in parts" : "bad call");
    } else {
        char session[80];
        session_of(r, session, sizeof session);
        buf_text(&send, "{\"app\":");
        buf_json(&send, folder);
        buf_printf(&send, ",\"session\":\"%s\"}\t", session);
        buf_add(&send, body, r->rest.len);
        buf_text(&send, "\n");
        Module* m = module_at(path);
        bool full = atomic_fetch_add(&m->waiting, 1) >= MAX_QUEUE;
        if (full) reply(fd, r, 503, "too many requests");
        else pthread_mutex_lock(&m->turn);
        const char* problem = NULL;
        if (!full && (!m->version.len || strcmp(m->version.data, version.data) != 0)) worker_stop(&m->worker);
        if (!full && !worker_alive(&m->worker)) {
            buf_free(&m->version);
            buf_text(&m->version, version.len ? version.data : "-");
            problem = start(m);
        }
        if (!full && !problem && !talk(m, r, &send, at, &answer, &headers)) {
            worker_kill(&m->worker);
            problem = "the module stopped or took too long";
        }
        if (!full) pthread_mutex_unlock(&m->turn);
        atomic_fetch_sub(&m->waiting, 1);
        if (problem) {
            if (site_public()) fprintf(stderr, "%s: %s\n", path, problem);
            reply(fd, r, 200, site_public() ? "The server failed" : problem);
        } else if (!full) {
            respond(fd, r, 200, "application/json", NULL, headers.len ? headers.data : "", buf_at(&answer), buf_size(&answer));
        }
    }
    free(path);
    buf_free(&version);
    buf_free(&answer);
    buf_free(&headers);
    buf_free(&send);
}
