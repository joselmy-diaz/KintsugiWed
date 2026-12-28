// Las páginas: la portada, la de cada programa y sus archivos.
#define _GNU_SOURCE
#include "host.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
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

static bool file_from(int fd, const Request* r, const char* dir, const char* path, const char* csp, const char* headers) {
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

// Un programa con módulos (!# connect) necesita quien los ejecute.
static void needs_server(int fd, const Request* r, const Program* p, const char* names, const char* more) {
    Buf b = { 0 };
    buf_text(&b, "<main><h1>It needs the server</h1><p>This program uses modules (");
    buf_html(&b, names);
    buf_text(&b, "), which run in a computer and not in the page. This is only for trying programs. Open it with:</p><pre>kintsugictl server ");
    buf_html(&b, p->file);
    buf_text(&b, "</pre></main>");
    buf_text(&b, more);
    page(fd, r, 500, p->name, b.data);
    buf_free(&b);
}

static void program_page(int fd, const Request* r, Program* p) {
    Buf b = { 0 }, error = { 0 }, again = { 0 }, address = { 0 }, modules = { 0 };
    buf_printf(&address, "%s/_reload", p->url);
    reload_script(&again, address.data, reload_clock());
    buf_free(&address);
    if (!programs_compile(p, &error)) {
        buf_text(&b, "<main><h1>");
        buf_html(&b, p->name);
        buf_text(&b, "</h1><pre>");
        buf_html(&b, error.data);
        buf_text(&b, "</pre></main>");
        buf_text(&b, again.data);
        page(fd, r, 500, p->name, b.data);
    } else if (programs_modules(p, &modules)) {
        needs_server(fd, r, p, modules.data, again.data);
    } else {
        char* icon = programs_icon(p);
        Buf head = { 0 };
        if (icon) buf_printf(&head, "<link rel=\"icon\" href=\"%s/_icon\">", p->url);
        buf_printf(&b, "<body><script type=\"module\">import { start } from \"/_web/trama/src/page.js\"; start({\"kbc\":\"%s/_app.kbc\",\"modules\":{}});</script>", p->url);
        buf_text(&b, again.data);
        page_with(fd, r, &(Look){ .status = 200, .title = p->name, .head = head.data }, b.data);
        buf_free(&head);
        free(icon);
    }
    buf_free(&modules);
    buf_free(&again);
    buf_free(&b);
    buf_free(&error);
}

// Lo que pide la página de un programa por debajo de su dirección.
static void program_part(int fd, const Request* r, Program* p, const char* rest) {
    if (strcmp(rest, "/_app.kbc") == 0 || strcmp(rest, "/_app.kbc.map") == 0) {
        Buf code = { 0 };
        if (programs_code(p, ends_with(rest, ".map"), &code)) respond(fd, r, 200, "application/octet-stream", NULL, "", code.data, code.len);
        else missing(fd, r);
        buf_free(&code);
    } else if (strcmp(rest, "/_reload") == 0) {
        reload_answer(fd, r, p->file);
    } else if (strcmp(rest, "/_icon") == 0) {
        char* icon = programs_icon(p);
        if (!icon || !respond_file(fd, r, icon, BOXED, "")) missing(fd, r);
        free(icon);
    } else {
        file_in(fd, r, p->dir, rest + 1, BOXED);
    }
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

static void home(int fd, const Request* r) {
    Buf b = { 0 };
    buf_text(&b, "<main><h1>Kintsugi</h1><h2>Programs</h2><div class=\"grid\">");
    for (size_t i = 0; i < programs_count(); i++) {
        const Program* p = programs_at(i);
        buf_text(&b, "<a class=\"card\" href=\"/");
        buf_uri(&b, p->name);
        buf_text(&b, "\">");
        letter(&b, p->name);
        buf_text(&b, "<span>");
        buf_html(&b, p->name);
        buf_text(&b, "</span></a>");
    }
    buf_text(&b, "</div></main>");
    page(fd, r, 200, "Kintsugi", b.data);
    buf_free(&b);
}

// /_web/PARTE/src/...: solo el código que carga la página.
static const char* web_code(const char* path, char* dir, size_t size) {
    static const char* const PARTS[] = { "vm", "trama", "terminal", "site", "karakuri" };
    for (size_t i = 0; i < sizeof PARTS / sizeof *PARTS; i++) {
        char start[32];
        int n = snprintf(start, sizeof start, "/_web/%s/src/", PARTS[i]);
        if (strncmp(path, start, (size_t)n) != 0 || !path[n]) continue;
        return snprintf(dir, size, "%s/%s/src", host.web, PARTS[i]) < (int)size ? path + n : NULL;
    }
    return NULL;
}

void pages_answer(int fd, Request* r) {
    // Otro sitio puede enlazar aquí, pero no cargar en sus páginas lo de estos programas.
    const char* mode = request_header(r, "sec-fetch-mode");
    if (r->fetch_site && strcmp(r->fetch_site, "cross-site") == 0 && !(mode && strcmp(mode, "navigate") == 0)) {
        respond(fd, r, 403, TYPE_TEXT, NULL, "", "forbidden\n", 10);
        return;
    }
    if (strcmp(r->method, "GET") != 0 && strcmp(r->method, "HEAD") != 0) {
        respond(fd, r, 405, TYPE_TEXT, NULL, "", "method not allowed\n", 19);
        return;
    }
    char dir[PATH_MAX];
    const char* code = web_code(r->path, dir, sizeof dir);
    if (code) { file_in(fd, r, dir, code, NULL); return; }
    if (strcmp(r->path, "/") == 0) { home(fd, r); return; }
    if (strcmp(r->path, "/favicon.ico") == 0) { respond(fd, r, 204, TYPE_TEXT, NULL, "", "", 0); return; }
    const char* rest = strchr(r->path + 1, '/');
    char* name = must(strndup(r->path + 1, strcspn(r->path + 1, "/")));
    Program* p = programs_find(name);
    free(name);
    if (!p) missing(fd, r);
    else if (rest) program_part(fd, r, p, rest);
    else program_page(fd, r, p);
}
