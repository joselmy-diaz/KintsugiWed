#!/bin/sh
# kintsugi-web sin el código de las páginas: lo baja por partes de una dirección, lo
# comprueba y lo guarda. uso: download.sh KINTSUGICTL KINTSUGI_WEB   (con el plugin http)
set -u
CTL=$1 WEB=$2
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/kintsugi-parts.XXXXXX")
server="" pid=""
trap '[ -n "$pid" ] && kill $pid 2>/dev/null; [ -n "$server" ] && kill $server 2>/dev/null; wait 2>/dev/null; rm -rf "$TMP"' EXIT
export XDG_DATA_HOME="$TMP/data" XDG_RUNTIME_DIR="$TMP/run"
mkdir -p "$TMP/run" "$TMP/pub"; chmod 700 "$TMP/run"
fails=0
fail() { echo "FAIL $1"; tail -n 15 "$TMP/out" | sed 's/^/    /'; fails=1; }
for d in vm trama terminal karakuri site; do mkdir -p "$TMP/pub/$d"; cp -r "$ROOT/$d/src" "$TMP/pub/$d/"; done
cp -r "$ROOT/site/plugin" "$ROOT/site/server" "$TMP/pub/site/"
python3 -u -m http.server 0 --bind 127.0.0.1 --directory "$TMP/pub" > "$TMP/http" 2>&1 & server=$!
i=0; while ! grep -q 'port' "$TMP/http" && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
export KINTSUGI_WEB_URL="http://127.0.0.1:$(sed -n 's/.* port \([0-9]*\).*/\1/p' "$TMP/http")/"
printf 'console.log("hi");\n' > "$TMP/hi.pz"
begin() {
    "$WEB" "$TMP/hi.pz" --port 0 --kintsugictl "$CTL" > "$TMP/out" 2>&1 & pid=$!
    i=0; while ! grep -q 'Ctrl+C' "$TMP/out" && kill -0 $pid 2>/dev/null && [ $i -lt 200 ]; do sleep 0.1; i=$((i + 1)); done
    link=$(sed -n 's/^Open: //p' "$TMP/out"); at=${link%/hi*}
    [ -n "$link" ] && curl -s -o /dev/null -c "$TMP/jar" "$link"
}
end() { kill $pid 2>/dev/null; wait $pid 2>/dev/null; pid=""; }
get() { curl -s -b "$TMP/jar" -o "$TMP/got" -w '%{http_code}' "$at$1"; }

begin
[ -n "$link" ] || fail "it starts"
parts=$(ls "$XDG_DATA_HOME"/kintsugi-web/*); [ "$parts" = site ] || fail "at first, only what it needs: $parts"
[ "$(get /hi)" = 200 ] || fail "a page"
[ "$(get /_web/vm/src/vm.js)" = 200 ] && cmp -s "$TMP/got" "$ROOT/vm/src/vm.js" || fail "the VM"
[ "$(get /_web/trama/src/page.js)" = 200 ] || fail "Trama"
ls "$XDG_DATA_HOME"/kintsugi-web/* | grep -q karakuri && fail "Karakuri without asking for it"
end

# Ya bajado, no hace falta la dirección; lo que falta y no llega es un 404.
kill $server; wait $server 2>/dev/null; server=""
begin
[ "$(get /_web/vm/src/vm.js)" = 200 ] || fail "again, without the address"
[ "$(get /_web/karakuri/src/index.js)" = 404 ] || fail "what cannot be downloaded"
end

# Un archivo cambiado no se usa, ni los demás de su parte.
rm -r "$XDG_DATA_HOME"; echo '// x' >> "$TMP/pub/vm/src/values.js"
python3 -u -m http.server 0 --bind 127.0.0.1 --directory "$TMP/pub" > "$TMP/http" 2>&1 & server=$!
i=0; while ! grep -q 'port' "$TMP/http" && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
KINTSUGI_WEB_URL="http://127.0.0.1:$(sed -n 's/.* port \([0-9]*\).*/\1/p' "$TMP/http")"
begin
[ "$(get /_web/vm/src/vm.js)" = 404 ] && grep -q 'values.js is not the one of this version' "$TMP/out" || fail "a changed file"
[ -z "$(ls -A "$XDG_DATA_HOME"/kintsugi-web/* | grep -v '^site$')" ] || fail "what it left"
end
[ $fails = 0 ] && echo "ok"
exit $fails
