#define _GNU_SOURCE
#include "host.h"
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <fcntl.h>
#include <unistd.h>

#define MAX_CONNECTIONS 128

Host host;
static atomic_int connections;

static const char USAGE[] =
    "usage: kintsugictl web APP.pz|DIR... [options]\n"
    "       kintsugictl web --site FILE.pz [options]\n"
    "       kintsugictl web APP.pz --export FOLDER [--with PATH]...\n"
    "       kintsugictl web link [PORT] [--new]\n"
    "       kintsugictl web user add NAME | remove NAME | list\n"
    "Opens .pz programs in the browser at http://127.0.0.1:PORT/NAME\n\n"
    "  --site FILE.pz      a web site: its settings, pages and api are in that program\n"
    "  --port N            port (8090; 0: a free one)\n"
    "  --open              open the browser\n"
    "  --computer          let the pages use the modules without limits that you allowed\n"
    "                      (kintsugictl module allow): they do things here, as you\n"
    "  --apps              the installed apps too: they run in the browser and use this computer,\n"
    "                      as you, through their modules\n"
    "  --reload            load the pages again when a file changes, also in a public site: for\n"
    "                      working on it, not for publishing (the other pages always do it)\n"
    "  --hours N           how long the session lasts with --computer or --apps (12, at most 24)\n"
    "  --kintsugictl PATH  the compiler (kintsugictl)\n\n"
    "--export: leave the program in that folder, ready for any web server, like GitHub Pages. For\n"
    "  programs without modules. It takes the files that the program names; --with adds another\n"
    "  file or folder of the program. Anyone can see what is in it\n"
    "link: show the link (with its key) that opens a session in the servers running on this\n"
    "  computer, one per line. PORT: only that one. --new: make a new link first; the old one\n"
    "  stops working, open sessions go on. Whoever has it uses this computer as you\n"
    "user: who can log in without the link, with a name and a password\n";

// Host: que un nombre de fuera apuntado a 127.0.0.1 no valga.
static bool right_host(const char* name) {
    char a[32], b[32];
    snprintf(a, sizeof a, "127.0.0.1:%d", host.port);
    snprintf(b, sizeof b, "localhost:%d", host.port);
    return name && (strcmp(name, a) == 0 || strcmp(name, b) == 0 || site_domain(name));
}

static void* serve(void* data) {
    int fd = (int)(intptr_t)data;
    Request r;
    if (request_read(fd, &r)) {
        if (!right_host(r.host)) respond(fd, &r, 403, TYPE_TEXT, NULL, "", "forbidden\n", 10);
        else if (r.upgrade) respond(fd, &r, 403, TYPE_TEXT, NULL, "", "no WebSockets\n", 14);
        else pages_answer(fd, &r);
    }
    request_free(&r);
    // Que lea la respuesta entera antes de cerrar, si aún manda algo.
    shutdown(fd, SHUT_WR);
    char rest[1024];
    struct pollfd p = { .fd = fd, .events = POLLIN };
    int64_t until = clock_ms() + 500;
    while (clock_ms() < until && poll(&p, 1, 100) >= 0)
        if (p.revents && recv(fd, rest, sizeof rest, MSG_DONTWAIT) <= 0) break;
    close(fd);
    atomic_fetch_sub(&connections, 1);
    return NULL;
}

static void* accept_all(void* data) {
    int listener = (int)(intptr_t)data;
    pthread_attr_t detached;
    pthread_attr_init(&detached);
    pthread_attr_setdetachstate(&detached, PTHREAD_CREATE_DETACHED);
    for (;;) {
        int fd = accept4(listener, NULL, NULL, SOCK_CLOEXEC);
        if (fd < 0) {
            if (errno != EINTR && errno != ECONNABORTED) usleep(50000);   // sin descriptores: a ver si se libera alguno
            continue;
        }
        struct timeval wait = { .tv_sec = 30 };   // una página que no lee no se queda el hilo
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, sizeof wait);
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &(int){ 1 }, sizeof(int));
        pthread_t thread;
        if (atomic_fetch_add(&connections, 1) >= MAX_CONNECTIONS || pthread_create(&thread, &detached, serve, (void*)(intptr_t)fd) != 0) {
            atomic_fetch_sub(&connections, 1);
            close(fd);
        }
    }
    return NULL;
}

static bool is_web(const char* dir) {
    char path[PATH_MAX + 32];
    snprintf(path, sizeof path, "%s/vm/src/index.js", dir);
    return access(path, R_OK) == 0 && realpath(dir, host.web);
}

