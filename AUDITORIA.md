# 🔍 Sistema de Auditoría de VEPs

## ¿Qué es?

El sistema de auditoría **compara automáticamente** cuáles VEPs se descargaron versus cuáles se enviaron por WhatsApp.

**Objetivo:** Garantizar que no falte ningún PDF en el envío a los clientes.

---

## ¿Cómo funciona?

### Paso 1: Descargas (ARCA)
Cuando ejecutas **"Descargar VEPs (ARCA)"**, el sistema:
1. Descarga cada VEP desde ARCA/AFIP
2. **Registra automáticamente** en `logs/audit.json`:
   - CUIT del cliente
   - Ruta del PDF
   - Fecha/hora de descarga
   - Estado: "no enviado" (vacío al inicio)

### Paso 2: Envíos (WhatsApp)
Cuando ejecutas **"Enviar VEPs por WhatsApp"**, el sistema:
1. Envía cada PDF por WhatsApp
2. **Marca automáticamente** en `logs/audit.json`:
   - Fecha/hora del envío
   - Status: "enviado" ✅

### Paso 3: Auditoría (Panel)
En la sección **"✅ Auditoría de VEPs"** ves:

| Métrica | Significado |
|---------|------------|
| **Descargados** | Total de VEPs descargados en la sesión |
| **Enviados** | Total de VEPs enviados exitosamente |
| **Pendientes** | VEPs descargados que NO se enviaron ⚠️ |

---

## Ejemplo real

**Escenario:**
- Descargas 50 VEPs → Se registran los 50
- Envías solo 48 por WhatsApp → Se marcan como enviados
- La auditoría muestra:
  - ✅ Descargados: 50
  - ✅ Enviados: 48
  - ⚠️ Pendientes: **2 VEPs** (con CUITs específicos)

### ¿Por qué faltaron 2?
Posibles razones:
1. El cliente **no tiene teléfono** registrado → aparece en "Sin teléfono"
2. El **número es inválido** → falla WhatsApp
3. Se **deshabilitó al cliente** entre descargas y envíos
4. El **proceso se interrumpió** antes de terminar

---

## Cómo usar la auditoría

### 📊 Ver el estado
1. Abre el panel en `http://localhost:3737`
2. Mira la sección **"✅ Auditoría de VEPs"**
3. Haz click en **"Actualizar auditoría"** para refrescar

### 🔄 Reintentar envíos pendientes

**Opción 1: Reenviar individual** (próximo update)
```
(Falta implementar reenvío de 1 VEP a la vez)
```

**Opción 2: Reenviar grupo (ahora mismo)**
1. En la tabla de clientes, tildá los CUITs que aparecen en "Pendientes"
2. Haz click en **"✉ Enviar VEPs por WhatsApp"**
3. Confirma
4. El sistema reenvía solo a esos clientes
5. Actualiza la auditoría → verás que bajó el número de pendientes

---

## Archivo de auditoría

Ubicación: `logs/audit.json`

Estructura:
```json
{
  "sesiones": [
    {
      "id": "desc_1724596800000_abc123",
      "tipo": "descarga",
      "fecha": "2025-05-11T15:30:00.000Z",
      "descargas": [
        {
          "cuit": "20123456789",
          "rutaPdf": "/ruta/VEP_20123456789.pdf",
          "descargada": "2025-05-11T15:30:45.123Z",
          "enviada": "2025-05-11T15:35:12.456Z"    // null si no se envió
        },
        {
          "cuit": "20987654321",
          "rutaPdf": "/ruta/VEP_20987654321.pdf",
          "descargada": "2025-05-11T15:31:00.000Z",
          "enviada": null   // ← PENDIENTE
        }
      ],
      "completada": true,
      "resumen": {
        "total": 2,
        "exitosos": 2,
        "errores": 0
      }
    }
  ]
}
```

---

## Limpieza automática

Cada vez que inicia el panel:
- Elimina registros de auditoría **más antiguos de 30 días**
- Mantiene los recientes para auditoría

Para cambiar: edita `src/audit.js` línea `limpiarAuditAntigua(30)` → cambia 30 por los días que quieras retener.

---

## Casos de uso

### 📋 Reporte mensual
1. Abre `logs/audit.json`
2. Busca la sesión del mes
3. Suma todos los "enviados" vs "descargados"
4. Compartir con tu contador si hay discrepancias

