// Las páginas: la portada, la de cada programa y la de cada app, y sus archivos.
#define _GNU_SOURCE
#include "host.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <signal.h>
#include <unistd.h>

// Un archivo abierto como página podría llevar código, y con la dirección de este
// servidor usaría la sesión: en una caja, sin permisos.
#define BOXED "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"

static const char STYLE[] =
    "html,body{margin:0;height:100%;background:#15191f;color:#e6e6e6;font:16px system-ui}main{max-width:40em;margin:0 auto;padding:3em 1em}\n"
    "a{color:#e2b23a}h2{font-size:1em;color:#98a2b3;margin:2em 0 .8em}\n"
    ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(11em,1fr));gap:.7em}\n"
    ".card{display:flex;align-items:center;gap:.7em;padding:.8em;border:1px solid #2b323d;border-radius:12px;background:#1c222b;color:inherit;font:inherit;text-align:left;text-decoration:none;cursor:pointer;min-width:0}\n"
    ".card:hover,.card:focus-visible{border-color:#e2b23a;outline:0}.card img,.card i{width:2em;height:2em;flex:none;border-radius:8px}\n"
    ".card i{display:grid;place-items:center;background:#2b323d;color:#e2b23a;font-style:normal}.card span{min-width:0;overflow-wrap:anywhere}.card small{display:block;color:#98a2b3}\n"
    "pre{white-space:pre-wrap;color:#ff8a80}";

static void page(int fd, const Request* r, int status, const char* title, const char* body) {
    Buf b = { 0 };
    buf_text(&b, "<!doctype html>\n<html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>");
    buf_html(&b, title);
    buf_text(&b, "</title>\n<style>");
    buf_text(&b, STYLE);
    buf_text(&b, "</style>\n");
    buf_text(&b, body);
    buf_text(&b, "\n");
    respond(fd, r, status, TYPE_HTML, NULL, "", b.data, b.len);
    buf_free(&b);
}

static void missing(int fd, const Request* r) {
    page(fd, r, 404, "Not found", "<main><h1>Not found</h1><p><a href=\"/\">All the programs</a></main>");
}

/** El archivo de `dir` que se puede dar (sin salir de ella ni los ocultos). */
static void file_in(int fd, const Request* r, const char* dir, const char* path, const char* csp) {
    char *joined = NULL, real_dir[PATH_MAX], real[PATH_MAX];
    if (asprintf(&joined, "%s/%s", dir, path) < 0) must(NULL);
    bool ok = realpath(dir, real_dir) && realpath(joined, real);
    free(joined);
    size_t n = ok ? strlen(real_dir) : 0;
    if (n == 1) n = 0;   // la raíz
    ok = ok && strncmp(real, real_dir, n) == 0 && real[n] == '/' && !strstr(real + n, "/.");
    if (!ok || !respond_file(fd, r, real, csp)) missing(fd, r);
}

static void screen_page(int fd, const Request* r, const char* name, const char* title, bool icon, bool run) {
    Buf b = { 0 };
    buf_text(&b, "<body><script type=\"module\">import { show } from \"/_web/screen/src/page.js\"; show({\"name\":");
    buf_json(&b, name);
    buf_text(&b, ",\"title\":");
    buf_json(&b, title);
    buf_text(&b, ",\"icon\":");
    if (icon) buf_printf(&b, "\"/_icon/%s\"", name);
    else buf_text(&b, "null");
    buf_printf(&b, ",\"url\":\"ws://%s/_screen/%s", r->host, run ? "_run/" : "");
    buf_uri(&b, name);
    buf_text(&b, "\"});</script>");
    page(fd, r, 200, title, b.data);
    buf_free(&b);
}

static void program_page(int fd, const Request* r, Program* p, const Session* s) {
    Buf b = { 0 }, error = { 0 };
    if (!programs_compile(p, &error)) {
        buf_text(&b, "<main><h1>");
        buf_html(&b, p->name);
        buf_text(&b, "</h1><pre>");
        buf_html(&b, error.data);
        buf_text(&b, "</pre></main>");
        page(fd, r, 500, p->name, b.data);
    } else {
        buf_text(&b, "<body><script type=\"module\">import { start } from \"/_web/trama/src/page.js\"; start({\"kbc\":\"/");
        buf_uri(&b, p->name);
        buf_text(&b, "/_app.kbc\"");
        if (s->allow[ALLOW_DAEMON]) {
            buf_text(&b, ",\"daemon\":{\"url\":");
            buf_json(&b, host.remote);
            buf_text(&b, ",\"token\":");
            buf_json(&b, host.remote_token);
            buf_text(&b, "}");
        }
        if (s->allow[ALLOW_TERMINAL]) buf_printf(&b, ",\"terminal\":{\"url\":\"ws://%s/_terminal\"}", r->host);
        buf_text(&b, "});</script>");
        page(fd, r, 200, p->name, b.data);
    }
    buf_free(&b);
    buf_free(&error);
}

