// Las páginas: la portada, la de cada programa y la de cada app, y sus archivos.
#define _GNU_SOURCE
#include "host.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <signal.h>
#include <unistd.h>

static const char STYLE[] =
    "html,body{margin:0;height:100%;background:#15191f;color:#e6e6e6;font:16px system-ui}main{max-width:40em;margin:0 auto;padding:3em 1em}\n"
    "a{color:#e2b23a}h2{font-size:1em;color:#98a2b3;margin:2em 0 .8em}\n"
    ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(11em,1fr));gap:.7em}\n"
    ".card{display:flex;align-items:center;gap:.7em;padding:.8em;border:1px solid #2b323d;border-radius:12px;background:#1c222b;color:inherit;font:inherit;text-align:left;text-decoration:none;cursor:pointer;min-width:0}\n"
    ".card:hover,.card:focus-visible{border-color:#e2b23a;outline:0}.card img,.card i{width:2em;height:2em;flex:none;border-radius:8px}\n"
    ".card i{display:grid;place-items:center;background:#2b323d;color:#e2b23a;font-style:normal}.card span{min-width:0;overflow-wrap:anywhere}.card small{display:block;color:#98a2b3}\n"
    "pre{white-space:pre-wrap;color:#ff8a80}";

void page_html(Buf* b, const Look* look, const char* body) {
    buf_printf(b, "<!doctype html>\n<html lang=\"%s\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>", look->lang ? look->lang : "en");
    buf_html(b, look->title);
    buf_text(b, "</title>\n<style>");
    buf_text(b, STYLE);
    buf_text(b, "</style>\n");
    if (look->description && *look->description) {
        buf_text(b, "<meta name=\"description\" content=\"");
        buf_html(b, look->description);
        buf_text(b, "\">\n");
    }
    if (look->icon) buf_text(b, "<link rel=\"icon\" href=\"/favicon.ico\">\n");
    if (look->head) buf_text(b, look->head);
    buf_text(b, body);
    buf_text(b, "\n");
}

void page_with(int fd, const Request* r, const Look* look, const char* body) {
    Buf b = { 0 };
    page_html(&b, look, body);
    respond(fd, r, look->status, TYPE_HTML, NULL, look->headers ? look->headers : "", b.data, b.len);
    buf_free(&b);
}

static void page(int fd, const Request* r, int status, const char* title, const char* body) {
    page_with(fd, r, &(Look){ .status = status, .title = title }, body);
}

static void missing(int fd, const Request* r) {
    page(fd, r, 404, "Not found", "<main><h1>Not found</h1><p><a href=\"/\">All the programs</a></main>");
}

bool file_from(int fd, const Request* r, const char* dir, const char* path, const char* csp, const char* headers) {
    char *joined = NULL, real_dir[PATH_MAX], real[PATH_MAX];
    if (asprintf(&joined, "%s/%s", dir, path) < 0) must(NULL);
    bool ok = realpath(dir, real_dir) && realpath(joined, real);
    free(joined);
    size_t n = ok ? strlen(real_dir) : 0;
    if (n == 1) n = 0;   // la raíz
    ok = ok && strncmp(real, real_dir, n) == 0 && real[n] == '/' && !strstr(real + n, "/.");
    return ok && respond_file(fd, r, real, csp, headers);
}

static void file_in(int fd, const Request* r, const char* dir, const char* path, const char* csp) {
    if (!file_from(fd, r, dir, path, csp, "")) missing(fd, r);
}

