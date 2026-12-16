// Función de Netlify: alta de casas, PINs y notificaciones push (usa Firebase Admin).
// Variables de entorno: FB_PROJECT_ID, FB_CLIENT_EMAIL, FB_PRIVATE_KEY
const admin = require('firebase-admin');
const crypto = require('crypto');

// Deben coincidir con public/config.js
const DOMINIO = 'condominio.local';
const SUFIJO_PIN = '#cdm';

function init() {
  if (!admin.apps.length) {
    // Opción simple: FB_SERVICE_ACCOUNT = contenido completo del JSON de la cuenta de servicio.
    // Alternativa: FB_PROJECT_ID + FB_CLIENT_EMAIL + FB_PRIVATE_KEY por separado.
    let cred;
    if (process.env.FB_SERVICE_ACCOUNT) {
      const sa = JSON.parse(process.env.FB_SERVICE_ACCOUNT);
      cred = { projectId: sa.project_id, clientEmail: sa.client_email, privateKey: sa.private_key };
    } else {
      cred = {
        projectId: process.env.FB_PROJECT_ID,
        clientEmail: process.env.FB_CLIENT_EMAIL,
        privateKey: (process.env.FB_PRIVATE_KEY || '').replace(/\\n/g, '\n')
      };
    }
    admin.initializeApp({ credential: admin.credential.cert(cred) });
  }
}
const json = (code, obj) => ({ statusCode: code, headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) });
const pinAleatorio = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
const fmt = n => Number(n || 0).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
class ErrorUsuario extends Error {}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Método no permitido' });
  try {
    init();
    const db = admin.firestore();
    const auth = admin.auth();
    const tok = (event.headers.authorization || event.headers.Authorization || '').replace(/^Bearer\s+/i, '');
    if (!tok) return json(401, { error: 'Sin sesión' });
    const dec = await auth.verifyIdToken(tok);
    const us = await db.doc('usuarios/' + dec.uid).get();
    if (!us.exists) return json(403, { error: 'Sin acceso' });
    const yo = us.data();
    const esAdmin = yo.rol === 'admin';
    const b = JSON.parse(event.body || '{}');

    if (b.action === 'notificar') return json(200, await notificar(db, yo, esAdmin, b));
    if (!esAdmin) return json(403, { error: 'Solo el administrador' });
    if (b.action === 'crearCasa') return json(200, await crearCasa(db, auth, b));
    if (b.action === 'crearLote') return json(200, await crearLote(db, auth, b));
    if (b.action === 'resetPin') return json(200, await resetPin(db, auth, b));
    return json(400, { error: 'Acción desconocida' });
  } catch (e) {
    console.error(e);
    return json(e instanceof ErrorUsuario ? 400 : 500, { error: e.message || 'Error' });
  }
};

