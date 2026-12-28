# kintsugi-web: probar programas .pz en el navegador, y exportarlos (host/README.md). El código
# de las páginas es el de vm/, trama/ y demás: también lo usa KintsugiServer, instalado.
find_package(Threads REQUIRED)
add_executable(kintsugi-web src/main.c src/util.c src/http.c src/programs.c src/pages.c src/export.c src/reload.c)
target_link_libraries(kintsugi-web PRIVATE Threads::Threads)
target_compile_definitions(kintsugi-web PRIVATE KINTSUGI_WEB_SOURCE="${PROJECT_SOURCE_DIR}")
target_compile_options(kintsugi-web PRIVATE -Wall -Wextra)

# cmake --install out/build/release --prefix /usr/local
# Es la orden `kintsugictl web` (kintsugi-web.plugin). En la compilación, con
# KINTSUGI_PLUGIN_PATH=out/build/PRESET/plugins.
configure_file(kintsugi-web.plugin ${CMAKE_BINARY_DIR}/plugins/kintsugi-web.plugin COPYONLY)
file(MAKE_DIRECTORY ${CMAKE_BINARY_DIR}/plugins/kintsugi-web)
file(CREATE_LINK ${CMAKE_CURRENT_BINARY_DIR}/kintsugi-web ${CMAKE_BINARY_DIR}/plugins/kintsugi-web/kintsugi-web SYMBOLIC)
install(FILES kintsugi-web.plugin DESTINATION ${KINTSUGI_PLUGINS_DIR})
install(TARGETS kintsugi-web RUNTIME DESTINATION ${KINTSUGI_PLUGINS_DIR}/kintsugi-web)
foreach(part vm trama terminal site karakuri)
    install(DIRECTORY ${PROJECT_SOURCE_DIR}/${part}/src DESTINATION share/kintsugi-web/${part})
endforeach()
install(DIRECTORY ${PROJECT_SOURCE_DIR}/site/plugin DESTINATION share/kintsugi-web/site)
