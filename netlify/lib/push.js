// Código compartido por las funciones de Netlify: conexión a Firebase Admin y envío de notificaciones push.
const admin = require('firebase-admin');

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
  return admin;
}

// Envía un push a los usuarios que devuelve filtro(colección usuarios) y limpia los tokens vencidos.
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

module.exports = { init, enviar };
