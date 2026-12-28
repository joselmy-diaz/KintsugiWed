// Entrar con nombre y contraseña, sin el enlace. Las cuentas son las de `kintsugictl web
// user`: las crea y las comprueba serve/user.pz (accounts/store de Kintsugi), con la contraseña por su
// entrada. Aquí no se lee ningún hash. El HTML es el mismo que da serve/lib/pages.pz.
#define _GNU_SOURCE
#include "host.h"
#include <errno.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAX_FORM 8192
#define TRIES 5         // fallos seguidos, de cualquiera, y lo que se espera después
#define PAUSE_MS 60000

// De una en una: comprobar una contraseña cuesta a propósito tiempo y memoria.
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int failures;
static int64_t closed_until;

static const char FORM_STYLE[] =
    "<style>form{display:grid;gap:.8em;max-width:22em;margin:1.5em 0}label{display:grid;gap:.3em;color:#98a2b3}"
    "input,button{font:inherit;padding:.7em;border-radius:8px;border:1px solid #2b323d;background:#1c222b;color:#e6e6e6}"
    "button{background:#e2b23a;color:#15191f;border-color:#e2b23a;cursor:pointer}[role=alert]{color:#ff8a80}</style>\n";
// Con `no-referrer`, el navegador mandaría "Origin: null" con el formulario.
#define SAME_ORIGIN "Referrer-Policy: same-origin\r\n"

bool account_exists(void) {
    const char *share = getenv("XDG_DATA_HOME"), *home = getenv("HOME");
    bool given = share && *share;
    char path[PATH_MAX];
    if (!given && !home) return false;
    if (snprintf(path, sizeof path, "%s%s/kintsugi/accounts/kintsugi-web/users.json", given ? share : home, given ? "" : "/.local/share") >= (int)sizeof path) return false;
    Buf users = { 0 };
    bool any = read_file(path, &users) && users.data && strstr(users.data, "\"$y$");
    buf_free(&users);
    return any;
}