### 🚨 Investigar por qué faltó uno
1. Mira la auditoría → encuentra el CUIT pendiente
2. Busca en la tabla de clientes:
   - ¿Tiene teléfono?
   - ¿Está habilitado?
   - ¿Número válido en WhatsApp?
3. Corrige y reenvía

### ✅ Validar antes de cierre de mes
1. Ejecuta descarga y envío completo
2. Espera a que terminen
3. Abre auditoría
4. Si "Pendientes" = 0 → ¡listo! Todos se enviaron
5. Si hay pendientes → reintentar o documentar por qué

---

## Nota para el estudio contable

Esta auditoría es **tu comprobante** de que los VEPs se mandaron:
- No confíes solo en que "no hay errores" en los logs
- Verifica el número final: **Descargados = Enviados**
- Si no coincide, hay clientes que no recibieron su VEP
- Documen­ta cualquier excepción (número inválido, cliente deshabilitado, etc.)

---

## 🚨 Notificación automática de pendientes

**NUEVA:** Cuando termina un envío por WhatsApp, el sistema **automáticamente**:
1. Analiza si quedaron VEPs sin enviar
2. Si hay pendientes → aparece un **banner rojo** en la parte superior
3. Muestra exactamente cuáles CUITs faltaron
4. Se cierra automáticamente en 15 segundos (o haces click en ✕)

**Ejemplo:**
```
⚠️ VEPs pendientes de envío
2 VEP(s) descargado(s) pero no enviado(s). CUITs: 20123456789, 20987654321
```

El estudio así **sabe inmediatamente** si algo no se envió, sin tener que buscar en logs.

---

## 📊 Dashboard histórico por cliente

**NUEVA:** Nueva sección que muestra el estado de **cada cliente**:

### Vista de tarjetas
- **CUIT** → número del cliente
- **Estado** → ✅ Completo | ⚠️ Pendiente | ⊘ Sin historial
- **Estadísticas** → cuántos se descargaron y cuántos se enviaron
- **Última descarga** → fecha exacta

### Click en un cliente
Abre un modal que muestra:
- 📥 **Descarga:** fecha y hora exacta
- ✅ **Envío:** fecha y hora exacta (o "Pendiente" si no se envió)
- Histórico completo (si se descargó múltiples veces)

### Buscar por CUIT
- Campo de búsqueda arriba de las tarjetas
- Filtra mientras escribes
- Útil si tienes 100+ clientes

**Ejemplo:**
```
┌──────────────────────┐
│ 20123456789          │
│ ✅ Completo          │
│ Descargas: 1 | Enviados: 1 │
│ Última: 11/05 15:30  │
└──────────────────────┘
```

---

## Workflow completo recomendado para el estudio

### Cada vez que haces un envío:

1. **Ejecuta flujo completo** (o descarga + envío separado)
2. **Espera a que termine** → Si quedan pendientes, aparece el banner rojo automático
3. **Mira el banner:**
   - ✅ Si dice "0 pendientes" (o no aparece) → PERFECTO, todos se enviaron
   - ⚠️ Si aparece con CUITs → Hay clientes sin recibir VEP
4. **Investiga** (si hay pendientes):
   - Abre "📊 Historial por cliente"
   - Busca el CUIT pendiente
   - Haz click para ver detalles
   - Pregunta por qué no se envió (número inválido, deshabilitado, etc.)
5. **Reintenta:**
   - Corrige el problema (teléfono, cliente, etc.)
   - Tilda ese cliente en la tabla de clientes
   - Click en "✉ Enviar VEPs por WhatsApp" nuevamente

---

## Archivo audit.json

Se actualiza automáticamente:
- Cada descarga exitosa → suma 1 a `totalDescargas`
- Cada envío exitoso → suma 1 a `totalEnviados` y setea `enviada` con timestamp

```json
{
  "cuit": "20123456789",
  "descargada": "2025-05-11T15:30:45.123Z",
  "enviada": "2025-05-11T15:35:12.456Z"    // null = pendiente
}
```

---

## Próximas mejoras opcionales

- [ ] Reenvío individual de VEPs desde el modal
- [ ] Exportar reporte de auditoría a Excel
- [ ] Gráfico de tendencias (descargas vs envíos por día)
- [ ] Email automático si quedan pendientes
