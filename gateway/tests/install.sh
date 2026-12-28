#!/bin/sh
# `cmake --install` deja el servicio de la pasarela donde lo busca ese sistema de inicio, sin
# activarlo y sin nada por rellenar. Todo en una carpeta temporal (DESTDIR).
#   install.sh dinit|systemd CMAKE PROYECTO PASARELA CLANG
set -eu
init=$1 cmake=$2 source=$3 gateway=$4 cc=$5
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail() { echo "FAIL: $*"; exit 1; }
has() { grep -qxE "$1" "$file" || fail "$file does not have: $1"; }

"$cmake" -S "$source" -B "$work/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER="$cc" \
    -DCMAKE_INSTALL_PREFIX=/usr/local -DKINTSUGI_INIT="$init" > "$work/log" 2>&1 || { cat "$work/log"; fail "configure"; }
# No se compila otra vez: vale el programa de esta compilación.
cp "$gateway" "$work/build/gateway/kintsugi-gateway"
DESTDIR=$work/root "$cmake" --install "$work/build/gateway" --prefix /usr/local > "$work/log" 2>&1 || { cat "$work/log"; fail "install"; }

dinit=$work/root/usr/local/lib/dinit.d/kintsugi-gateway
systemd=$work/root/usr/local/lib/systemd/system/kintsugi-gateway.service
command='/usr/local/lib/kintsugi/plugins/kintsugi-gateway/kintsugi-gateway --listen \*:7443 --cert /etc/kintsugi/gateway/cert\.pem --key /etc/kintsugi/gateway/key\.pem'
[ -x "$work/root/usr/local/lib/kintsugi/plugins/kintsugi-gateway/kintsugi-gateway" ] || fail "the program was not installed"
if [ "$init" = dinit ]; then
    file=$dinit other=$systemd
    [ -f "$file" ] || fail "no dinit service"
    has "command += $command"
    has 'run-as += kintsugi-gateway'
    has 'waits-for += kintsugi'
    has 'restart += on-failure'
    ! grep -qE '^(depends-on|depends-ms) *[=:]' "$file" || fail "stopping the daemon would stop the gateway"
else
    file=$systemd other=$dinit
    [ -f "$file" ] || fail "no systemd service"
    has "ExecStart=$command"
    has 'User=kintsugi-gateway'
    has 'Wants=kintsugi\.service'
    has 'After=.*kintsugi\.service.*'
    has 'WantedBy=multi-user\.target'
    ! grep -qE '^(Requires|BindsTo|PartOf)=' "$file" || fail "stopping the daemon would stop the gateway"
    for line in NoNewPrivileges=true ProtectSystem=strict ProtectHome=true PrivateTmp=true CapabilityBoundingSet=; do has "$line"; done
    if command -v systemd-analyze > /dev/null; then
        # Con el programa y el demonio que hay en la carpeta temporal, no los del sistema.
        mkdir "$work/units"
        sed "s|/usr/local/bin/|$work/root/usr/local/bin/|; s|^User=.*|User=root|" "$file" > "$work/units/kintsugi-gateway.service"
        printf '[Service]\nExecStart=/bin/true\n' > "$work/units/kintsugi.service"
        systemd-analyze verify "$work/units/kintsugi-gateway.service" || fail "systemd-analyze verify"
    fi
fi
[ ! -e "$other" ] || fail "the service of the other init system was installed too"
! grep -q '@' "$file" || fail "something was not filled in"
# Sin activar: nada de enlaces en boot.d ni en multi-user.target.wants.
[ -z "$(find "$work/root" -type l)" ] || fail "it was installed enabled"
[ -z "$(find "$file" -perm /022)" ] || fail "other users can write the service"
echo ok
