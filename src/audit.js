// src/audit.js
// Sistema de auditoría persistente para validar descargas vs envíos de VEPs

const fs = require('fs');
const path = require('path');
const { CARPETA_LOGS } = require('./config');

// Archivo de auditoría JSON
const AUDIT_FILE = path.join(CARPETA_LOGS, 'audit.json');

/**
 * Carga el archivo de auditoría actual (o crea uno vacío si no existe)
 */
function cargarAudit() {
  if (!fs.existsSync(AUDIT_FILE)) {
    return { sesiones: [] };
  }
  try {
    const contenido = fs.readFileSync(AUDIT_FILE, 'utf-8');
    return JSON.parse(contenido);
  } catch (e) {
    console.warn(`Advertencia: no pude parsear ${AUDIT_FILE}, usando vacío`, e.message);
    return { sesiones: [] };
  }
}

/**
 * Guarda el archivo de auditoría
 */
function guardarAudit(datos) {
  try {
    fs.writeFileSync(AUDIT_FILE, JSON.stringify(datos, null, 2), 'utf-8');
  } catch (e) {
    console.error(`Error al guardar auditoría: ${e.message}`);
  }
}

/**
 * Registra el inicio de una sesión de descarga de VEPs
 * Retorna el ID de sesión para usar en registros posteriores
 */
