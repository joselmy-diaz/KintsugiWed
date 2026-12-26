# El servidor en Kintsugi (docs/implementation/kintsugi-web-en-pz.md en Kintsugi). Mientras se
# prueba se instala al lado del de C, con su copia del código de las páginas:
#   cmake --install out/build/release --component kintsugi-web-next --prefix /usr/local
# Para funcionar necesita los plugins fs (de Kintsugi), http y process (KintsugiPlugins).
set(SERVE_PLUGIN_PATH "$ENV{HOME}/Desktop/KintsugiProjects/KintsugiPlugins/out/build/release/plugins" CACHE STRING "Plugins http and process, to compile serve/")
file(GLOB serve_code CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/main.pz ${CMAKE_CURRENT_SOURCE_DIR}/lib/*.pz)
set(serve_kbc ${CMAKE_CURRENT_BINARY_DIR}/main.kbc)
add_custom_command(OUTPUT ${serve_kbc}
    COMMAND ${CMAKE_COMMAND} -E env KINTSUGI_PLUGIN_PATH=${SERVE_PLUGIN_PATH} ${KINTSUGICTL} -i -o ${serve_kbc} ${CMAKE_CURRENT_SOURCE_DIR}/main.pz
    DEPENDS ${serve_code} ${KINTSUGICTL} VERBATIM)
add_custom_target(kintsugi-web-next DEPENDS ${serve_kbc})   # no va en `all`: necesita esos plugins

set(at share/kintsugi-web-next)
foreach(part vm trama terminal site karakuri)
    install(DIRECTORY ${PROJECT_SOURCE_DIR}/${part}/src DESTINATION ${at}/${part} COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
endforeach()
install(DIRECTORY ${PROJECT_SOURCE_DIR}/site/plugin DESTINATION ${at}/site COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
install(FILES main.pz ${serve_kbc} DESTINATION ${at}/serve COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
install(FILES ${serve_kbc}.map DESTINATION ${at}/serve COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
install(DIRECTORY lib pages DESTINATION ${at}/serve COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
install(PROGRAMS kintsugi-web DESTINATION ${at}/serve COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
install(CODE [[
    file(MAKE_DIRECTORY "$ENV{DESTDIR}${CMAKE_INSTALL_PREFIX}/bin")
    file(CREATE_LINK ../share/kintsugi-web-next/serve/kintsugi-web "$ENV{DESTDIR}${CMAKE_INSTALL_PREFIX}/bin/kintsugi-web-next" SYMBOLIC)
]] COMPONENT kintsugi-web-next EXCLUDE_FROM_ALL)
