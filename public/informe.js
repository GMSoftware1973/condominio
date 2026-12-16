// Informe mensual en PDF (A4), armado en el teléfono/computadora con jsPDF a partir de los datos
// guardados al publicar (el "snapshot"): así todos descargan exactamente el mismo informe.
const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
const AUTOTABLE = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js';
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const mesLargo = m => (m && m.length >= 7) ? MESES[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : '';
const fmt = n => Number(n || 0).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fFecha = d => d ? d.split('-').reverse().join('/') : '';

function cargarScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar el generador de PDF (¿sin internet?)')); document.head.appendChild(s); });
}
async function jsPDF() {
  if (!window.jspdf?.jsPDF) await cargarScript(JSPDF);
  const J = window.jspdf.jsPDF;
  if (!J.API.autoTable) await cargarScript(AUTOTABLE);
  return J;
}

// Texto del pie según el estado de la conciliación al publicar
export function textoBanco(b) {
  if (!b) return 'Sin extracto verificado para este mes.';
  if (b.conciliado) return `Saldo conciliado con el extracto del banco al ${fFecha(b.fecha)}.`;
  if (b.diferencia === 0) return `Saldo coincidente al ${fFecha(b.fecha)} · Operaciones sin verificar.`;
  return `Extracto al ${fFecha(b.fecha)} · Diferencias pendientes de conciliar.`;
}

const VERDE = [31, 95, 74], GRIS = [107, 118, 114], ROJO = [192, 57, 43], LINEA = [223, 229, 226];

