#!/usr/bin/env python3
"""`kintsugictl gateway` (gateway.pz) con un kintsugi-installer de mentira: qué avisa, qué
pregunta y qué le pide. Con el de verdad, real.py y las pruebas de Kintsugi.

uso: order.py RUTA/kintsugictl CARPETA_DE_PLUGINS"""
import json, os, subprocess, sys, tempfile, time

CTL, PLUGINS = os.path.abspath(sys.argv[1]), sys.argv[2]
INSTALLER = """#!/bin/sh
for a; do case $a in gateway-*) order=$a ;; esac; done
[ "$order" = gateway-status ] && exec cat "$STATE"
echo "$*" >> "$STATE.calls"
echo "Did $order"
[ ! -e "$STATE.fail" ]
"""
failed = 0


def check(name, good, detail=""):
    global failed
    print(("  ok   " if good else "  FAIL ") + name + ("" if good else f"\n       {detail}"), flush=True)
    failed += not good


with tempfile.TemporaryDirectory() as work:
    state, calls = os.path.join(work, "state"), os.path.join(work, "state.calls")
    installer = os.path.join(work, "installer")
    with open(installer, "w") as f:
        f.write(INSTALLER)
    os.chmod(installer, 0o755)
    os.mkdir(os.path.join(work, "data"))
    # Sin demonio: su socket no existe. Nunca el del sistema.
    env = dict(os.environ, STATE=state, KINTSUGI_INSTALLER=installer, KINTSUGI_PLUGIN_PATH=PLUGINS, NO_COLOR="1",
               KINTSUGI_DATA=os.path.join(work, "data"), KINTSUGI_SOCKET=os.path.join(work, "none.sock"))

    def run(*args, **changes):
        """(código, lo que dice, lo que pidió al instalador)."""
        now = {"init": "dinit", "installed": True, "enabled": True, "running": True, "user": True,
               "gateway_user": "kintsugi-gateway", "problem": None,
               "certificate": {"expires": int(time.time()) + 90 * 86400, "fingerprint": "ab", "names": ["here", "192.0.2.1"]}}
        now.update(changes)
        with open(state, "w") as f:
            json.dump(now, f)
        r = subprocess.run([CTL, "gateway", *args], env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        asked = open(calls).read().splitlines() if os.path.exists(calls) else []
        if asked:
            os.remove(calls)
        return r.returncode, r.stdout + r.stderr, [a[a.index("gateway-"):] for a in asked]

    new = {"user": False, "certificate": None, "running": False, "enabled": False, "gateway_user": None}
    code, out, asked = run("setup", installed=False)
    check("without its service, nothing", code == 1 and "is not installed" in out and not asked, out)
    code, out, asked = run("setup", init="none")
    check("without dinit or systemd, nothing", code == 1 and "neither dinit nor systemd" in out and not asked, out)
    code, out, asked = run("setup", **new)
    check("without a terminal and without --yes, nothing", code == 1 and "use --yes" in out and not asked, out)
    code, out, asked = run("setup", "--yes", **new)
    check("setup says what it does and does it", code == 0 and "a system user" in out and "a certificate for the addresses" in out
          and "Did gateway-setup" in out and "remote pair" in out and asked == ["gateway-setup"], f"{out}{asked}")
    code, out, asked = run("setup", "--yes")
    check("with a certificate, it stays", code == 0 and "the certificate it has" in out and "a system user" not in out, out)
    code, out, asked = run("renew", "--yes")
    check("renew keeps the key", code == 0 and "pair again" not in out and asked == ["gateway-renew same-key"], f"{out}{asked}")
    code, out, asked = run("renew", "--new-key", "--yes")
    check("--new-key warns", code == 0 and "have to pair again" in out and asked == ["gateway-renew new-key"], f"{out}{asked}")
    code, out, asked = run("off", "--yes")
    check("off", code == 0 and asked == ["gateway-off"], f"{out}{asked}")
    open(state + ".fail", "w").close()
    code, out, asked = run("off", "--yes")
    check("a failure of the installer is said", code == 1 and "Could not finish" in out, out)
    os.remove(state + ".fail")

    code, out, asked = run("status")
    check("status", code == 0 and "The gateway is running" in out and "here, 192.0.2.1" in out and "The daemon is not running" in out and not asked, out)
    code, out, asked = run("status", **new)
    check("status without anything", code == 0 and "The gateway is not running" in out and "It has no certificate" in out and "gateway setup" in out, out)
    code, out, asked = run("status", "--json")
    check("status --json", code == 0 and json.loads(out)["daemon"] == "off", out)
    for days, text in ((-1, "expired: the other computers cannot connect"), (20, "expires soon"), (40, None)):
        code, out, asked = run("status", certificate={"expires": int(time.time()) + days * 86400, "fingerprint": "ab", "names": ["here"]})
        check(f"{days} days left", ("gateway renew" in out) == (text is not None) and (text or "") in out, out)
    for args in (["bogus"], ["setup", "--renew", "--yes"], ["renew", "--new", "--yes"], ["status", "--yes"], ["off", "x", "--yes"], []):
        code, out, asked = run(*args)
        check(f"gateway {' '.join(args)}: an error", code == 1 and not asked, out)
    code, out, asked = run("--help")
    check("--help", code == 0 and "Usage: kintsugictl gateway" in out, out)
sys.exit(1 if failed else 0)
