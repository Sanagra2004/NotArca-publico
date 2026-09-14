# 🔍 Guía de Autónomos

## ¿Qué es?

Descarga automática de Volantes de Pago (VEPs) para contribuyentes **Autónomos** desde ARCA/AFIP.

**Diferencia con Monotributistas:**
- Accede a "Cuenta Corriente de Contribuyentes" en lugar de "Monotributo"
- Selecciona **SOLO** la primera obligación de "AUTONOMO - OBLIGACIONES"
- Guarda en carpeta separada: `autonomos_descargados/`
- Flujo similar pero específico para autónomos

---

## 🔄 Flujo paso a paso

### 1. Login en ARCA
- Entra al portal ARCA/AFIP
- Login con CUIT y Clave Fiscal

### 2. Cuenta Corriente (vs. Monotributo)
- Click en **"Cuenta Corriente de Contribuyentes"** (abre en nueva pestaña)
- Puede aparecer un selector de CUIT → selecciona el correcto
- Si no aparece, continúa directamente

### 3. Cálculo de Deuda
- Apreta **"Cálculo de Deuda"** (igual que monotributistas)
- Espera a que cargue

### 4. Volante de Pago
- Baja en la página
- Apreta **"Volante de Pago"** (distinto a monotributistas)

### 5. AUTONOMO - OBLIGACIONES (PUNTO CLAVE)
En lugar de seleccionar "Monotributo":
- Busca la sección **"AUTONOMO - OBLIGACIONES"**
- **SELECCIONA SOLO EL PRIMERO**
- Si hay múltiples (ej: 05/2026, 04/2026, 03/2026):
  - ✅ Tildá el primero (05/2026)
  - ❌ NO tildas los demás
- Si no hay nada adeudado → sistema cierra automáticamente

### 6. Generar VEP/QR
- Apreta **"GENERAR VEP O QR"**
- Se abre pantalla de pagos

### 7. Método de Pago
- Selecciona el método según el cliente (QR, Transferencia, etc.)
- El sistema guarda como PDF

---

## 📂 Carpetas

```
proyecto_veps_js/
├── veps_descargados/         ← MONOTRIBUTISTAS
├── autonomos_descargados/    ← AUTÓNOMOS ← NUEVO
└── logs/
    └── audit.json            ← Auditoría (igual para ambos)
```

**IMPORTANTE:** Se guardan separados para no mezclar.

---

## 🎯 Usando el Panel

### Descargar Autónomos

1. Abre http://localhost:3737
2. Carga lista de clientes (botón "Cargar lista")
3. Tilda los autónomos que querés procesar
4. Click en **"▶ Descargar Autónomos (CCMA)"**
5. El sistema abre las pestañas automáticamente

**Ejemplo de log:**
```
Procesando: PÉREZ, JUAN | CUIT: 27-12345678-9
[1/6] Login en ARCA...
[2/6] Abriendo "Cuenta Corriente de Contribuyentes"...
[3/6] Verificando selector de CUIT...
[4/6] Cálculo de deuda...
[5/6] Buscando "Volante de Pago"...
[6/6] Buscando sección AUTONOMO - OBLIGACIONES...
[6/6] Seleccionando SOLO el primero...
[6/6] Generando VEP/QR...
[6/6] Método: PagoMisCuentas
OK PDF: /ruta/AUTONOMO_27123456789.pdf
```

### Enviar Autónomos por WhatsApp

1. Después de descargar, click en **"✉ Enviar Autónomos por WhatsApp"**
2. Abre WhatsApp Web
3. Envía cada PDF con el mensaje configurado

### Flujo Completo (Descargar + Enviar)

Click en **"⚡ Flujo completo Autónomos"** → todo automático

---

## 🚨 Notificaciones

### Si quedan pendientes de envío
Aparece banner rojo:
```
⚠️ VEPs pendientes de envío
2 VEP(s) descargado(s)... CUITs: 27123456789, 20987654321
```

### Qué hacer
1. Mira el "📊 Historial por cliente"
2. Busca el CUIT problemático
3. Investiga por qué no se envió:
   - ¿Número de teléfono inválido?
   - ¿Cliente sin teléfono?
   - ¿Proceso interrumpido?
4. Corrige y reintenta

---

## 📊 Dashboard Histórico

Nueva sección muestra estado de cada cliente:

```
┌─────────────────────────┐
│ 27123456789             │
│ ✅ Completo             │
│ Descargas: 1 | Enviados: 1 │
│ Última: 11/05 15:30     │
└─────────────────────────┘
```

Click en una tarjeta → detalle completo de cuándo se descargó y envió

---

## ⚠️ Errores comunes

### "Sin deuda"
- Cliente no tiene obligaciones adeudadas
- Sistema informará: "Sin deuda"
- No genera VEP (es correcto)

### "No se encontró AUTONOMO - OBLIGACIONES"
- Posible monotributista, no autónomo
- Verificar datos del cliente
- Usar flujo de Monotributistas en su lugar

### "Selector de CUIT no funcionó"
- A veces AFIP hace cambios en selectores
- Sistema tiene fallback automático
- Si sigue fallando, revisar en browser manualmente

---

## 🔐 Auditoría de Autónomos

La auditoría registra:
- ✅ Cuántos autónomos se descargaron
- ✅ Cuántos se enviaron
- ⚠️ Cuáles faltaron

Ubicación: `logs/audit.json`

Ejemplo:
```json
{
  "cuit": "27123456789",
  "descargada": "2025-05-11T15:30:45.123Z",
  "enviada": "2025-05-11T15:35:12.456Z"  // null = pendiente
}
```

---

## 📝 Para el estudio contable

Cada mes:
1. ✅ Ejecuta "Flujo completo Autónomos" (si hay clientes autónomos)
2. ⚠️ Si aparece banner rojo → hay pendientes
3. 📊 Abre historial y verifica estados
4. 📋 Documento de auditoría (`logs/audit.json`) es tu comprobante de envíos

**Validación:**
- Descargados = Enviados → ✅ Listo
- Descargados > Enviados → ⚠️ Investigar por qué faltaron

---

## 🎬 Próximas mejoras

- [ ] Selección automática del método de pago por cliente
- [ ] Consolidado mensual: Monotributistas + Autónomos
- [ ] Exportar auditoría a Excel
- [ ] Dashboard combinado (ambos tipos)
