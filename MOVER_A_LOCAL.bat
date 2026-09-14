@echo off
setlocal EnableDelayedExpansion

REM ─────────────────────────────────────────────────────────────
REM  Mueve el proyecto a una carpeta local fuera de OneDrive
REM  para evitar problemas de sincronizacion con archivos truncados.
REM
REM  Origen : C:\Users\TuUsuario\OneDrive\Escritorio\proyecto_veps_js
REM  Destino: C:\Users\TuUsuario\proyecto_veps_js
REM ─────────────────────────────────────────────────────────────

title Mover proyecto_veps_js a carpeta local
color 0A

set "ORIGEN=C:\Users\TuUsuario\OneDrive\Escritorio\proyecto_veps_js"
set "DESTINO=C:\Users\TuUsuario\proyecto_veps_js"
set "ESCRITORIO=C:\Users\TuUsuario\OneDrive\Escritorio"

echo.
echo ============================================================
echo   Migracion de proyecto_veps_js a carpeta LOCAL
echo ============================================================
echo.
echo   Origen : %ORIGEN%
echo   Destino: %DESTINO%
echo.

if not exist "%ORIGEN%" (
    echo  [ERROR] No existe la carpeta de origen.
    pause
    exit /b 1
)

if exist "%DESTINO%" (
    echo  [ATENCION] Ya existe la carpeta de destino:
    echo     %DESTINO%
    echo.
    set /p RESP="  Sobreescribir? Esto BORRA todo lo que haya ahi (s/n): "
    if /i not "!RESP!"=="s" (
        echo.
        echo  Operacion cancelada.
        pause
        exit /b 0
    )
    echo.
    echo  Borrando destino existente...
    rmdir /S /Q "%DESTINO%"
)

echo.
echo  Copiando archivos con robocopy...
echo  (puede tardar 1-2 min por node_modules)
echo.

robocopy "%ORIGEN%" "%DESTINO%" /E /NFL /NDL /NJH /NJS /NC /NS
set RC=%ERRORLEVEL%

REM robocopy: 0=nada copiado, 1=copiado OK, 2=extras, 3=copia OK + extras
REM Cualquier valor menor a 8 es exito.
if %RC% GEQ 8 (
    echo.
    echo  [ERROR] robocopy fallo con codigo %RC%
    pause
    exit /b 1
)

echo.
echo  ============================================================
echo   Copia completada en:
echo     %DESTINO%
echo  ============================================================
echo.

REM Crear acceso directo nuevo en el escritorio que apunta a la carpeta LOCAL
echo  Creando "Panel VEPs.bat" en el escritorio...
> "%ESCRITORIO%\Panel VEPs.bat" (
    echo @echo off
    echo REM Acceso directo al Panel VEPs ^(version local, fuera de OneDrive^)
    echo call "%DESTINO%\iniciar.bat"
)

echo  ✓ Acceso directo creado: %ESCRITORIO%\Panel VEPs.bat
echo.
echo  ============================================================
echo   PROXIMOS PASOS
echo  ============================================================
echo.
echo   1) Probaste que el panel arranque desde el nuevo lugar?
echo      Hace doble clic en "Panel VEPs.bat" del escritorio.
echo.
echo   2) Si todo funciona, podes BORRAR la carpeta vieja:
echo      %ORIGEN%
echo.
echo   3) En la app de Cowork, conectate a la nueva carpeta:
echo      %DESTINO%
echo.
echo  Listo. Cerra esta ventana cuando quieras.
echo.
pause
