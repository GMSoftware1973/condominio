// Función programada de Netlify: recordatorio automático de pago.
// Corre el día 1 y el día 15 de cada mes a las 9:00 de Bolivia (13:00 UTC; el cron de Netlify va en UTC).
// Solo avisa a las casas que tienen deuda (incluye la expensa del mes en curso) y deja el aviso en la pestaña Avisos.
// Se puede apagar desde la app: Más → Configuración → "Recordatorio automático de pago".
// Para probarla: Netlify → Functions → recordatorio → "Run now" (no repite si ya se envió ese mismo día).
// El horario está en netlify.toml ([functions."recordatorio"] schedule).
const push = require('../lib/push.js');
const { cuenta, fmt, r2 } = require('../../public/calc.js');   // esbuild lo convierte (es un módulo ES de la app)

const hoyBolivia = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/La_Paz' }); // AAAA-MM-DD

async function recordar(db, admin, enviar, fecha = hoyBolivia()) {
  const cfgRef = db.doc('config/general');
  const cfgSnap = await cfgRef.get();
  if (!cfgSnap.exists) return { omitido: 'sin configuración' };
  const cfg = cfgSnap.data();
  if (cfg.recordatorio === false) return { omitido: 'recordatorio apagado en Configuración' };
  if (cfg.ultimoRecordatorio === fecha) return { omitido: 'ya se envió hoy' };
  if (!cfg.inicioMes || !(cfg.expensas || []).length) return { omitido: 'configuración incompleta' };

  const mes = fecha.slice(0, 7);
  const comps = (await db.collection('comprobantes').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const casas = (await db.collection('casas').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const deudores = casas.map(k => ({ id: k.id, cu: cuenta(cfg, k, comps, mes) })).filter(x => x.cu.deuda > 0.004)
    .sort((a, b) => a.id.localeCompare(b.id, 'es', { numeric: true }));

  // marca el día antes de enviar, así un reintento no duplica avisos
  await cfgRef.set({ ultimoRecordatorio: fecha }, { merge: true });
  if (!deudores.length) return { casas: 0, enviados: 0 };

  const detalle = {};
  deudores.forEach(x => { detalle[x.id] = { deuda: r2(x.cu.deuda), meses: x.cu.mesesAdeudados }; });
  const aviso = await db.collection('avisos').add({
    titulo: 'Recordatorio de pago',
    texto: 'Tenés un saldo pendiente con el condominio. El detalle está en "Mi casa" y podés subir tu comprobante desde "Subir". Si ya pagaste, no tomes en cuenta este aviso.',
    todas: false, casas: deudores.map(x => x.id), detalle, tipo: 'recordatorio', automatico: true,
    creado: admin.firestore.FieldValue.serverTimestamp()
  });
  let enviados = 0;
  for (const x of deudores) {
    const meses = x.cu.mesesAdeudados;
    const r = await enviar(db, q => q.where('casaId', '==', x.id), {
      title: 'Recordatorio de pago – ' + x.id,
      body: `Saldo pendiente: ${fmt(x.cu.deuda)} Bs${meses > 1 ? ` (${meses} meses)` : ''}. Tocá para ver el detalle.`,
      url: '/#/mi-casa', tag: 'recordatorio-' + fecha
    });
    enviados += r.enviados;
  }
  return { casas: deudores.length, enviados, avisoId: aviso.id };
}

exports.recordar = recordar;
exports.handler = async () => {
  try {
    const admin = push.init();
    const r = await recordar(admin.firestore(), admin, push.enviar);
    console.log('recordatorio:', JSON.stringify(r));
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