// La versión de una app instalada: cuándo se creó su carpeta, que kintsugictl install hace
// siempre de nuevo. Mientras sea la misma, sus imágenes también. "" en un programa
// abierto desde su archivo, que se puede estar cambiando.
static void version_of(const Program* p, char* out, size_t size) {
    struct stat s;
    *out = '\0';
    if (strncmp(p->url, "/_app/", 6) == 0 && stat(p->dir, &s) == 0)
        snprintf(out, size, "%llx-%lx", (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec);
}

void program_with(int fd, const Request* r, const Look* look, Program* p, const char* args, const char* themes, const char* more, const Session* s) {
    Buf b = { 0 }, modules = { 0 };
    programs_modules(p, &modules);
    modules_missing(&modules, s->apps, &b);
    Look as = *look;
    if (b.len) {
        as.status = 403;   // antes hay que permitirlos
    } else {
        buf_printf(&b, "<body><script type=\"module\">import { start } from \"/_web/trama/src/page.js\"; start({\"kbc\":\"%s/_app.kbc\",\"modules\":", p->url);
        modules_json(p, &modules, &b);
        char version[48];
        version_of(p, version, sizeof version);
        if (*version) buf_printf(&b, ",\"version\":\"%s\"", version);
        if (args) buf_printf(&b, ",\"args\":%s", args);
        if (themes) { buf_text(&b, ",\"themes\":"); buf_text(&b, themes); }
        buf_text(&b, "});</script>");
    }
    if (more) buf_text(&b, more);
    page_with(fd, r, &as, b.data);
    buf_free(&modules);
    buf_free(&b);
}

// Una app instalada: entera en el navegador si su código compila para él; si no
// (usa ffi, fs...), se dice por qué.
static void app_page(int fd, const Request* r, const Installed* app, const Session* s) {
    Program* p = installed_program(app->name);
    Buf error = { 0 };
    if (p && programs_compile(p, &error)) {
        char head[128];
        snprintf(head, sizeof head, "<link rel=\"icon\" href=\"/_icon/%s\">", app->name);
        program_with(fd, r, &(Look){ .status = 200, .title = app->title, .head = app->icon ? head : NULL }, p, NULL, NULL, NULL, s);
    } else {
        Buf b = { 0 };
        buf_text(&b, "<main><h1>");
        buf_html(&b, app->title);
        buf_text(&b, p ? "</h1><p>This app cannot run in the browser. What it uses of the computer has to be in a module (<code>!# connect</code>):</p><pre>"
                       : "</h1><p>Its code is not in the computer. Install it again: <code>kintsugictl install</code></p><pre>");
        if (error.len) buf_html(&b, error.data);
        buf_text(&b, "</pre></main>");
        page(fd, r, 500, app->title, b.data);
        buf_free(&b);
    }
    buf_free(&error);
}

// Lo que piden una página de programa o de app por debajo de su dirección.
static void program_part(int fd, const Request* r, Program* p, const char* rest) {
    if (strcmp(rest, "/_app.kbc") == 0 || strcmp(rest, "/_app.kbc.map") == 0) {
        Buf code = { 0 };
        if (programs_code(p, ends_with(rest, ".map"), &code)) respond(fd, r, 200, "application/octet-stream", NULL, "", code.data, code.len);
        else missing(fd, r);
        buf_free(&code);
    }
    else if (strcmp(rest, "/_reload") == 0 && strncmp(p->url, "/_app/", 6) != 0) reload_answer(fd, r, p->file, NULL, NULL, NULL);
    else if (strcmp(rest, "/_icon") == 0) {
        char* icon = programs_icon(p);
        if (!icon || !respond_file(fd, r, icon, BOXED, "")) missing(fd, r);
        free(icon);
    }
    else {
        // Con la versión de ahora en su dirección (page.js), el navegador no vuelve a preguntar.
        char version[48];
        version_of(p, version, sizeof version);
        bool same = *version && strncmp(r->query, "v=", 2) == 0 && strcmp(r->query + 2, version) == 0;
        if (!file_from(fd, r, p->dir, rest + 1, BOXED, same ? "Cache-Control: private, max-age=31536000, immutable\r\n" : "")) missing(fd, r);
    }
}

static void program_page(int fd, const Request* r, Program* p, const Session* s) {
    Buf b = { 0 }, error = { 0 }, again = { 0 }, address = { 0 };
    buf_printf(&address, "%s/_reload", p->url);
    reload_script(&again, address.data, reload_clock());
    buf_free(&address);
    if (programs_compile(p, &error)) {
        char* icon = programs_icon(p);
        if (icon) buf_printf(&b, "<link rel=\"icon\" href=\"%s/_icon\">", p->url);
        program_with(fd, r, &(Look){ .status = 200, .title = p->name, .head = b.data }, p, NULL, NULL, again.data, s);
        free(icon);
    } else {
        buf_text(&b, "<main><h1>");
        buf_html(&b, p->name);
        buf_text(&b, "</h1><pre>");
        buf_html(&b, error.data);
        buf_text(&b, "</pre></main>");
        if (again.len) buf_text(&b, again.data);
        page(fd, r, 500, p->name, b.data);
    }
    buf_free(&again);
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
        if (!any) buf_text(&b, "<h2>Programs</h2><div class=\"grid\">");
        any = true;
        buf_text(&b, "<a class=\"card\" href=\"/");
        buf_uri(&b, p->name);
        buf_text(&b, "\">");
        letter(&b, p->name);
        buf_text(&b, "<span>");
        buf_html(&b, p->name);
        buf_text(&b, "</span></a>");
    }
    if (any) buf_text(&b, "</div>");
    if (host.apps && s->apps) {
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
    buf_text(&b, "<h2>Session</h2><p><a href=\"/_account\">Account</a></main>");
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
        // La primera vez que lo abre una persona (no un programa), que elija con qué entrar.
        const char* accept = request_header(r, "Accept");
        if (accept && strstr(accept, "text/html") && strcmp(r->method, "GET") == 0 && !account_exists()) {
            Buf first = { 0 };
            buf_text(&first, "/_account?to=");
            buf_uri(&first, to.data);
            buf_free(&to);
            to = first;
        }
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

static bool installed_is(const char* name) {
    size_t count = 0;
    Installed* list = installed_list(&count);
    bool found = false;
    for (size_t i = 0; i < count && !found; i++) found = strcmp(list[i].name, name) == 0;
    installed_free(list, count);
    return found;
}

// /_web/PARTE/src/...: solo el código que carga la página.
static const char* web_code(const char* path, char* dir, size_t size) {
    static const char* const PARTS[] = { "vm", "trama", "terminal", "site", "karakuri" };
    for (size_t i = 0; i < sizeof PARTS / sizeof *PARTS; i++) {
        char start[32];
        int n = snprintf(start, sizeof start, "/_web/%s/src/", PARTS[i]);
        if (strncmp(path, start, (size_t)n) != 0 || !path[n]) continue;
        if (!parts_need(PARTS[i])) return NULL;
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
            if (strcmp(list[i].name, path + 7) == 0 && list[i].icon && respond_file(fd, r, list[i].icon, BOXED, "")) return;
        missing(fd, r);
        return;
    }
    bool forced = strncmp(path, "/_app/", 6) == 0;
    char* name = must(strndup(path + (forced ? 6 : 1), strcspn(path + (forced ? 6 : 1), "/")));
    const char* rest = strchr(path + (forced ? 6 : 1), '/');
    Program* p = forced ? NULL : programs_find(name);
    const Installed* app = NULL;
    for (size_t i = 0; i < count && !p; i++) if (strcmp(list[i].name, name) == 0) app = &list[i];
    Program* of_app = app && rest ? installed_program(name) : NULL;
    if (of_app) program_part(fd, r, of_app, rest);
    else if (app && !rest) app_page(fd, r, app, s);
    else if (!p) missing(fd, r);
    else if (!rest) program_page(fd, r, p, s);
    else program_part(fd, r, p, rest);
    free(name);
}

void pages_answer(int fd, Request* r) {
    bool open = host.site && site_public();   // sin clave ni sesiones
    if (!open && strncmp(r->path, "/_control", 9) == 0 && (!r->path[9] || r->path[9] == '/')) {
        Buf b = { 0 };
        int status = sessions_control(r->method, r->path, r->authorization, r->origin != NULL, &b);
        respond(fd, r, status ? status : 200, "application/json", NULL, "", b.data, b.len);
        buf_free(&b);
        if (!status) kill(getpid(), SIGTERM);   // /stop: main lo recoge todo
        return;
    }
    if (!open && enter(fd, r)) return;
    Session s = { 0 };
    if (!open && !sessions_find(r->cookie, &s)) {
        if (!account_answer(fd, r, NULL)) account_closed(fd, r);
        return;
    }
    if (!open && account_answer(fd, r, &s)) return;
    char dir[PATH_MAX];
    const char* code = web_code(r->path, dir, sizeof dir);
    if (code) { file_in(fd, r, dir, code, NULL); return; }
    bool of_apps = s.apps && (strncmp(r->path, "/_app/", 6) == 0 || strncmp(r->path, "/_icon/", 7) == 0);
    if (host.site && !of_apps) { site_answer(fd, r, &s); return; }
    // /PROGRAMA/_module/NOMBRE
    const char* called = strcmp(r->method, "POST") == 0 ? strstr(r->path, "/_module/") : NULL;
    if (called && called > r->path) {
        char* name = must(strndup(r->path + 1, (size_t)(called - r->path) - 1));
        // Solo una app de las que se ven en la portada: tiene su entrada en el menú.
        bool of_app = strncmp(name, "_app/", 5) == 0 && host.apps && s.apps && installed_is(name + 5);
        Program* p = of_app ? installed_program(name + 5) : programs_find(name);
        free(name);
        if (p) modules_answer(fd, r, p, called + 9, &s, p->dir, p->url);
        else missing(fd, r);
        return;
    }
    if (strcmp(r->method, "GET") != 0 && strcmp(r->method, "HEAD") != 0) {
        respond(fd, r, 405, TYPE_TEXT, NULL, "", "method not allowed\n", 19);
        return;
    }
    size_t count = 0;
    Installed* list = host.apps && s.apps ? installed_list(&count) : NULL;
    session_page(fd, r, &s, list, count);
    installed_free(list, count);
}