// La primera letra, entera aunque ocupe varios bytes.
static void letter(Buf* b, const char* text) {
    char first[8] = "";
    size_t n = 0;
    do { first[n] = text[n]; n++; } while (n < 4 && ((unsigned char)text[n] & 0xC0) == 0x80);
    if (first[0] >= 'a' && first[0] <= 'z') first[0] = (char)(first[0] - 32);
    buf_text(b, "<i>");
    buf_html(b, first);
    buf_text(b, "</i>");
}

static void home(int fd, const Request* r, const Session* s, const Installed* list, size_t count) {
    Buf b = { 0 };
    bool any = false;
    buf_text(&b, "<main><h1>Kintsugi</h1>");
    for (size_t i = 0; i < programs_count(); i++) {
        const Program* p = programs_at(i);
        if (p->here && !s->allow[ALLOW_APPS]) continue;
        if (!any) buf_text(&b, "<h2>Programs</h2><div class=\"grid\">");
        any = true;
        buf_text(&b, "<a class=\"card\" href=\"/");
        buf_uri(&b, p->name);
        buf_text(&b, "\">");
        letter(&b, p->name);
        buf_text(&b, "<span>");
        buf_html(&b, p->name);
        buf_printf(&b, "%s</span></a>", p->here ? "<small>runs on this computer</small>" : "");
    }
    if (any) buf_text(&b, "</div>");
    if (host.apps && s->allow[ALLOW_APPS]) {
        buf_text(&b, count ? "<h2>Installed apps</h2><div class=\"grid\">" : "<h2>Installed apps</h2><p>No apps are installed (kintsugictl install)");
        for (size_t i = 0; i < count; i++) {
            const Installed* a = &list[i];
            buf_printf(&b, "<a class=\"card\" href=\"%s/%s\">", programs_find(a->name) ? "/_app" : "", a->name);   // un programa con su nombre va antes
            if (a->icon) buf_printf(&b, "<img src=\"/_icon/%s\" alt=\"\">", a->name);
            else letter(&b, a->title);
            buf_text(&b, "<span>");
            buf_html(&b, a->title);
            buf_printf(&b, "<small>%s</small></span></a>", a->name);
        }
        if (count) buf_text(&b, "</div>");
    }
    buf_text(&b, "</main>");
    page(fd, r, 200, "Kintsugi", b.data);
    buf_free(&b);
}

// ?key=...: la sesión y la dirección limpia. false si no lleva la clave buena.
static bool enter(int fd, const Request* r) {
    Buf rest = { 0 };
    char* key = NULL;
    for (const char* q = r->query; *q;) {
        size_t len = strcspn(q, "&");
        if (len >= 4 && strncmp(q, "key=", 4) == 0) { if (!key) key = must(strndup(q + 4, len - 4)); }
        else if (len) { buf_text(&rest, rest.len ? "&" : "?"); buf_add(&rest, q, len); }
        q += len + (q[len] == '&');
    }
    bool ok = key && sessions_key_opens(key);
    free(key);
    if (ok) {
        // El camino, sin barras de más: //otro.sitio llevaría fuera.
        size_t skip = strspn(r->target, "/\\");
        Buf to = { 0 }, headers = { 0 };
        buf_text(&to, "/");
        buf_add(&to, r->target + skip, strcspn(r->target + skip, "?"));
        if (rest.len) buf_text(&to, rest.data);
        Session s;   // el mismo navegador, la misma
        if (!sessions_find(r->cookie, &s)) sessions_create(r->agent, s.cookie, sizeof s.cookie);
        buf_printf(&headers, "Set-Cookie: %s; Path=/; HttpOnly; SameSite=Strict\r\n", s.cookie);
        // Desde otra página (el archivo de --open), tras una redirección el navegador
        // no mandaría la cookie: sigue desde una de aquí.
        if (r->fetch_site && strcmp(r->fetch_site, "cross-site") == 0) {
            Buf b = { 0 };
            buf_text(&b, "<!doctype html><meta http-equiv=\"refresh\" content=\"0;url=");
            buf_html(&b, to.data);
            buf_text(&b, "\">");
            respond(fd, r, 200, TYPE_HTML, NULL, headers.data, b.data, b.len);
            buf_free(&b);
        } else {
            buf_printf(&headers, "Location: %s\r\n", to.data);
            respond(fd, r, 303, TYPE_TEXT, NULL, headers.data, "", 0);
        }
        buf_free(&to);
        buf_free(&headers);
    }
    buf_free(&rest);
    return ok;
}

