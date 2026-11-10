# Configurar Google Sheets y Drive en NotArca

Esta guía se hace **una sola vez** y lleva unos 15 minutos. No hace falta saber programar: son clics en páginas de Google. Con esto, NotArca guarda tus clientes en una planilla de Google Sheets (para que puedas editarla desde el celular) y sube los PDFs a tu Google Drive.

> Necesitás una cuenta de Google (Gmail). Usá siempre la misma cuenta en todos los pasos.

## Parte 1: Crear las credenciales en Google

1. Entrá a <https://console.cloud.google.com> con tu cuenta de Google. Si te pide aceptar términos, aceptá.
2. Arriba a la izquierda, al lado del logo de Google Cloud, hay un selector de proyectos. Tocalo y elegí **Proyecto nuevo**. Ponele de nombre `NotArca` y apretá **Crear**. Esperá unos segundos y asegurate de que `NotArca` quede seleccionado en el selector.
3. En el buscador de arriba escribí **Google Drive API**, entrá al resultado y apretá **Habilitar**.
4. Volvé a buscar, ahora **Google Sheets API**, entrá y apretá **Habilitar**.
5. En el menú de la izquierda andá a **APIs y servicios → Pantalla de consentimiento de OAuth** (a veces aparece como "Google Auth Platform"). Si te pregunta el tipo de usuario, elegí **Externo**.
   - Nombre de la app: `NotArca`. Mail de asistencia y mail de contacto: tu mail.
   - Dejá la app en estado **Testing** (Prueba). No hace falta publicarla.
   - En **Usuarios de prueba** (Test users) agregá **tu propio mail** (el mismo con el que vas a usar NotArca). Si vas a usar la cuenta de otra persona del estudio, agregá también ese mail.
   - En **Permisos / Scopes** agregá este: `https://www.googleapis.com/auth/drive.file` (aparece como "Ver, editar, crear y borrar solo los archivos de Google Drive que uses con esta app").
   - Guardá y continuá hasta el final.
6. En el menú de la izquierda andá a **Credenciales** → **Crear credenciales** → **ID de cliente de OAuth**.
   - Tipo de aplicación: **App de escritorio** (*Desktop app*). Es importante que sea esta y no "Aplicación web".
   - Nombre: `NotArca`. Apretá **Crear**.
7. Aparece una ventana con el ID de cliente. Apretá **Descargar JSON**. Se baja un archivo con un nombre largo, parecido a `client_secret_1234-abcd.json`.
8. Copiá ese archivo a la carpeta de datos de NotArca y **renombralo** exactamente así:

   ```
   C:\NotArca\DatosEstudio\google_oauth_client.json
   ```

   Si cambiaste la carpeta de datos con la variable de entorno `NOTARCA_DATA_DIR`, guardalo en esa carpeta en lugar de la de arriba (con el mismo nombre de archivo).

Listo con Google. Ese archivo es la "llave" de la app: no lo mandes por mail ni lo compartas.

## Primer uso

1. Abrí NotArca y entrá al panel. Vas a ver la tarjeta **Google** que dice `⚪ No conectado (usando Excel local)`.
2. Apretá **Conectar con Google**. Se abre el navegador: elegí tu cuenta. Google va a avisar que la app "no está verificada" (es normal, la creaste vos): apretá **Configuración avanzada** → **Ir a NotArca (no seguro)** y después **Continuar**/**Permitir**. Volvé a NotArca: la tarjeta dice `🟢 Conectado`.
3. Si ya tenías clientes en Excel, apretá **Migrar mi Excel a Google Sheets**. Hacelo desde el equipo que tenga el Excel **más actualizado**: NotArca no fusiona Excels de distintos equipos. Tus Excel originales no se borran, se renombran a `*_migrado.xlsx`.
4. Desde ese momento los clientes se leen de la planilla **NotArca – Clientes** (link "Abrir planilla" en la tarjeta) y los PDFs se suben a Drive en `NotArca/AAAA-MM/...`.
5. En una segunda computadora, solo hace falta repetir el paso 8 de la Parte 1 (copiar el JSON) y apretar **Conectar con Google**: encuentra la misma planilla sola. **No uses Migrar en la segunda computadora.**

**Regla de uso:** corré NotArca desde **un equipo a la vez**.

## Checklist de aceptación

Probalo así, con tu cuenta real:

1. PC: Conectar con Google → Migrar mi Excel → aparece "NotArca – Clientes" en Drive.
2. Notebook: Conectar con Google → encuentra la misma planilla sola.
3. Cambiar una clave en Sheets desde el celular → correr en la notebook → usa la clave nueva. **(criterio de éxito principal)**
4. Corrida real de 2 o 3 clientes → los PDFs aparecen en `NotArca/AAAA-MM/Monotributo/` y Estado clave queda en `OK`.
5. Poner una clave incorrecta → queda `No funciona` en rojo → corregirla → la siguiente corrida la reintenta y queda `OK`.
6. Sin wifi → la corrida usa la copia con el aviso; al volver la conexión, "Reintentar subidas" sube los pendientes.

## Problemas comunes

- **"Falta el archivo de credenciales" al apretar Conectar:** no está el archivo `google_oauth_client.json` en la carpeta de datos. Repetí el paso 8 de la Parte 1 y fijate que el nombre sea exacto (sin `.json.json`).
- **Google dice "acceso bloqueado" o "no tenés acceso":** tu mail no está en **Usuarios de prueba** (paso 5). Agregalo y probá de nuevo.
- **La tarjeta dice `🔴 Reconectar Google`:** venció o se revocó el permiso. Apretá **Reconectar Google** y repetí el paso 2 de "Primer uso". Mientras tanto NotArca sigue funcionando con la copia local.
- **Dice "Usando copia del…" (🟡):** no se pudo leer la planilla (por ejemplo, sin internet) y NotArca usa la última copia guardada. Al volver la conexión se corrige solo en la próxima corrida; los PDFs pendientes se suben con **Reintentar subidas**.
- **Una clave quedó en `No funciona`:** corregila en la planilla; la próxima corrida la reintenta sola.
