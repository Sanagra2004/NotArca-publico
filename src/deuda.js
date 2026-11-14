function extraerPeriodo(texto) {
  const valor = String(texto || '').replace(/\s+/g, ' ').trim();
  const match = valor.match(/\b(0?[1-9]|1[0-2])\s*[\/-]\s*(20\d{2})\b/);
  return match ? `${match[1].padStart(2, '0')}/${match[2]}` : null;
}

function periodosUnicos(lineas) {
  return [...new Set(
    lineas
      .map(extraerPeriodo)
      .filter(Boolean),
  )];
}

// Meses adeudados anteriores a `periodoActual` ('MM/AAAA'), sin repetir y en orden.
function periodosAdeudados(lineas, periodoActual) {
  const valor = (p) => { const [m, a] = p.split('/').map(Number); return a * 12 + m; };
  const tope = valor(periodoActual);
  return periodosUnicos(lineas)
    .filter((p) => valor(p) < tope)
    .sort((a, b) => valor(a) - valor(b));
}

function crearMensajeDeuda({ nombre, cuit, tipo, lineas }) {
  const periodos = periodosUnicos(lineas);
  const lista = periodos.length > 0
    ? periodos.map(periodo => `- Período ${periodo}`).join('\n')
    : '- Ver el detalle de obligaciones pendientes en ARCA.';

  return [
    `AVISO DE OBLIGACIONES PENDIENTES`,
    ``,
    `Cliente: ${nombre}`,
    `CUIT: ${cuit}`,
    `Tipo: ${tipo}`,
    ``,
    `El cliente tiene las siguientes obligaciones pendientes de pago:`,
    lista,
    ``,
    `Este aviso informa únicamente los períodos adeudados. No incluye intereses ni importes.`,
  ].join('\n');
}

module.exports = { crearMensajeDeuda, periodosAdeudados, extraerPeriodo };