// /_web/PARTE/src/...: solo el código que carga la página.
static const char* web_code(const char* path, char* dir, size_t size) {
    static const char* const PARTS[] = { "vm", "trama", "terminal", "screen", "site", "karakuri" };
    for (size_t i = 0; i < sizeof PARTS / sizeof *PARTS; i++) {
        char start[32];
        int n = snprintf(start, sizeof start, "/_web/%s/src/", PARTS[i]);
        if (strncmp(path, start, (size_t)n) != 0 || !path[n]) continue;
        return snprintf(dir, size, "%s/%s/src", host.web, PARTS[i]) < (int)size ? path + n : NULL;
    }
    return NULL;
}

static void session_page(int fd, const Request* r, const Session* s, const Installed* list, size_t count) {
    const char* path = r->path;
    if (strcmp(path, "/") == 0) { home(fd, r, s, list, count); return; }
    if (strcmp(path, "/favicon.ico") == 0) { respond(fd, r, 204, TYPE_TEXT, NULL, "", "", 0); return; }
    if (strncmp(path, "/_icon/", 7) == 0) {
        for (size_t i = 0; i < count; i++)
            if (strcmp(list[i].name, path + 7) == 0 && list[i].icon && respond_file(fd, r, list[i].icon, BOXED)) return;
        missing(fd, r);
        return;
    }
    bool forced = strncmp(path, "/_app/", 6) == 0;
    char* name = must(strndup(path + (forced ? 6 : 1), strcspn(path + (forced ? 6 : 1), "/")));
    const char* rest = strchr(path + (forced ? 6 : 1), '/');
    Program* p = forced ? NULL : programs_find(name);
    const Installed* app = NULL;
    for (size_t i = 0; i < count && !rest && !p; i++) if (strcmp(list[i].name, name) == 0) app = &list[i];
    if (app) screen_page(fd, r, app->name, app->title, app->icon != NULL, false);
    else if (!p || (p->here && (rest || !s->allow[ALLOW_APPS]))) missing(fd, r);   // de su carpeta no se da nada: lo que enseña lo manda él
    else if (p->here) screen_page(fd, r, p->name, p->name, false, true);
    else if (!rest) program_page(fd, r, p, s);
    else if (strcmp(rest, "/_app.kbc") == 0 || strcmp(rest, "/_app.kbc.map") == 0) {
        Buf code = { 0 };
        if (programs_code(p, ends_with(rest, ".map"), &code)) respond(fd, r, 200, "application/octet-stream", NULL, "", code.data, code.len);
        else missing(fd, r);
        buf_free(&code);
    }
    else file_in(fd, r, p->dir, rest + 1, BOXED);
    free(name);
}

void pages_answer(int fd, Request* r) {
    if (strncmp(r->path, "/_control", 9) == 0 && (!r->path[9] || r->path[9] == '/')) {
        Buf b = { 0 };
        int status = sessions_control(r->method, r->path, r->authorization, r->origin != NULL, &b);
        respond(fd, r, status ? status : 200, "application/json", NULL, "", b.data, b.len);
        buf_free(&b);
        if (!status) kill(getpid(), SIGTERM);   // /stop: main lo recoge todo
        return;
    }
    if (enter(fd, r)) return;
    Session s;
    if (!sessions_find(r->cookie, &s)) {
        page(fd, r, 403, "Kintsugi", "<main><h1>Kintsugi</h1><p>This browser has no session, or it was closed. Open the link with <code>?key=</code> that kintsugi-web printed when it started, or the one that <code>kintsugictl web link</code> shows.</main>");
        return;
    }
    if (strcmp(r->method, "GET") != 0 && strcmp(r->method, "HEAD") != 0) {
        respond(fd, r, 405, TYPE_TEXT, NULL, "", "method not allowed\n", 19);
        return;
    }
    char dir[PATH_MAX];
    const char* code = web_code(r->path, dir, sizeof dir);
    if (code) { file_in(fd, r, dir, code, NULL); return; }
    size_t count = 0;
    Installed* list = host.apps && s.allow[ALLOW_APPS] ? installed_list(&count) : NULL;
    session_page(fd, r, &s, list, count);
    installed_free(list, count);
}