export async function pdfInforme(D) {
  const J = await jsPDF();
  const doc = new J({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14, AN = W - 2 * M;
  let y = 0;

  // ----- encabezado -----
  doc.setFillColor(...VERDE); doc.rect(0, 0, W, 28, 'F');
  doc.setTextColor(255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16);
  doc.text(String(D.nombre || 'Condominio'), M, 12);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(12);
  doc.text((D.avance ? 'Avance de ' : 'Informe de ') + mesLargo(D.mes) + (D.version ? ' · v' + D.version : ''), M, 20);
  doc.setFontSize(9); doc.text('Fecha de emisión: ' + fFecha(D.emitido), W - M, 20, { align: 'right' });
  y = 35;

  // ----- recuadros de resumen -----
  const cajas = [['Saldo inicial', D.saldoInicial], ['Ingresos', D.ingresos.total], ['Gastos', D.gastos.total], ['Saldo final', D.saldoFinal]];
  const g = 4, cw = (AN - 3 * g) / 4;
  cajas.forEach(([t, v], i) => {
    const x = M + i * (cw + g), fin = i === 3;
    doc.setDrawColor(...(fin ? VERDE : LINEA)); doc.setFillColor(...(fin ? [230, 241, 236] : [248, 250, 249]));
    doc.roundedRect(x, y, cw, 19, 2, 2, 'FD');
    doc.setTextColor(...GRIS); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.text(t, x + 3, y + 6);
    doc.setTextColor(...(v < 0 ? ROJO : fin ? VERDE : [29, 36, 34])); doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text(fmt(v) + ' Bs', x + 3, y + 14);
  });
  y += 26;

  const titulo = t => {
    if (y > 265) { doc.addPage(); y = 18; }
    doc.setTextColor(...VERDE); doc.setFont('helvetica', 'bold'); doc.setFontSize(11.5); doc.text(t, M, y); y += 2;
  };
  const base = {
    margin: { left: M, right: M, bottom: 18 }, theme: 'grid', showFoot: 'lastPage',
    styles: { font: 'helvetica', fontSize: 8.8, cellPadding: 1.6, lineColor: LINEA, lineWidth: 0.2, textColor: [29, 36, 34] },
    headStyles: { fillColor: VERDE, textColor: 255, fontStyle: 'bold' },
    footStyles: { fillColor: [238, 241, 240], textColor: [29, 36, 34], fontStyle: 'bold' }
  };
  const tabla = opts => { doc.autoTable({ ...base, ...opts, startY: y + 1 }); y = doc.lastAutoTable.finalY + 8; };
  const der = { halign: 'right' };

  // ----- ingresos -----
  titulo('Ingresos del mes');
  tabla({
    head: [['Concepto', 'Monto Bs']],
    body: [['Expensas', fmt(D.ingresos.expensas)], ['Cuotas extraordinarias', fmt(D.ingresos.extras)], [D.v >= 2 ? 'Anticipos y otros' : 'Otros', fmt(D.ingresos.otros)]],
    foot: [['Total ingresos', fmt(D.ingresos.total)]],
    columnStyles: { 1: { ...der, cellWidth: 40 } }, footStyles: { ...base.footStyles, halign: 'left' },
    didParseCell: h => { if (h.column.index === 1) h.cell.styles.halign = 'right'; }
  });

  // ----- gastos por categoría (con barras) -----
  titulo('Gastos por categoría');
  const cats = D.gastos.cats || [];
  const maxP = Math.max(1, ...cats.map(c => c.pct));
  tabla({
    head: [['Categoría', 'Monto Bs', '%', '']],
    body: cats.length ? cats.map(c => [c.cat, fmt(c.monto), fmt(c.pct) + '%', '']) : [['Sin gastos en el mes', '', '', '']],
    foot: [['Total gastos', fmt(D.gastos.total), cats.length ? '100%' : '', '']],
    columnStyles: { 1: { ...der, cellWidth: 30 }, 2: { ...der, cellWidth: 18 }, 3: { cellWidth: 62 } },
    didParseCell: h => { if (h.section !== 'body' && (h.column.index === 1 || h.column.index === 2)) h.cell.styles.halign = 'right'; },
    didDrawCell: h => {
      if (h.section !== 'body' || h.column.index !== 3 || !cats[h.row.index]) return;
      const w = (h.cell.width - 4) * cats[h.row.index].pct / maxP;
      doc.setFillColor(46, 125, 99); doc.rect(h.cell.x + 2, h.cell.y + 1.6, Math.max(0.6, w), h.cell.height - 3.2, 'F');
    }
  });

  // ----- estado por casa -----
  const casas = D.casas || [];
  // Reservar el título, el encabezado, las casas y el total como un bloque.
  const estilosCasas = { ...base.styles, cellPadding: { top: 1, bottom: 1, left: 1.6, right: 1.6 } };
  const altoFila = doc.getLineHeightFactor() * estilosCasas.fontSize / doc.internal.scaleFactor + 2;
  if (y + 3 + (casas.length + 2) * altoFila > 297 - base.margin.bottom) {
    doc.addPage(); y = 18;
  }
  titulo(D.avance ? 'Estado de cuenta por casa a la fecha de emisión' : 'Estado de cuenta por casa al cierre del mes');
  const rojo = r => r.total > 0.004;
  tabla({
    styles: estilosCasas, pageBreak: 'avoid',
    head: [['Casa', 'Meses adeudados', 'Deuda expensas', 'Cuotas extra pendientes', 'Total Bs']],
    body: casas.map(r => [r.id, r.meses ? String(r.meses) : '-', fmt(r.deudaExp), fmt(r.deudaExtra), r.total < -0.004 ? 'A favor ' + fmt(-r.total) : fmt(Math.max(0, r.total))]),
    foot: [['Total', '', fmt(D.totCasas.deudaExp), fmt(D.totCasas.deudaExtra), fmt(D.totCasas.total)]],
    columnStyles: { 1: { halign: 'center' }, 2: der, 3: der, 4: der },
    didParseCell: h => {
      if (h.section !== 'body') { if (h.column.index >= 2) h.cell.styles.halign = 'right'; if (h.column.index === 1) h.cell.styles.halign = 'center'; return; }
      const r = casas[h.row.index];
      if (r && rojo(r)) { h.cell.styles.textColor = ROJO; if (h.column.index === 0 || h.column.index === 4) h.cell.styles.fontStyle = 'bold'; }
    }
  });

  // ----- detalle de gastos -----
  titulo('Detalle de gastos');
  const det = D.gastos.detalle || [];
  tabla({
    head: [['Fecha', 'Concepto', 'Monto Bs']],
    body: det.length ? det.map(e => [fFecha(e.fecha), e.cat + (e.detalle ? ' – ' + e.detalle : ''), fmt(e.monto)]) : [['', 'Sin gastos en el mes', '']],
    foot: [['', 'Total', fmt(D.gastos.total)]],
    columnStyles: { 0: { cellWidth: 22 }, 2: { ...der, cellWidth: 30 } },
    didParseCell: h => { if (h.section !== 'body' && h.column.index === 2) h.cell.styles.halign = 'right'; }
  });

  // ----- pie en cada página -----
  const n = doc.getNumberOfPages(), pie = textoBanco(D.banco);
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setDrawColor(...LINEA); doc.line(M, 284, W - M, 284);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRIS);
    doc.text(pie, M, 289);
    doc.text(`Página ${i} de ${n}`, W - M, 289, { align: 'right' });
  }
  return doc;
}

export const nombreArchivo = D => `Informe_${mesLargo(D.mes).replace(' ', '_')}${D.version ? '_v' + D.version : ''}.pdf`;