async function crearCasa(db, auth, { casaId, titular = '', deudaInicial = 0, pin }) {
  casaId = String(casaId || '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9-]{1,20}$/.test(casaId) || casaId === 'ADMIN') throw new ErrorUsuario('ID de casa inválido');
  pin = pin ? String(pin) : pinAleatorio();
  if (!/^\d{4}$/.test(pin)) throw new ErrorUsuario('El PIN debe tener 4 dígitos');
  const ref = db.doc('casas/' + casaId);
  if ((await ref.get()).exists) throw new ErrorUsuario(casaId + ' ya existe');
  const email = casaId.toLowerCase() + '@' + DOMINIO;
  let u;
  try { u = await auth.createUser({ email, password: pin + SUFIJO_PIN }); }
  catch (e) {
    if (e.code !== 'auth/email-already-exists') throw e;
    u = await auth.getUserByEmail(email);
    await auth.updateUser(u.uid, { password: pin + SUFIJO_PIN });
  }
  const orden = parseInt((casaId.match(/\d+/) || ['999'])[0], 10);
  await db.doc('usuarios/' + u.uid).set({ rol: 'casa', casaId, tokens: [] });
  await ref.set({ titular: String(titular).slice(0, 80), deudaInicial: Number(deudaInicial) || 0, uid: u.uid, orden });
  return { casaId, pin };
}

async function crearLote(db, auth, { prefijo = 'CASA', desde, hasta }) {
  desde = parseInt(desde, 10); hasta = parseInt(hasta, 10);
  if (!(desde >= 1 && hasta >= desde && hasta - desde < 100)) throw new ErrorUsuario('Rango inválido');
  const casas = [];
  for (let i = desde; i <= hasta; i++) {
    const casaId = String(prefijo).toUpperCase() + i;
    try { casas.push(await crearCasa(db, auth, { casaId })); }
    catch (e) { casas.push({ casaId, error: e.message }); }
  }
  return { casas };
}

async function resetPin(db, auth, { casaId, pin }) {
  casaId = String(casaId || '').toUpperCase();
  const c = await db.doc('casas/' + casaId).get();
  if (!c.exists) throw new ErrorUsuario('No existe ' + casaId);
  pin = pin ? String(pin) : pinAleatorio();
  if (!/^\d{4}$/.test(pin)) throw new ErrorUsuario('El PIN debe tener 4 dígitos');
  const uid = c.data().uid;
  await auth.updateUser(uid, { password: pin + SUFIJO_PIN });
  await auth.revokeRefreshTokens(uid);                         // cierra sesiones abiertas
  await db.doc('usuarios/' + uid).update({ tokens: [] });     // deja de recibir avisos el dispositivo anterior
  return { casaId, pin };
}

async function notificar(db, yo, esAdmin, b) {
  const id = String(b.id || '');
  if (!id) throw new ErrorUsuario('Falta id');

  if (b.tipo === 'comprobante') {
    const c = (await db.doc('comprobantes/' + id).get()).data();
    if (!c) throw new ErrorUsuario('No existe');
    if (!esAdmin && c.casaId !== yo.casaId) throw new ErrorUsuario('Sin permiso');
    return enviar(db, q => q.where('rol', '==', 'admin'), {
      title: 'Nuevo comprobante – ' + c.casaId, body: 'Tocá para revisar y aprobar', url: '/#/admin/pendiente/' + id, tag: 'comp-' + id
    });
  }

  if (!esAdmin) throw new ErrorUsuario('Sin permiso');

  if (b.tipo === 'gasto') {
    const e = (await db.doc('egresos/' + id).get()).data();
    if (!e) throw new ErrorUsuario('No existe');
    const saldo = Number(b.saldo);
    return enviar(db, q => q.where('rol', '==', 'casa'), {
      title: `Gasto: ${e.categoria} – ${fmt(e.monto)} Bs`,
      body: Number.isFinite(saldo) ? `Saldo teórico: ${fmt(saldo)} Bs` : (e.detalle || ''),
      url: '/#/egreso/' + id, tag: 'gasto-' + id
    });
  }

  if (b.tipo === 'aviso') {
    const a = (await db.doc('avisos/' + id).get()).data();
    if (!a) throw new ErrorUsuario('No existe');
    const msg = { title: '📣 ' + a.titulo, body: String(a.texto || '').slice(0, 180), url: '/#/avisos', tag: 'aviso-' + id };
    if (a.todas) return enviar(db, q => q.where('rol', '==', 'casa'), msg);
    let total = 0;
    const casas = (a.casas || []).slice();
    for (let i = 0; i < casas.length; i += 30) total += (await enviar(db, q => q.where('casaId', 'in', casas.slice(i, i + 30)), msg)).enviados;
    return { enviados: total };
  }

  if (b.tipo === 'gastoAnulado') {
    const e = (await db.doc('egresos/' + id).get()).data();
    if (!e) throw new ErrorUsuario('No existe');
    const saldo = Number(b.saldo);
    return enviar(db, q => q.where('rol', '==', 'casa'), {
      title: `Gasto anulado: ${e.categoria} – ${fmt(e.monto)} Bs`,
      body: (e.motivo ? 'Motivo: ' + e.motivo + '. ' : '') + (Number.isFinite(saldo) ? `Saldo teórico: ${fmt(saldo)} Bs` : ''),
      url: '/#/egreso/' + id, tag: 'gasto-' + id
    });
  }

  if (b.tipo === 'resolucion') {
    const c = (await db.doc('comprobantes/' + id).get()).data();
    if (!c) throw new ErrorUsuario('No existe');
    const msg = c.estado === 'rechazado'
      ? { title: 'Comprobante rechazado', body: c.motivo || 'Revisalo y volvé a enviarlo', url: '/#/subir/rechazo/' + id }
      : c.estado === 'anulado'
        ? { title: 'Pago anulado', body: `${fmt(c.monto)} Bs de ${c.casaId}. ${c.motivo ? 'Motivo: ' + c.motivo : ''}`, url: '/#/mi-casa' }
        : { title: 'Pago aprobado ✓', body: `${fmt(c.monto)} Bs acreditados a ${c.casaId}`, url: '/#/mi-casa' };
    return enviar(db, q => q.where('casaId', '==', c.casaId), { ...msg, tag: 'res-' + id });
  }

  throw new ErrorUsuario('Tipo desconocido');
}

async function enviar(db, filtro, data) {
  const snap = await filtro(db.collection('usuarios')).get();
  const pares = [];
  snap.forEach(d => (d.data().tokens || []).forEach(t => pares.push([d.ref, t])));
  if (!pares.length) return { enviados: 0 };
  let ok = 0;
  for (let i = 0; i < pares.length; i += 500) {
    const lote = pares.slice(i, i + 500);
    const r = await admin.messaging().sendEachForMulticast({
      tokens: lote.map(p => p[1]),
      data: { title: String(data.title), body: String(data.body || ''), url: String(data.url || '/'), tag: String(data.tag || '') },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });
    ok += r.successCount;
    // Limpia tokens vencidos o inválidos
    await Promise.all(r.responses.map((x, j) => {
      const code = (x.error && x.error.code) || '';
      if (!x.success && /registration-token-not-registered|invalid-registration-token|invalid-argument/.test(code))
        return lote[j][0].update({ tokens: admin.firestore.FieldValue.arrayRemove(lote[j][1]) });
      return null;
    }));
  }
  return { enviados: ok };
}
