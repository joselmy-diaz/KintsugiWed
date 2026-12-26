# Escribe OUT (un .h): los archivos de las páginas con su SHA-256, y get.pz.
#   cmake -DSOURCE=carpeta -DOUT=parts.h -P parts.cmake
file(GLOB_RECURSE files RELATIVE ${SOURCE} ${SOURCE}/vm/src/* ${SOURCE}/trama/src/* ${SOURCE}/terminal/src/*
    ${SOURCE}/karakuri/src/* ${SOURCE}/site/src/* ${SOURCE}/site/plugin/* ${SOURCE}/site/server/*)
list(SORT files)
set(text "// Generado por host/cmake/parts.cmake.\nstatic const struct { const char *path, *sha256; } FILES[] = {\n")
set(all "")
foreach(f ${files})
    file(SHA256 ${SOURCE}/${f} hash)
    string(APPEND text "    { \"${f}\", \"${hash}\" },\n")
    string(APPEND all "${f} ${hash}\n")
endforeach()
string(SHA256 version "${all}")
string(SUBSTRING ${version} 0 16 version)
file(READ ${SOURCE}/host/get.pz program HEX)
string(REGEX REPLACE "(..)" "0x\\1," program "${program}")
string(APPEND text "};\n#define PARTS_VERSION \"${version}\"\nstatic const unsigned char GET_PROGRAM[] = { ${program} };\n")
file(WRITE ${OUT} "${text}")
