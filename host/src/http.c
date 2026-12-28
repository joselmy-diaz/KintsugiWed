// Lo justo de HTTP/1.1: una petición por conexión y se cierra.
#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#define MAX_HEAD (16 * 1024)
#define BODY_MS 30000
#define HEAD_MS 10000   // para mandar la petición entera

const char* type_of(const char* path) {
    static const char* const TYPES[][2] = {
        { ".html", TYPE_HTML }, { ".js", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
        { ".json", "application/json" }, { ".pz", TYPE_TEXT }, { ".trama", TYPE_TEXT }, { ".txt", TYPE_TEXT }, { ".conf", TYPE_TEXT },
        { ".png", "image/png" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" }, { ".gif", "image/gif" },
        { ".svg", "image/svg+xml" }, { ".webp", "image/webp" }, { ".mp4", "video/mp4" }, { ".webm", "video/webm" },
    };
    for (size_t i = 0; i < sizeof TYPES / sizeof *TYPES; i++) if (ends_with(path, TYPES[i][0])) return TYPES[i][1];
    return "application/octet-stream";
}

bool send_all(int fd, const void* data, size_t len) {
    const char* p = data;
    while (len > 0) {
        ssize_t n = send(fd, p, len, MSG_NOSIGNAL);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        p += n;
        len -= (size_t)n;
    }
    return true;
}

static const char* status_text(int status) {
    switch (status) {
        case 200: return "OK";
        case 201: return "Created";
        case 204: return "No Content";
        case 302: return "Found";
        case 303: return "See Other";
        case 304: return "Not Modified";
        case 400: return "Bad Request";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 411: return "Length Required";
        case 413: return "Content Too Large";
        case 409: return "Conflict";
        case 503: return "Service Unavailable";
        case 500: return "Internal Server Error";
        default: return status < 300 ? "OK" : status < 400 ? "Redirect" : "Error";
    }
}

bool headers_have(const char* headers, const char* name) {
    size_t n = strlen(name);
    for (; *headers; headers += strcspn(headers, "\n") + 1) if (strncasecmp(headers, name, n) == 0 && headers[n] == ':') return true;
    return false;
}

#define OPEN SIZE_MAX   // sin tamaño: acaba al cerrar

static bool send_head(int fd, int status, const char* type, const char* csp, const char* headers, size_t len) {
    Buf head = { 0 };
    buf_printf(&head, "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nConnection: close\r\n%s", status, status_text(status), type, headers);
    if (len != OPEN) buf_printf(&head, "Content-Length: %zu\r\n", len);
    const char* usual[][2] = { { "Cache-Control", "no-store" }, { "X-Content-Type-Options", "nosniff" }, { "Referrer-Policy", "no-referrer" },
        { "Content-Security-Policy", csp ? csp : "frame-ancestors 'none'; connect-src http: https: data: blob:" } };
    for (size_t i = 0; i < 4; i++) if (!headers_have(headers, usual[i][0])) buf_printf(&head, "%s: %s\r\n", usual[i][0], usual[i][1]);
    buf_text(&head, "\r\n");
    bool ok = send_all(fd, head.data, head.len);
    buf_free(&head);
    return ok;
}

void respond(int fd, const Request* r, int status, const char* type, const char* csp, const char* headers, const void* body, size_t len) {
    if (send_head(fd, status, type, csp, headers, len) && !(r && strcmp(r->method, "HEAD") == 0)) send_all(fd, body, len);
}

// X-Accel-Buffering: que nginx, si está delante, no se guarde lo que llega.
bool respond_open(int fd, const char* type) { return send_head(fd, 200, type, NULL, "X-Accel-Buffering: no\r\n", OPEN); }

// Un archivo se puede guardar, al revés que las páginas y lo que contestan los módulos.
// Con su ETag, volver a pedirlo es un 304 sin cuerpo. Una imagen se enseña además
// sin esperar esa respuesta: un icono que se vuelve a crear no parpadea (tras
// cambiar el archivo, la de antes puede verse una vez más).
static void cache_headers(Buf* out, const char* type, const char* etag, const char* headers) {
    buf_text(out, headers);
    if (headers_have(headers, "Cache-Control")) return;   // lo decide el sitio
    bool image = strncmp(type, "image/", 6) == 0;
    buf_printf(out, "Cache-Control: %s\r\nETag: %s\r\n", image ? "private, max-age=60, stale-while-revalidate=86400" : "private, no-cache", etag);
}

bool respond_file(int fd, const Request* r, const char* path, const char* csp, const char* headers) {
    int file = open(path, O_RDONLY | O_CLOEXEC);
    struct stat s;
    if (file < 0 || fstat(file, &s) != 0 || !S_ISREG(s.st_mode)) {
        if (file >= 0) close(file);
        return false;
    }
    size_t left = (size_t)s.st_size;
    char etag[80];
    snprintf(etag, sizeof etag, "\"%llx-%lx-%llx\"", (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec, (long long)s.st_size);
    Buf cached = { 0 };
    cache_headers(&cached, type_of(path), etag, headers);
    const char* known = request_header(r, "If-None-Match");
    bool same = known && strstr(known, etag) && !headers_have(headers, "Cache-Control");
    bool sent = send_head(fd, same ? 304 : 200, type_of(path), csp, cached.data, left);
    buf_free(&cached);
    if (sent && !same && strcmp(r->method, "HEAD") != 0) {
        char part[65536];
        while (left > 0) {
            ssize_t n = read(file, part, left < sizeof part ? left : sizeof part);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0 || !send_all(fd, part, (size_t)n)) break;
            left -= (size_t)n;
        }
    }
    close(file);
    return true;
}

static int hex(char c) {
    return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
}

// `len` bytes sin %XX, o NULL si está mal escrito (o lleva un \0).
char* url_decode(const char* text, size_t len, bool plus) {
    char *out = must(malloc(len + 1)), *o = out;
    for (size_t i = 0; i < len; i++) {
        if (text[i] != '%') { *o++ = plus && text[i] == '+' ? ' ' : text[i]; continue; }
        int a = i + 2 < len ? hex(text[i + 1]) : -1, b = i + 2 < len ? hex(text[i + 2]) : -1;
        if (a < 0 || b < 0 || (a == 0 && b == 0)) { free(out); return NULL; }
        *o++ = (char)(a * 16 + b);
        i += 2;
    }
    *o = '\0';
    return out;
}

static bool list_has(const char* list, const char* word) {
    size_t n = strlen(word);
    while (*list) {
        list += strspn(list, " \t,");
        size_t len = strcspn(list, ","), used = len;
        while (used && (list[used - 1] == ' ' || list[used - 1] == '\t')) used--;
        if (used == n && strncasecmp(list, word, n) == 0) return true;
        list += len;
    }
    return false;
}

// Parte la cabecera en textos. false si no es HTTP.
static bool parse(Request* r) {
    char* line_end = strstr(r->head, "\r\n");
    char* fields = line_end + 2;
    *line_end = '\0';
    char *save = NULL, *method = strtok_r(r->head, " ", &save), *target = strtok_r(NULL, " ", &save), *version = strtok_r(NULL, " ", &save);
    if (!version || strtok_r(NULL, " ", &save) || strncmp(version, "HTTP/1.", 7) != 0 || target[0] != '/') return false;
    for (const char* c = target; *c; c++) if ((unsigned char)*c <= ' ' || (unsigned char)*c >= 0x7f) return false;
    r->method = method;
    r->target = target;
    bool upgrade = false, connection = false;
    struct { const char* name; const char** to; } known[] = {
        { "host", &r->host }, { "origin", &r->origin }, { "cookie", &r->cookie }, { "user-agent", &r->agent },
        { "authorization", &r->authorization }, { "sec-fetch-site", &r->fetch_site },
        { "content-type", &r->type }, { "content-length", &r->length }, { "x-kintsugi-http", &r->from_http },
    };
    while (*fields) {
        char* end = strstr(fields, "\r\n");
        if (!end) return false;
        *end = '\0';
        char* colon = strchr(fields, ':');
        if (!colon || colon == fields) return false;
        *colon = '\0';
        char* value = colon + 1 + strspn(colon + 1, " \t");
        for (char* last = end; last > value && (last[-1] == ' ' || last[-1] == '\t');) *--last = '\0';
        for (size_t i = 0; i < sizeof known / sizeof *known; i++) {
            if (strcasecmp(fields, known[i].name) != 0) continue;
            if (*known[i].to) return false;   // dos veces: ¿cuál vale?
            *known[i].to = value;
        }
        r->fields = must(realloc(r->fields, (r->field_count + 1) * sizeof *r->fields));
        r->fields[r->field_count][0] = fields;
        r->fields[r->field_count++][1] = value;
        if (strcasecmp(fields, "upgrade") == 0) upgrade = list_has(value, "websocket");
        else if (strcasecmp(fields, "connection") == 0) connection = list_has(value, "upgrade");
        fields = end + 2;
    }
    r->upgrade = upgrade && connection;
    size_t path = strcspn(target, "?");
    r->query = target[path] == '?' ? target + path + 1 : "";
    r->path = url_decode(target, path, false);
    return r->path != NULL;
}

bool request_read(int fd, Request* r) {
    *r = (Request){ 0 };
    Buf in = { 0 };
    int64_t until = clock_ms() + HEAD_MS;
    char* end = NULL;
    while (!end) {
        struct pollfd p = { .fd = fd, .events = POLLIN };
        int64_t left = until - clock_ms();
        char part[4096];
        ssize_t n = left > 0 && poll(&p, 1, (int)left) > 0 ? recv(fd, part, sizeof part, 0) : 0;
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0 || in.len > MAX_HEAD || memchr(part, '\0', (size_t)n) != NULL) {
            // Un \0 en la cabecera no vale; detrás de ella (un WebSocket que no espera) sí.
            if (n <= 0 || in.len > MAX_HEAD || !memmem(part, (size_t)n, "\r\n\r\n", 4)) { buf_free(&in); return false; }
        }
        buf_add(&in, part, (size_t)n);
        end = memmem(in.data, in.len, "\r\n\r\n", 4);
    }
    size_t head = (size_t)(end - in.data) + 2;   // con el último \r\n de la última línea
    r->head = must(strndup(in.data, head));
    buf_add(&r->rest, in.data + head + 2, in.len - head - 2);
    bool ok = strlen(r->head) == head && parse(r);
    buf_free(&in);
    if (!ok) respond(fd, NULL, 400, TYPE_TEXT, NULL, "", "bad request\n", 12);
    return ok;
}

int request_body(int fd, Request* r, size_t max) {
    if (!r->length || !*r->length || r->length[strspn(r->length, "0123456789")]) return 411;
    size_t len = strlen(r->length) > 12 ? SIZE_MAX : (size_t)strtoull(r->length, NULL, 10);
    if (len > max) return 413;
    int64_t until = clock_ms() + BODY_MS;
    while (r->rest.len < len) {
        struct pollfd p = { .fd = fd, .events = POLLIN };
        int64_t left = until - clock_ms();
        char part[65536];
        ssize_t n = left > 0 && poll(&p, 1, (int)left) > 0 ? recv(fd, part, sizeof part, 0) : 0;
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return 400;
        buf_add(&r->rest, part, (size_t)n);
    }
    return r->rest.len == len ? 0 : 400;
}

const char* request_header(const Request* r, const char* name) {
    for (size_t i = 0; i < r->field_count; i++) if (strcasecmp(r->fields[i][0], name) == 0) return r->fields[i][1];
    return NULL;
}

void request_free(Request* r) {
    free(r->fields);
    free(r->head);
    free(r->path);
    buf_free(&r->rest);
}