// El código de las páginas: KINTSUGI_WEB_DIR, lo instalado junto al programa o el proyecto.
static void find_web(void) {
    const char* url = getenv("KINTSUGI_WEB_URL");
    if (url && *url) {
        if (!parts_from(url)) fail("KINTSUGI_WEB_URL: give an http(s) address");
        return;
    }
    const char* given = getenv("KINTSUGI_WEB_DIR");
    if (given && *given) {
        if (!is_web(given)) fail("KINTSUGI_WEB_DIR: %s has no pages code", given);
        return;
    }
    char exe[PATH_MAX], dir[PATH_MAX + 32];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n > 0) {
        exe[n] = '\0';
        // PREFIJO/lib/kintsugi/plugins/kintsugi-web/kintsugi-web
        for (int i = 0; i < 5 && strrchr(exe, '/'); i++) *strrchr(exe, '/') = '\0';
        snprintf(dir, sizeof dir, "%s/share/kintsugi-web", exe);
        if (is_web(dir)) return;
    }
    if (!is_web(KINTSUGI_WEB_SOURCE) && !parts_from(KINTSUGI_WEB_DEFAULT_URL))
        fail("the code of the pages is missing: install it, or say where to download it from with KINTSUGI_WEB_URL");
}

void host_work(void) {
    const char* tmp = getenv("TMPDIR");
    snprintf(host.work, sizeof host.work, "%s/kintsugi-web-XXXXXX", tmp && *tmp ? tmp : "/tmp");
    if (!mkdtemp(host.work)) { host.work[0] = '\0'; fail("no temporary folder: %s", strerror(errno)); }
}

void host_clean(void) {
    DIR* d = host.work[0] ? opendir(host.work) : NULL;
    if (!d) return;
    for (struct dirent* e; (e = readdir(d));)
        if (strcmp(e->d_name, ".") != 0 && strcmp(e->d_name, "..") != 0) unlinkat(dirfd(d), e->d_name, 0);
    closedir(d);
    rmdir(host.work);
}

// Los argumentos de un proceso los ve cualquier usuario del equipo, y el enlace
// lleva la clave: se abre un archivo que solo puedes leer tú, y él va al enlace.
static void open_browser(const char* link) {
    char door[PATH_MAX + 16];
    snprintf(door, sizeof door, "%s/open.html", host.work);
    int fd = open(door, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0) return;
    dprintf(fd, "<!doctype html><meta name=\"referrer\" content=\"no-referrer\"><title>Kintsugi</title>"
        "<meta http-equiv=\"refresh\" content=\"0;url=%s\"><a href=\"%s\">Open Kintsugi</a>", link, link);
    close(fd);
    pid_t pid;
    int problem = launch(&pid, "xdg-open", (char*[]){ "xdg-open", door, NULL }, NULL, NULL, (int[]){ -1, -1, -1 }, 3);
    if (problem) fprintf(stderr, "kintsugi-web: xdg-open: %s\n", strerror(problem));
}

static double number_of(const char* option, const char* text, double max) {
    char* end;
    double n = strtod(text, &end);
    if (end == text || *end || !(n >= 0 && n <= max)) fail("%s: %s is not valid", option, text);
    return n;
}

static bool takes_value(const char* option) {
    static const char* const OPTIONS[] = { "--site", "--port", "--hours", "--kintsugictl", "--export", "--with" };
    for (size_t i = 0; i < sizeof OPTIONS / sizeof *OPTIONS; i++) if (strcmp(option, OPTIONS[i]) == 0) return true;
    return false;
}

