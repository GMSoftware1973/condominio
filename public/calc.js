// Cálculos puros (sin Firebase) — deuda por casa, saldo teórico, fechas.
const p2 = n => String(n).padStart(2, '0');
export const hoy = () => { const d = new Date(); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); };
export const mesActual = () => hoy().slice(0, 7);
export function addMes(m, k) {
  let [y, mo] = m.split('-').map(Number);
  mo += k; y += Math.floor((mo - 1) / 12); mo = ((mo - 1) % 12 + 12) % 12 + 1;
  return y + '-' + p2(mo);
}
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const mesNom = m => (m && m.length >= 7) ? MESES[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : '';
export const fmt = n => Number(n || 0).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fFecha = d => d ? d.split('-').reverse().join('/') : '';
export const r2 = n => Math.round((+n || 0) * 100) / 100;

// Expensa vigente para un mes 'YYYY-MM'
export function expensaDe(cfg, m) {
  let v = 0;
  const lista = [...(cfg.expensas || [])].sort((a, b) => a.desde < b.desde ? -1 : 1);
  for (const e of lista) if (e.desde && e.desde <= m) v = +e.monto || 0;
  return v;
}

export const aprobados = comps => comps.filter(c => c.estado === 'aprobado' || c.estado === 'conciliado');
export const suma = (arr, k = 'monto') => r2(arr.reduce((s, x) => s + (+x[k] || 0), 0));

// Cuenta corriente de una casa. Los pagos se aplican a los cargos más viejos primero.
export function cuenta(cfg, casa, comps, hastaMes = mesActual()) {
  const cargos = [];
  const di = +casa.deudaInicial || 0;
  if (di > 0) cargos.push({ mes: '0000-00', concepto: 'Deuda al inicio', monto: di, tipo: 'inicial' });
  if (cfg.inicioMes) {
    for (let m = cfg.inicioMes; m <= hastaMes; m = addMes(m, 1)) {
      const v = expensaDe(cfg, m);
      if (v > 0) cargos.push({ mes: m, concepto: 'Expensa ' + mesNom(m), monto: v, tipo: 'expensa' });
    }
    for (const x of cfg.extras || []) {
      if (x.mes && x.mes >= cfg.inicioMes && x.mes <= hastaMes && +x.monto > 0)
        cargos.push({ mes: x.mes, concepto: x.detalle || 'Cuota extraordinaria', monto: +x.monto, tipo: 'extra' });
    }
  }
  cargos.sort((a, b) => a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : (a.tipo === 'expensa' ? -1 : 1));
  const pagos = aprobados(comps).filter(c => c.casaId === casa.id);
  const pagado = r2(suma(pagos) + (di < 0 ? -di : 0));
  let disp = pagado;
  for (const c of cargos) { const a = Math.min(disp, c.monto); c.pagado = r2(a); disp = r2(disp - a); }
  const total = suma(cargos);
  const deuda = r2(total - pagado); // negativo = saldo a favor
  const impagos = cargos.filter(c => c.pagado < c.monto - 0.004);
  const mesesAdeudados = impagos.filter(c => c.tipo === 'expensa').length;
  const pagas = cargos.filter(c => c.tipo === 'expensa' && c.pagado >= c.monto - 0.004);
  const pagadoHasta = pagas.length ? pagas[pagas.length - 1].mes : '';
  const soloMesActual = impagos.length === 1 && impagos[0].tipo === 'expensa' && impagos[0].mes === hastaMes;
  return { cargos, pagos, total, pagado, deuda, impagos, mesesAdeudados, pagadoHasta, soloMesActual };
}

// Saldo teórico = saldo inicial + pagos aprobados − egresos (opcional: hasta una fecha inclusive)
export function saldoTeorico(cfg, comps, egresos, hasta) {
  const ok = f => !hasta || (f || '') <= hasta;
  const ing = suma(aprobados(comps).filter(c => ok(c.fecha)));
  const egr = suma(egresos.filter(e => ok(e.fecha)));
  return r2((+cfg.saldoInicial || 0) + ing - egr);
}
