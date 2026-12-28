# `kintsugictl web APP.pz --export FOLDER`: qué lleva la carpeta y qué no.
# Que funciona en un navegador lo prueba trama/tests/run_dom.js.
# uso: export.py <kintsugictl> <carpeta de plugins>
import os, pathlib, subprocess, sys, tempfile

fails = 0


def check(name, good, r):
    global fails
    print(("  ok   " if good else "  MAL  ") + name + ("" if good else f" ({r.returncode}): {r.stdout}{r.stderr}"))
    fails += not good


with tempfile.TemporaryDirectory() as tmp:
    top = pathlib.Path(tmp).resolve()
    app, tmpdir = top / "my app", top / "tmp"
    tmpdir.mkdir()
    env = {**os.environ, "NO_COLOR": "1", "TMPDIR": str(tmpdir), "KINTSUGI_PLUGIN_PATH": sys.argv[2]}

    def put(name, text):
        (app / name).parent.mkdir(parents=True, exist_ok=True)
        (app / name).write_text(text)

    def export(*args):
        return subprocess.run([sys.argv[1], "web", *args], env=env, cwd=top, capture_output=True, text=True, timeout=60)

    def files(folder, code=False):
        names = {str(f.relative_to(top / folder)) for f in (top / folder).rglob("*") if f.is_file()}
        return names if code else {n for n in names if not n.startswith("kintsugi-web/")}

    put("main.pz", '!# import "./lib/names.pz" in names\nprint(names.logo, "./sound.wav", "images/" + 1, "../out.txt", "main.pz", ".env", "link.txt");\n')
    put("lib/names.pz", 'var logo = "assets/lógo.svg";\n!# export logo\n')
    for name in ("assets/lógo.svg", "sound.wav", "images/1.png", "images/deep/2.png", "images/code.pz", "images/.hidden", ".env", "private.txt"):
        put(name, name)
    (top / "out.txt").write_text("outside")
    os.symlink(top / "out.txt", app / "link.txt")
    os.symlink(top / "out.txt", app / "images/link.txt")

    r = export("my app/main.pz", "--export", "out")
    check("lo que nombra el programa, y nada más", r.returncode == 0 and files("out") == {"index.html", "app.kbc", "assets/lógo.svg", "sound.wav"}, r)
    check("avisa de la carpeta que no sabe", "--with images/" in r.stderr and "  sound.wav\n" in r.stdout, r)
    code = files("out", True)
    check("solo el código que hace falta", {n.split("/")[1] for n in code if n.startswith("kintsugi-web/")} == {"vm", "trama"}, r)
    check("ningún nombre con _ delante ni .map", not any(p.startswith("_") for n in code for p in n.split("/")) and not any(n.endswith(".map") for n in code), r)
    everything = b"".join((top / "out" / n).read_bytes() for n in code)
    check("sin rutas de este equipo", str(top).encode() not in everything, r)
    check("direcciones relativas", "/_web" not in (top / "out/index.html").read_text() and '"./kintsugi-web/trama/src/page.js"' in (top / "out/index.html").read_text(), r)

    r = export("my app/main.pz", "--export", "out", "--with", "images", "--with", "private.txt")
    check("otra vez en la misma, con --with", r.returncode == 0 and r.stderr == "" and files("out") == {"index.html", "app.kbc", "assets/lógo.svg", "sound.wav", "images/1.png", "images/deep/2.png", "private.txt"}, r)
    r = export("my app/main.pz", "--export", "my app/site", "--with", ".")
    check("la carpeta entera, con la salida dentro", r.returncode == 0 and "private.txt" in files("my app/site") and not any(n.startswith("site/") or n.endswith(".pz") or "link" in n or "/." in "/" + n for n in files("my app/site")), r)

    for given, says in (("../out.txt", "out of the folder"), ("link.txt", "out of the folder"), (".env", "hidden"), ("main.pz", "compiled"), ("none", "not in the folder"), (str(app / "private.txt"), "not in the folder")):
        r = export("my app/main.pz", "--export", "bad", "--with", given)
        check(f"--with {given if given[0] != '/' else '/...'}: no", r.returncode == 1 and says in r.stderr and not (top / "bad").exists(), r)

    before = files("my app")
    r = export("my app/main.pz", "--export", "my app")
    check("una carpeta con otras cosas no se toca", r.returncode == 1 and "other files" in r.stderr and files("my app") == before, r)

    put("game.pz", '!# import "karakuri" in k\nk.pixels(["#"]);\n')
    r = export("my app/game.pz", "--export", "game")
    check("con karakuri, su parte", r.returncode == 0 and (top / "game/kintsugi-web/karakuri/src/index.js").exists(), r)

    put("notes.pz", '!# module notes\n!# export all\nfunction all() { return 1; }\n')
    put("uses.pz", '!# connect "./notes.pz" in notes\nprint(notes.all());\n')
    r = export("my app/uses.pz", "--export", "no")
    check("con un módulo: no, y dice cuál", r.returncode == 1 and "(notes)" in r.stderr and not (top / "no").exists(), r)
    put("files.pz", '!# import "fs"\nprint(fs.read("a"));\n')
    r = export("my app/files.pz", "--export", "no")
    check("con fs: no, y dice por qué", r.returncode == 1 and "fs" in r.stderr and not (top / "no").exists(), r)
    # El icono de project.pz, también con el programa en una carpeta de dentro.
    put("icons/project.pz", '!# name "Icons"\n!# icon "./art/logo.svg"\n')
    put("icons/art/logo.svg", "<svg/>")
    put("icons/pages/main.pz", 'print("hi");\n')
    r = export("my app/icons/pages/main.pz", "--export", "icon")
    check("el icono de project.pz", r.returncode == 0 and (top / "icon/kintsugi-web/icon.svg").read_text() == "<svg/>" and '<link rel="icon" href="kintsugi-web/icon.svg">' in (top / "icon/index.html").read_text(), r)
    for given in ("../../../out.txt", "./art/none.svg", "./art/.secret.svg", "./art/out.svg"):
        put("icons/project.pz", f'!# icon "{given}"\n')
        put("icons/art/.secret.svg", "secret")
        if not (app / "icons/art/out.svg").is_symlink(): os.symlink(top / "outside.svg", app / "icons/art/out.svg")
        (top / "outside.svg").write_text("outside")
        r = export("my app/icons/pages/main.pz", "--export", "plain")
        check(f"icono {given}: sin él", r.returncode == 0 and not list((top / "plain/kintsugi-web").glob("icon.*")) and "rel=\"icon\"" not in (top / "plain/index.html").read_text(), r)

    put("index.pz", 'print("index.html");\n')
    put("index.html", "mine")
    r = export("my app/index.pz", "--export", "same")
    check("un archivo tuyo con el nombre de uno de los suyos", r.returncode == 1 and "Rename yours" in r.stderr and not (top / "same").exists(), r)

    for args, says in ((("my app/main.pz", "--export", "no", "--open"), "--open"), (("my app/main.pz", "--with", "x"), "goes with --export"),
                       (("my app/main.pz", "my app/game.pz", "--export", "no"), "one program"), (("--export", "no"), "one program"), (("my app/main.pz", "--export"), "needs a value")):
        r = export(*args)
        check("web " + " ".join(args), r.returncode == 1 and says in r.stderr, r)
    check("nada en la carpeta temporal", os.listdir(tmpdir) == [], r)

print(f"{fails} fallos")
sys.exit(1 if fails else 0)
