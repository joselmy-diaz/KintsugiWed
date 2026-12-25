#!/usr/bin/env python3
"""Genera kintsugi-<versión>.vsix (un zip con manifiesto) sin necesitar vsce.

    python3 empaquetar.py
    code --install-extension kintsugi-<versión>.vsix
"""
import json
import os
import zipfile
from xml.sax.saxutils import escape

AQUI = os.path.dirname(os.path.abspath(__file__))
ARCHIVOS = [
    "package.json", "extension.js", "daemon.js", "README.md",
    "language-configuration.json", "trama-configuration.json",
    "syntaxes/kintsugi.tmLanguage.json", "syntaxes/trama.tmLanguage.json",
    "snippets/kintsugi.json", "snippets/trama.json",
]

pkg = json.load(open(os.path.join(AQUI, "package.json"), encoding="utf-8"))
nombre = f"{pkg['name']}-{pkg['version']}.vsix"

manifiesto = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="{pkg['name']}" Version="{pkg['version']}" Publisher="{pkg['publisher']}"/>
    <DisplayName>{escape(pkg['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(pkg['description'])}</Description>
    <Categories>{escape(','.join(pkg['categories']))}</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg['engines']['vscode']}"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
  </Assets>
</PackageManifest>
"""

tipos = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
"""

with zipfile.ZipFile(os.path.join(AQUI, nombre), "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", tipos)
    z.writestr("extension.vsixmanifest", manifiesto)
    for archivo in ARCHIVOS:
        z.write(os.path.join(AQUI, archivo), "extension/" + archivo)
print(f"Creado {nombre}. Instálalo con: code --install-extension {nombre}")