int main(int argc, char** argv) {
    const char* cli = getenv("KINTSUGI_CLI");   // el kintsugictl que lo abre
    host.kintsugictl = cli && *cli ? cli : "kintsugictl";
    if (argc > 1 && strcmp(argv[1], "link") == 0) return order_link(argc - 2, argv + 2);
    if (argc > 1 && strcmp(argv[1], "user") == 0) return order_user(argc - 2, argv + 2);
    int port = 8090;
    double hours = 12;
    bool browser = false, port_given = false, hours_given = false;
    const char *site = NULL, *export = NULL, *other = NULL;   // other: una opción que no va con --export
    const char** with = must(calloc((size_t)argc + 1, sizeof *with));
    size_t with_count = 0;
    for (int i = 1; i < argc; i++) {
        const char *a = argv[i], *value = i + 1 < argc ? argv[i + 1] : NULL;
        if (strcmp(a, "-h") == 0 || strcmp(a, "--help") == 0) { fputs(USAGE, stdout); return 0; }
        if (strncmp(a, "--", 2) != 0) continue;
        if (strcmp(a, "--export") != 0 && strcmp(a, "--with") != 0 && strcmp(a, "--kintsugictl") != 0) other = a;
        if (strcmp(a, "--open") == 0) browser = true;
        else if (strcmp(a, "--apps") == 0) host.apps = true;
        else if (strcmp(a, "--reload") == 0) host.reload = true;
        else if (strcmp(a, "--computer") == 0) host.computer = true;
        else if (!takes_value(a)) fail("unknown option %s\n%s", a, USAGE);
        else if (!value) fail("%s needs a value", a);
        else {
            i++;
            if (strcmp(a, "--port") == 0) {
                port = (int)number_of(a, value, 65535);
                port_given = true;
            } else if (strcmp(a, "--site") == 0) {
                site = value;
            } else if (strcmp(a, "--export") == 0) {
                export = value;
            } else if (strcmp(a, "--with") == 0) {
                with[with_count++] = value;
            } else if (strcmp(a, "--hours") == 0) {
                hours = number_of(a, value, 24);
                hours_given = true;
                if (hours <= 0) fail("--hours: from 0 to 24");
            } else {
                host.kintsugictl = value;
            }
        }
    }
    for (int i = 1; i < argc; i++) {
        if (strncmp(argv[i], "--", 2) != 0) programs_add(argv[i]);
        else if (takes_value(argv[i])) i++;
    }
    if (with_count && !export) fail("--with goes with --export");
    if (export && other) fail("--export does not open a server: it does not go with %s", other);
    if (export && programs_count() != 1) fail("--export: give one program");
    if (site && programs_count()) fail("--site goes alone: the programs are in its pages");
    if (!programs_count() && !host.apps && !site) fail("which programs?\n%s", USAGE);
    find_web();
    if (export) {
        int code = export_app(programs_find(programs_at(0)->name), export, with, with_count);
        free(with);
        return code;
    }
    free(with);

    // El token del demonio de otra máquina no es para el compilador, los módulos ni el
    // navegador que abre --open: no lo heredan.
    const char* remote = getenv("KINTSUGI_REMOTE");
    if (remote && *remote) fprintf(stderr, "kintsugi-web: KINTSUGI_REMOTE is not used: the pages have no WebSockets\n");
    unsetenv("KINTSUGI_REMOTE");
    unsetenv("KINTSUGI_REMOTE_TOKEN");

    // Las señales las espera este hilo; los demás las heredan bloqueadas.
    signal(SIGPIPE, SIG_IGN);
    sigset_t stop;
    sigemptyset(&stop);
    sigaddset(&stop, SIGINT);
    sigaddset(&stop, SIGTERM);
    sigaddset(&stop, SIGHUP);
    pthread_sigmask(SIG_BLOCK, &stop, NULL);

    host_work();

    // Lo que usa este servidor; lo de las páginas (vm, trama, karakuri), cuando lo piden.
    if (!parts_need("site")) { host_clean(); return 1; }

    if (site) {   // la línea de órdenes gana a lo que dice site.pz
        SiteOptions o;
        host.site = true;
        site_open(site, &o);
        if (o.port >= 0 && !port_given) port = o.port;
        if (o.hours > 0 && !hours_given) hours = o.hours;
        host.apps = host.apps || o.apps;
        if (o.public && host.apps) { host_clean(); fail("a public site cannot give the apps of this computer"); }
    }

    int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    setsockopt(listener, SOL_SOCKET, SO_REUSEADDR, &(int){ 1 }, sizeof(int));
    struct sockaddr_in at = { .sin_family = AF_INET, .sin_port = htons((uint16_t)port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    socklen_t size = sizeof at;
    if (listener < 0 || bind(listener, (struct sockaddr*)&at, sizeof at) != 0 || listen(listener, 64) != 0 || getsockname(listener, (struct sockaddr*)&at, &size) != 0)
    {
        int problem = errno;
        host_clean();
        fail("port %d: %s", port, strerror(problem));
    }
    host.port = ntohs(at.sin_port);

    bool as_you = host.apps || host.computer;
    Buf first = { 0 };
    buf_text(&first, "/");
    if (programs_count() == 1) buf_uri(&first, programs_at(0)->name);
    sessions_start(as_you, as_you ? (int64_t)(hours * 3600e3) : 0, host.port, first.data);
    buf_free(&first);
    bool open = site && site_public(), managed = !open && sessions_publish();

    pthread_t thread;
    if (pthread_create(&thread, NULL, accept_all, (void*)(intptr_t)listener) != 0) fail("no threads");
    char* link = sessions_link();
    if (open) link[strcspn(link, "?")] = '\0';
    printf("Open: %s\n", link);
    for (size_t i = 0; i < programs_count() && i < 20; i++) {
        Buf name = { 0 };
        buf_uri(&name, programs_at(i)->name);
        printf("%s http://127.0.0.1:%d/%s\n", i ? "     " : "Then:", host.port, name.data);
        buf_free(&name);
    }
    if (site) site_print();
    if (as_you) printf("Whoever has that key %s as you, for %g h\n", host.computer ? "uses this computer" : "uses your apps", hours);
    if (managed) printf("Sessions: Kintsugi Settings, Web sessions. The link again: kintsugictl web link\n");
    if (!open) printf(account_exists() ? "Without the link: with your name and password (kintsugictl web user)\n"
                                       : "To log in with a name and a password: open the link, or kintsugictl web user add NAME\n");
    printf("(Ctrl+C stops it)\n");
    fflush(stdout);
    if (browser) open_browser(link);
    free(link);

    int signal_number;
    sigwait(&stop, &signal_number);
    // Al salir se cierran las tuberías, y con ellas los módulos.
    usleep(100000);   // la respuesta de /_control/stop
    sessions_unpublish();
    host_clean();
    _exit(0);
}
