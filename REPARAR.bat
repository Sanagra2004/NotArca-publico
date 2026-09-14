@echo off
title Reparar instalacion de Node
color 0E
cd /d "%~dp0"

echo.
echo ============================================================
echo   REPARACION: borrar node_modules e instalar limpio
echo ============================================================
echo.
echo  Esto va a:
echo    1) Borrar node_modules (puede tardar 1-2 min)
echo    2) Borrar package-lock.json
echo    3) Correr npm install desde cero
echo    4) Verificar que exceljs este instalado
echo.
echo  Cuando termine, podes cerrar esta ventana y abrir el panel.
echo.
pause

if exist node_modules (
    echo.
    echo  Borrando node_modules...
    rmdir /S /Q node_modules
    if exist node_modules (
        echo  [WARN] No se pudo borrar todo node_modules.
        echo         Probando con attrib + del...
        attrib -R -S -H node_modules\*.* /S /D >nul 2>&1
        rmdir /S /Q node_modules
    )
)

if exist package-lock.json del /F /Q package-lock.json

echo.
echo  Corriendo npm install (esto tarda 1-3 min)...
echo.
call npm install --no-fund --no-audit
set RC=%ERRORLEVEL%

echo.
echo ============================================================
if %RC% EQU 0 (
    echo  ✓ Instalacion completada con exito.
    if exist node_modules\exceljs\package.json (
        echo  ✓ exceljs instalado correctamente.
    ) else (
        echo  ⚠ exceljs NO se instalo. Algo raro paso.
    )
    echo.
    echo  Ya podes hacer doble clic en "Panel VEPs.bat" del escritorio
    echo  o en "iniciar.bat" de esta carpeta.
) else (
    echo  ✗ Hubo errores. Codigo: %RC%
    echo  Mira los mensajes de arriba.
)
echo ============================================================
echo.
pause
