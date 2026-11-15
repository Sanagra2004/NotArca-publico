// src/arcaLogin.js
// Decide si el mensaje de error del login de ARCA indica una clave equivocada.
// Lógica pura: no requiere ./config.

const MENCIONA_CLAVE = /clave|contraseña|incorrect/i;
// Bloqueos o servicio caído: no hay que marcar la clave como "No funciona".
const ERROR_TEMPORAL_O_BLOQUEO = /bloquead|no disponible|intente (nuevamente )?m[aá]s tarde|temporalmente/i;

function esClaveEquivocada(errorMsg) {
  const texto = String(errorMsg ?? '');
  return MENCIONA_CLAVE.test(texto) && !ERROR_TEMPORAL_O_BLOQUEO.test(texto);
}

module.exports = { esClaveEquivocada };
