#!/bin/sh
# Las pruebas de serve/ con carpetas propias: no ven tus apps ni tus sesiones.
#   KINTSUGI=kintsugictl KINTSUGI_PLUGIN_PATH=... tests/run.sh
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d "${TMPDIR:-/tmp}/kintsugi-serve-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
mkdir -m 700 "$dir/run"
mkdir "$dir/data" "$dir/config"
SERVE_TEST_DIR=$dir HOME=$dir XDG_RUNTIME_DIR=$dir/run XDG_DATA_HOME=$dir/data XDG_CONFIG_HOME=$dir/config \
    "${KINTSUGI:-kintsugictl}" test "$here" "$@"
