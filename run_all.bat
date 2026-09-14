@echo off
echo ====================================================
echo INICIANDO PROCESO AUTOMATICO - DESCARGA Y ENVIO
echo ====================================================
echo.

echo Paso 1: Descargando VEPs y Autonomos...
call npm run veps
if %errorlevel% neq 0 (
    echo.
    echo ❌ Hubo un error en la descarga de VEPs.
    pause
    exit /b %errorlevel%
)
echo ✅ Descarga completada.
echo.

echo Paso 2: Enviando PDFs por WhatsApp...
call npm run whatsapp
if %errorlevel% neq 0 (
    echo.
    echo ❌ Hubo un error en el envio por WhatsApp.
    pause
    exit /b %errorlevel%
)
echo ✅ Envios completados.
echo.

echo ====================================================
echo PROCESO FINALIZADO CON EXITO
echo ====================================================
pause
