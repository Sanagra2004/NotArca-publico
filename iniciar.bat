@echo off
REM ─────────────────────────────────────────────────────────────
REM  Lanzador del Panel VEPs
REM  Cambia al directorio del proyecto y arranca el servidor.
REM  Mantiene la ventana abierta si hay error.
REM ─────────────────────────────────────────────────────────────

title Panel VEPs - ARCA + WhatsApp
cd /d "%~dp0"

REM Verificar que Node.js esté instalado
where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo  [ERROR] Node.js no esta instalado.
    echo  Descargalo desde: https://nodejs.org/
    echo.
    pause
    exit /b 1
)

REM Si node_modules no existe, hacer npm install primero
if not exist "node_modules" (
    echo.
    echo  Primera vez: instalando dependencias...
    echo  Esto puede tardar 1-3 minutos. No cierres la ventana.
    echo.
    call npm install
    if errorlevel 1 (
        echo.
        echo  [ERROR] Fallo la instalacion. Revisa el mensaje arriba.
        pause
        exit /b 1
    )
)

REM Arrancar el servidor (abre Chrome solo en localhost:3737)
echo.
echo  Iniciando Panel VEPs...
echo  Se va a abrir Google Chrome con el panel.
echo  Para cerrar: cerra esta ventana o apreta Ctrl+C.
echo.
call npm start

REM Si llegamos aca, el servidor termino o se cerro
echo.
echo  Servidor detenido.
pause
