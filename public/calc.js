// Cálculos puros (sin Firebase) — deuda por casa, saldo teórico, fechas.
const p2 = n => String(n).padStart(2, '0');
const calendario = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/La_Paz' });
export const hoy = () => calendario.format(new Date());
export const enPeriodo = (cfg, fecha, hasta = hoy()) =>
  typeof fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fecha) &&
  fecha >= (cfg.inicioMes || '') + '-01' && fecha <= hasta &&
  Number.isFinite(Date.parse(fecha)) && new Date(fecha).toISOString().slice(0,10) === fecha;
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

export const claveExtra = x => x.id || ((x.mes || '') + '|' + (x.detalle || ''));
export const aprobados = comps => comps.filter(c => c.estado === 'aprobado' || c.estado === 'conciliado');
export const vigentes = egresos => egresos.filter(e => e.estado !== 'anulado');
export const suma = (arr, k = 'monto') => r2(arr.reduce((s, x) => s + (+x[k] || 0), 0));

// Cuenta corriente de una casa. Los pagos se aplican a los cargos más viejos primero.
export function cuenta(cfg, casa, comps, hastaMes = mesActual(), hasta = hastaMes === mesActual() ? hoy() : hastaMes + '-31') {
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
        cargos.push({ mes: x.mes, concepto: x.detalle || 'Cuota extraordinaria', monto: +x.monto, tipo: 'extra', key: claveExtra(x) });
    }
  }
  cargos.sort((a, b) => a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : (a.tipo === b.tipo ? 0 : a.tipo === 'expensa' ? -1 : 1));
  const pagos = aprobados(comps).filter(c => c.casaId === casa.id && enPeriodo(cfg, c.fecha, hasta));
  const pagado = r2(suma(pagos) + (di < 0 ? -di : 0));
  cargos.forEach(c => { c.pagado = 0; });
  // 1) pagos dirigidos a un cargo puntual (ej. cuota extraordinaria); 2) el resto, a lo más viejo
  let disp = di < 0 ? -di : 0;
  for (const p of pagos) {
    let m = +p.monto || 0;
    if (p.aplicaA) {
      const c = cargos.find(x => x.key === p.aplicaA);
      if (c) { const a = Math.min(m, r2(c.monto - c.pagado)); c.pagado = r2(c.pagado + a); m = r2(m - a); }
    }
    disp = r2(disp + m);
  }
  const aplicar = c => { const a = Math.min(disp, r2(c.monto - c.pagado)); c.pagado = r2(c.pagado + a); disp = r2(disp - a); };
  cargos.forEach(aplicar);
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
  const fin = hasta || hoy();
  const ok = f => enPeriodo(cfg, f, fin);
  const ing = suma(aprobados(comps).filter(c => ok(c.fecha)));
  const egr = suma(vigentes(egresos).filter(e => ok(e.fecha)));
  return r2((+cfg.saldoInicial || 0) + ing - egr);
}

// Una coincidencia debe ser única en ambos sentidos.
export function coincidencias(movs, pagos, gastos, sugerir) {
  const opciones = movs.filter(m => m.estado === 'pendiente').map(m => {
    const ingreso = m.credito > 0;
    const casa = ingreso && sugerir(m);
    const candidatos = (ingreso ? pagos : gastos).filter(x =>
      (!ingreso || (casa && x.casaId === casa)) &&
      r2(x.monto) === r2(ingreso ? m.credito : m.debito) &&
      Math.abs(Date.parse(x.fecha) - Date.parse(m.fecha)) <= (ingreso ? 45 : 30) * 86400000);
    return { m, candidatos };
  });
  return opciones.filter(({ candidatos: c }) => c.length === 1 &&
    opciones.filter(o => o.candidatos.includes(c[0])).length === 1)
    .map(({ m, candidatos }) => [m, candidatos[0]]);
}

export function cuadre(cfg, pagos, gastos, banco, mes) {
  const corte = cfg.banco;
  if (!corte || !enPeriodo(cfg, corte.fecha) || (mes && !corte.fecha.startsWith(mes))) return null;
  const dentro = x => enPeriodo(cfg, x.fecha, corte.fecha);
  // Resolver ambos lados antes del corte. El registro original conserva su fecha.
  const porId = new Map(banco.map(m => [m.id, m]));
  const verificados = new Set();
  function alCorte(xs, tipo) {
    return xs.map(x => {
      const m = porId.get(x.bancoId);
      if (!m || !m.id || !x.id || m.estado !== 'conciliado' || x.estado !== 'conciliado' ||
          m.vincId !== x.id || m.tipoVinc !== tipo ||
          (tipo === 'comp' && m.casaId && x.casaId !== m.casaId) ||
          r2(x.monto) !== r2(tipo === 'comp' ? m.credito : m.debito) ||
          !enPeriodo(cfg, m.fecha)) return x;
      if (dentro(m)) verificados.add(m.id);
      return { ...x, fecha: m.fecha };
    }).filter(dentro);
  }
  const ingresos = alCorte(aprobados(pagos), 'comp');
  const egresos = alCorte(vigentes(gastos), 'egreso');
  const pendientes = banco.filter(dentro).length - verificados.size;
  const sinVinculo = ingresos.length + egresos.length - verificados.size;
  const diferencia = r2(corte.saldo - saldoTeorico(cfg, ingresos, egresos, corte.fecha));
  return { fecha: corte.fecha, saldo: corte.saldo, pendientes, sinVinculo, diferencia,
    conciliado: !diferencia && !pendientes && !sinVinculo };
}

// Comparar el mismo conjunto de cargos con y sin los cobros del mes evita
// contar anticipos anteriores como dinero ingresado este mes.
export function ingresosMes(cfg, casas, pagos, mes) {
  const fin = mes === mesActual() ? hoy() : mes + '-31';
  const validos = aprobados(pagos).filter(p => enPeriodo(cfg, p.fecha, fin));
  const previos = validos.filter(p => p.fecha < mes + '-01');
  const total = suma(validos.filter(p => p.fecha.startsWith(mes)));
  let extras = 0, expensas = 0;
  for (const casa of casas) {
    const antes = cuenta(cfg, casa, previos, mes, fin);
    const ahora = cuenta(cfg, casa, validos, mes, fin);
    ahora.cargos.forEach((x, i) => {
      const diferencia = x.pagado - antes.cargos[i].pagado;
      if (x.tipo === 'extra') extras += diferencia;
      else expensas += diferencia;
    });
  }
  return { expensas:r2(expensas), extras:r2(extras), otros:r2(total-expensas-extras), total };
}