/** user.pz ORDER --stdin (serve/). Da con qué código acabó, o -1. */
static int ask(const char* order, const char* name, const char* password, Buf* said) {
    int in[2], out[2];
    char program[PATH_MAX + 32];
    if (!parts_program("user.pz", program, sizeof program)) return -1;
    if (pipe2(in, O_CLOEXEC) != 0) return -1;
    if (pipe2(out, O_CLOEXEC) != 0) { close(in[0]); close(in[1]); return -1; }
    pid_t pid = 0;
    int problem = launch(&pid, host.kintsugictl, (char*[]){ (char*)host.kintsugictl, program, "--", (char*)order, "--stdin", NULL },
                         NULL, NULL, (int[]){ in[0], out[1], STDERR_FILENO }, 3);
    close(in[0]);
    close(out[1]);
    int status = -1;
    if (problem) {
        fprintf(stderr, "kintsugi-web: %s: %s\n", host.kintsugictl, strerror(problem));
    } else {
        // Cabe en la tubería (MAX_FORM): no se queda esperando a que lo lean.
        dprintf(in[1], "%s\n%s\n", name, password);
        close(in[1]);
        in[1] = -1;
        char part[512];
        ssize_t n;
        while ((n = read(out[0], part, sizeof part)) > 0 || (n < 0 && errno == EINTR))
            if (n > 0 && said->len < 4096) buf_add(said, part, (size_t)n);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
        while (said->len && said->data[said->len - 1] == '\n') said->data[--said->len] = '\0';
    }
    if (in[1] >= 0) close(in[1]);
    close(out[0]);
    return !problem && WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

// Un campo del formulario; "" si no está. NULL si está mal o lleva un salto de línea.
static char* field(const char* form, const char* name) {
    size_t n = strlen(name);
    for (const char* f = form; *f;) {
        size_t len = strcspn(f, "&");
        if (len > n && strncmp(f, name, n) == 0 && f[n] == '=') {
            char* value = url_decode(f + n + 1, len - n - 1, true);
            if (value && value[strcspn(value, "\r\n")]) { free(value); value = NULL; }
            return value;
        }
        f += len + (f[len] == '&');
    }
    return must(strdup(""));
}

// Adónde seguir: una dirección de aquí y que no sea otra vez esto, o "/".
static const char* inside(const char* to) {
    if (!to || to[0] != '/' || to[1] == '/' || to[1] == '\\' || strncmp(to, "/_login", 7) == 0 || strncmp(to, "/_account", 9) == 0) return "/";
    for (const char* c = to; *c; c++) if ((unsigned char)*c <= ' ' || (unsigned char)*c >= 0x7f) return "/";
    return to;
}

static void go(int fd, const Request* r, const char* cookie, const char* to) {
    Buf headers = { 0 };
    if (cookie) buf_printf(&headers, "Set-Cookie: %s\r\n", cookie);
    buf_printf(&headers, "Location: %s\r\n", to);
    respond(fd, r, 303, TYPE_TEXT, NULL, headers.data, "", 0);
    buf_free(&headers);
}

static void add_form(Buf* b, const char* action, const char* name, const char* password_kind, const char* button, const char* to) {
    buf_printf(b, "<form method=\"post\" action=\"%s\"><label>Name<input name=\"name\" value=\"", action);
    buf_html(b, name);
    buf_printf(b, "\" autocomplete=\"username\" autocapitalize=\"none\" maxlength=\"40\" required autofocus></label>"
        "<label>Password<input name=\"password\" type=\"password\" autocomplete=\"%s\" maxlength=\"200\" required></label><input type=\"hidden\" name=\"to\" value=\"", password_kind);
    buf_html(b, to);
    buf_printf(b, "\"><button>%s</button></form>", button);
}
static void add_error(Buf* b, const char* error) {
    if (!*error) return;
    buf_text(b, "<p role=\"alert\">");
    buf_html(b, error);
}
static void show(int fd, const Request* r, int status, Buf* b) {
    buf_text(b, "</main>");
    page_with(fd, r, &(Look){ .status = status, .title = "Kintsugi", .head = FORM_STYLE, .headers = SAME_ORIGIN }, b->data);
    buf_free(b);
}

static void login_page(int fd, const Request* r, int status, const char* name, const char* error, const char* to) {
    Buf b = { 0 };
    buf_text(&b, "<main><h1>Kintsugi</h1>");
    if (account_exists()) {
        add_error(&b, error);
        add_form(&b, "/_login", name, "current-password", "Log in", to);
        buf_text(&b, "<p>Without the password: open the link that <code>kintsugictl web link</code> shows in this computer.");
    } else {
        buf_text(&b, "<p>This browser has no session, or it was closed. Open the link with <code>?key=</code> that kintsugi-web printed when it started, or the one that <code>kintsugictl web link</code> shows."
                     "<p>There you can choose a name and a password to log in without the link.");
    }
    show(fd, r, status, &b);
}

static void account_page(int fd, const Request* r, int status, const char* name, const char* error, const char* to) {
    Buf b = { 0 };
    if (account_exists()) {
        buf_text(&b, "<main><h1>Account</h1><p>You can log in with a name and a password. To add or remove them, in this computer: <code>kintsugictl web user</code>"
                     "<form method=\"post\" action=\"/_account\"><input type=\"hidden\" name=\"do\" value=\"out\"><button>Log out</button></form><p><a href=\"/\">All the programs</a>");
    } else {
        buf_text(&b, "<main><h1>Create your account</h1><p>Choose a name and a password: next time you log in with them, without the link. Whoever knows them uses this computer as you.");
        add_error(&b, error);
        add_form(&b, "/_account", name, "new-password", "Create the account", to);
        buf_text(&b, "<p><a href=\"");
        buf_html(&b, to);
        buf_text(&b, "\">Not now</a>");
    }
    show(fd, r, status, &b);
}

void account_closed(int fd, const Request* r) {
    bool get = strcmp(r->method, "GET") == 0 && !strstr(r->query, "key=");
    login_page(fd, r, 403, "", "", get ? inside(r->target) : "/");
}

static void log_in(int fd, const Request* r, const char* name, const char* password, const char* to) {
    Buf said = { 0 };
    pthread_mutex_lock(&lock);
    if (failures >= TRIES && clock_ms() >= closed_until) failures = 0;
    bool wait = failures >= TRIES;
    int code = wait ? -1 : ask("check", name, password, &said);
    if (code == 0) failures = 0;
    else if (code == 1 && ++failures >= TRIES) closed_until = clock_ms() + PAUSE_MS;
    pthread_mutex_unlock(&lock);
    buf_free(&said);
    if (code == 0) {
        char token[96];
        sessions_create(r->agent, token, sizeof token);
        char cookie[160];
        snprintf(cookie, sizeof cookie, "%s; Path=/; HttpOnly; SameSite=Strict", token);
        go(fd, r, cookie, to);
    }
    else if (wait) login_page(fd, r, 429, name, "Too many tries. Wait a minute.", to);
    else if (code == 1) login_page(fd, r, 403, name, "Wrong name or password", to);
    else login_page(fd, r, 500, name, "The password could not be checked: is kintsugictl up to date?", to);
}

static void create(int fd, const Request* r, const Session* s, const char* name, const char* password, const char* to) {
    // Solo la primera, y no desde un navegador al que se le quitó algo: entrando con ella lo tendría.
    if (account_exists() || (!s->apps && (host.apps || host.computer))) {
        account_page(fd, r, 403, name, "This browser cannot create an account", to);
        return;
    }
    Buf said = { 0 };
    pthread_mutex_lock(&lock);
    int code = ask("add", name, password, &said);
    pthread_mutex_unlock(&lock);
    if (code == 0) go(fd, r, NULL, to);
    else account_page(fd, r, code == 2 ? 400 : 500, name, code == 2 && said.len ? said.data : "The account could not be created: is kintsugictl up to date?", to);
    buf_free(&said);
}

bool account_answer(int fd, Request* r, const Session* s) {
    bool login = strcmp(r->path, "/_login") == 0;
    if (!login && !(s && strcmp(r->path, "/_account") == 0)) return false;
    if (strcmp(r->method, "GET") == 0 || strcmp(r->method, "HEAD") == 0) {
        char* to = field(r->query, "to");
        if (login && s) go(fd, r, NULL, inside(to));
        else if (login) login_page(fd, r, 200, "", "", inside(to));
        else account_page(fd, r, 200, "", "", inside(to));
        free(to);
        return true;
    }
    if (strcmp(r->method, "POST") != 0) {
        respond(fd, r, 405, TYPE_TEXT, NULL, "", "method not allowed\n", 19);
        return true;
    }
    // Que otra página no pueda mandar el formulario. main.c ya miró el Host.
    const char* rest;
    if (!r->origin || !same_site(r->origin, r->host, &rest) || *rest || r->from_http || !r->type || strcmp(r->type, "application/x-www-form-urlencoded") != 0) {
        respond(fd, r, 403, TYPE_TEXT, NULL, "", "forbidden\n", 10);
        return true;
    }
    int problem = request_body(fd, r, MAX_FORM);
    if (problem) {
        respond(fd, r, problem, TYPE_TEXT, NULL, "", "bad form\n", 9);
        return true;
    }
    buf_text(&r->rest, "");
    const char* form = r->rest.data ? r->rest.data : "";
    char *name = field(form, "name"), *password = field(form, "password"), *to = field(form, "to"), *what = field(form, "do");
    if (!name || !password || !what) respond(fd, r, 400, TYPE_TEXT, NULL, "", "bad form\n", 9);
    else if (login) log_in(fd, r, name, password, inside(to));
    else if (strcmp(what, "out") == 0) {
        char cookie[160];
        snprintf(cookie, sizeof cookie, "%.*s=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0", (int)strcspn(s->cookie, "="), s->cookie);
        sessions_close(s->id);
        go(fd, r, cookie, "/_login");
    }
    else create(fd, r, s, name, password, inside(to));
    if (password) explicit_bzero(password, strlen(password));
    free(name);
    free(password);
    free(to);
    free(what);
    return true;
}