function iniciarSesionDescarga() {
  const sesionId = `desc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const audit = cargarAudit();

  audit.sesiones.push({
    id: sesionId,
    tipo: 'descarga',
    fecha: new Date().toISOString(),
    descargas: [],
    resumen: null,
    completada: false,
  });

  guardarAudit(audit);
  return sesionId;
}

/**
 * Registra una descarga exitosa de VEP
 */
function registrarDescargaExitosa(sesionId, cuit, rutaPdf) {
  const audit = cargarAudit();
  const sesion = audit.sesiones.find(s => s.id === sesionId);

  if (!sesion) {
    console.warn(`Sesión ${sesionId} no encontrada para registrar descarga`);
    return;
  }

  sesion.descargas.push({
    cuit: String(cuit).trim(),
    rutaPdf,
    descargada: new Date().toISOString(),
    enviada: null,
  });

  guardarAudit(audit);
}

/**
 * Marca una sesión de descarga como completada con su resumen
 */
function cerrarSesionDescarga(sesionId, resumen) {
  const audit = cargarAudit();
  const sesion = audit.sesiones.find(s => s.id === sesionId);

  if (sesion) {
    sesion.completada = true;
    sesion.resumen = resumen;
  }

  guardarAudit(audit);
}

/**
 * Registra el envío exitoso de un VEP a un cliente
 * Busca la descarga correspondiente y marca como enviada
 */
function registrarEnvioExitoso(cuit, rutaPdf = null) {
  const audit = cargarAudit();
  const cuitNorm = String(cuit).trim();
  // Con rutaPdf se marca esa descarga puntual (un cliente puede tener VEPs atrasados además del mes).
  const coincide = (d) => d.cuit === cuitNorm && (!rutaPdf || !d.rutaPdf || d.rutaPdf === rutaPdf);

  // Buscar la descarga mas reciente de este CUIT
  for (let i = audit.sesiones.length - 1; i >= 0; i--) {
    const sesion = audit.sesiones[i];
    if (sesion.tipo !== 'descarga') continue;

    const descarga = sesion.descargas.find(d => coincide(d) && !d.enviada);
    if (descarga) {
      descarga.enviada = new Date().toISOString();
      guardarAudit(audit);
      return;
    }
  }

  console.warn(`No encontré descarga reciente para CUIT ${cuitNorm} al registrar envío`);
}

/**
 * Obtiene un reporte de discrepancias:
 * - VEPs descargados pero no enviados
 * - VEPs con problemas
 */
function generarReporteAudit() {
  const audit = cargarAudit();

  const descargados = [];
  const enviados = [];
  const noEnviados = [];

  // Recorrer todas las sesiones de descarga completadas recientemente
  for (const sesion of audit.sesiones) {
    if (sesion.tipo !== 'descarga' || !sesion.completada) continue;

    for (const desc of sesion.descargas) {
      descargados.push({
        cuit: desc.cuit,
        descargada: desc.descargada,
        enviada: desc.enviada,
        sesion: sesion.id,
      });

      if (desc.enviada) {
        enviados.push(desc.cuit);
      } else {
        noEnviados.push({
          cuit: desc.cuit,
          rutaPdf: desc.rutaPdf,
          descargada: desc.descargada,
          sesion: sesion.id,
        });
      }
    }
  }

  return {
    totalDescargados: descargados.length,
    totalEnviados: enviados.length,
    totalNoEnviados: noEnviados.length,
    descargados,
    noEnviados,
    generado: new Date().toISOString(),
  };
}

/**
 * Limpia registros antiguos (mas de 30 dias) para no acumular demasiados datos
 */
function limpiarAuditAntigua(diasRetener = 30) {
  const audit = cargarAudit();
  const ahora = Date.now();
  const limiteMs = diasRetener * 24 * 60 * 60 * 1000;

  const sesionesNuevas = audit.sesiones.filter(s => {
    const fecha = new Date(s.fecha).getTime();
    return (ahora - fecha) < limiteMs;
  });

  const eliminadas = audit.sesiones.length - sesionesNuevas.length;
  if (eliminadas > 0) {
    audit.sesiones = sesionesNuevas;
    guardarAudit(audit);
    console.log(`  Limpieza de auditoría: ${eliminadas} sesiones antiguas eliminadas`);
  }
}

/**
 * Obtiene el historial completo de un cliente específico
 */
function obtenerHistorialCliente(cuit) {
  const audit = cargarAudit();
  const cuitNorm = String(cuit).trim();
  const eventos = [];

  // Recorrer todas las sesiones y buscar eventos de este CUIT
  for (const sesion of audit.sesiones) {
    if (sesion.tipo !== 'descarga') continue;

    for (const desc of sesion.descargas) {
      if (desc.cuit === cuitNorm) {
        eventos.push({
          cuit: desc.cuit,
          descargada: desc.descargada,
          enviada: desc.enviada,
          rutaPdf: desc.rutaPdf,
          sesion: sesion.id,
        });
      }
    }
  }

  // Ordenar por fecha descendente (más reciente primero)
  eventos.sort((a, b) => new Date(b.descargada).getTime() - new Date(a.descargada).getTime());

  return eventos;
}

/**
 * Obtiene estadísticas detalladas para todos los clientes
 */
function obtenerEstadisticasClientes() {
  const audit = cargarAudit();
  const clientes = {};

  // Agrupar por CUIT y contar descargas/envíos
  for (const sesion of audit.sesiones) {
    if (sesion.tipo !== 'descarga') continue;

    for (const desc of sesion.descargas) {
      const cuit = desc.cuit;
      if (!clientes[cuit]) {
        clientes[cuit] = {
          cuit,
          totalDescargas: 0,
          totalEnviados: 0,
          ultimaDescarga: null,
          ultimoEnvio: null,
          evento_mas_reciente: null,
        };
      }

      clientes[cuit].totalDescargas++;
      if (desc.enviada) {
        clientes[cuit].totalEnviados++;
      }

      if (!clientes[cuit].ultimaDescarga || new Date(desc.descargada) > new Date(clientes[cuit].ultimaDescarga)) {
        clientes[cuit].ultimaDescarga = desc.descargada;
      }

      if (desc.enviada && (!clientes[cuit].ultimoEnvio || new Date(desc.enviada) > new Date(clientes[cuit].ultimoEnvio))) {
        clientes[cuit].ultimoEnvio = desc.enviada;
      }

      // Determinar estado más reciente
      if (!clientes[cuit].evento_mas_reciente || new Date(desc.descargada) > new Date(clientes[cuit].evento_mas_reciente.fecha)) {
        clientes[cuit].evento_mas_reciente = {
          fecha: desc.descargada,
          tipo: 'descarga',
          enviada: desc.enviada,
        };
      }
    }
  }

  // Convertir a array y agregar estado
  return Object.values(clientes).map(c => ({
    ...c,
    estado: c.totalDescargas === 0 ? 'sin-historial' : (c.totalEnviados < c.totalDescargas ? 'pendiente' : 'completo'),
    pendiente_desde: c.ultimaDescarga && !c.ultimoEnvio ? c.ultimaDescarga : null,
  }));
}

module.exports = {
  iniciarSesionDescarga,
  registrarDescargaExitosa,
  cerrarSesionDescarga,
  registrarEnvioExitoso,
  generarReporteAudit,
  limpiarAuditAntigua,
  obtenerHistorialCliente,
  obtenerEstadisticasClientes,
};
