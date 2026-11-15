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

9. **Publicá la app** (importante). Volvé a **APIs y servicios → Pantalla de consentimiento de OAuth** (o **Google Auth Platform → Público / Audience**) y en **Estado de publicación** apretá **Publicar app** (*Publish app*) y confirmá. El estado tiene que quedar en **En producción** (*In production*).
   - Para habilitar **Publicar app**, Google pide en **Desarrollo de la marca** (*Branding*) una **URL de página principal** y una **URL de política de privacidad**. Sin eso, el botón queda gris. Si todavía no las tenés, podés dejar la app en **Testing** para probar (con tu mail en **Usuarios de prueba**): funciona igual, pero cada 7 días te pide reconectar.
   - Como NotArca usa solo el permiso `drive.file` (que Google no considera sensible), **no hace falta pedir la verificación de Google**: completadas esas dos URLs, alcanza con apretar Publicar.
   - ¿Por qué? Si la app queda en **Testing** (Prueba), Google vence el permiso a los **7 días** y vas a tener que apretar **Reconectar Google** todas las semanas.
   - Aunque la publiques, al conectar Google va a seguir mostrando la pantalla **"Google no verificó esta app"**. Es normal (la app la creaste vos): ver el paso 2 de "Primer uso".

Listo con Google. Ese archivo es la "llave" de la app: no lo mandes por mail ni lo compartas.

## Primer uso

1. Abrí NotArca y entrá al panel. Vas a ver la tarjeta **Google** que dice `⚪ No conectado (usando Excel local)`.
2. Apretá **Conectar con Google**. Se abre el navegador: elegí tu cuenta. Google va a mostrar la pantalla **"Google no verificó esta app"** (es normal, la creaste vos y no hace falta verificarla): apretá **Configuración avanzada** (*Advanced*) → **Ir a NotArca (no seguro)** (*Go to NotArca (unsafe)*) y después **Continuar**/**Permitir**. Volvé a NotArca: la tarjeta dice `🟢 Conectado`.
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

- **`Falta el archivo de credenciales de Google: <ruta> – ver docs/GOOGLE_SETUP.md` al apretar Conectar:** no está el archivo `google_oauth_client.json` en la carpeta que aparece en el mensaje (`<ruta>` es la ruta completa donde NotArca lo busca, por ejemplo `C:\NotArca\DatosEstudio\google_oauth_client.json`). Repetí el paso 8 de la Parte 1 copiándolo exactamente ahí y fijate que el nombre sea exacto (sin `.json.json`).
- **Google dice "acceso bloqueado" o "no tenés acceso":** la app sigue en **Testing** y tu mail no está en **Usuarios de prueba** (paso 5). Agregalo, o mejor publicá la app (paso 9), y probá de nuevo.
- **Cada semana pide "Reconectar Google":** la app quedó en estado **Testing**; Google vence el permiso a los 7 días. Publicala (paso 9 de la Parte 1) y reconectá una última vez.
- **La tarjeta dice `🔴 Reconectar Google`:** venció o se revocó el permiso. Apretá **Reconectar Google** y repetí el paso 2 de "Primer uso". Mientras tanto NotArca sigue funcionando con la copia local.
- **Dice "Usando copia del…" (🟡):** no se pudo leer la planilla (por ejemplo, sin internet) y NotArca usa la última copia guardada. Si el problema no es de conexión, el aviso termina con `(motivo: …)` y explica qué falló. Al volver la conexión se corrige solo en la próxima corrida; los PDFs pendientes se suben con **Reintentar subidas**.
- **Una clave quedó en `No funciona`:** corregila en la planilla; la próxima corrida la reintenta sola.
