const test = require('node:test');
const assert = require('node:assert/strict');
const { inicioReal } = require('../netlify/lib/inicio-real.js');

const sesion = { uid: 'admin', auth_time: Math.floor(Date.now()/1000) };
const datos = { action: 'iniciarAdministracion', confirmacion: 'INICIAR 19 CASAS',
  mes: '2027-01', saldo: 1250.5, expensa: 550, revision: 'prueba' };

test('la confirmación incompleta o desactualizada falla antes de acceder a Firestore', async () => {
  for (const cambio of [{ confirmacion: 'BORRAR' }, { revision: '' }, { mes: '2026-13' },
    { expensa: 0 }, { saldo: null }, { saldo: 1.234 }]) {
    await assert.rejects(inicioReal(null, null, sesion, { ...datos, ...cambio }), /inicio|confirmar|importe|expensa/i);
  }
  await assert.rejects(inicioReal(null, null, { ...sesion, auth_time: 1 }, datos), /contraseña/);
});

// Usar exclusivamente una instancia local nueva. No reutilizar una base existente.
test('transición única con 19 casas en el emulador', {
  skip: process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:18675'
}, async t => {
  const { Firestore, FieldValue } = require('firebase-admin/firestore');
  const db = new Firestore({ projectId: 'demo-inicio-19', host: '127.0.0.1:18675', ssl: false });
  t.after(() => db.terminate());
  assert.equal((await db.listCollections()).length, 0, 'Arrancá un emulador vacío.');
  const ejecutar = (b, uid = 'admin') => inicioReal(db, FieldValue, { ...sesion, uid }, b);
  const previa = { action: 'previsualizarInicio' };
  const leer = async ruta => (await db.doc(ruta).get()).data();
  const lote = db.batch();
  const crear = (ruta, valor) => lote.create(db.doc(ruta), valor);
  crear('config/general', { nombre: 'Demo', categorias: ['Luz'], extras: [{ monto: 33 }],
    banco: { saldo: 155 }, cortes: {}, benef: ['viejo'], ultimoRecordatorio: '2026-12-15' });
  crear('usuarios/admin', { rol: 'admin' });
  crear('usuarios/operador', { rol: 'operador' });
  crear('titulares/beneficiarios', { lista: ['ejemplo'] });
  for (let i=1; i<=19; i++) {
    const id = 'CASA' + i;
    if (i<19) crear('casas/' + id, { titular: id, orden: i, deudaInicial: -12, claves: ['vieja'] });
    crear('titulares/' + id, { personas: [{ nombre: id }], claves: ['vieja'] });
    crear('usuarios/' + id, { rol: 'casa', casaId: id, tokens: ['demo'], avisosVistos: 123 });
  }
  const grupos = ['imagenes','comprobantes','egresos','banco','cierres','avisos','historial'];
  for (const grupo of grupos) crear(grupo + '/prueba', { ficticio: true });
  await lote.commit();
  await assert.rejects(ejecutar(previa), /19 casas/);
  await db.doc('casas/CASA19').create({ titular: 'CASA19', orden: 19, deudaInicial: 100 });
  const revision = await ejecutar(previa);
  assert.equal(revision.accesos, 21);
  for (const grupo of grupos) assert.equal(revision.cantidades[grupo], 1);
  const solicitud = { ...datos, revision: revision.revision };
  for (const uid of ['operador','CASA1']) await assert.rejects(ejecutar(solicitud, uid), /administrador/);
  await db.doc('banco/prueba').update({ importe: 10 });
  await assert.rejects(ejecutar(solicitud), /cambiaron/);
  for (const grupo of grupos) assert.equal((await leer(grupo + '/prueba')).ficticio, true);
  solicitud.revision = (await ejecutar(previa)).revision;
  assert.deepEqual(await ejecutar(solicitud), { iniciado: true });
  for (const grupo of grupos) assert.equal(await leer(grupo + '/prueba'), undefined);
  assert.equal(await leer('titulares/beneficiarios'), undefined);
  assert.deepEqual(await leer('config/general'), { nombre: 'Demo', categorias: ['Luz'], extras: [],
    inicioReal: true, inicioMes: datos.mes, saldoInicial: datos.saldo, recordatorio: false,
    expensas: [{ desde: datos.mes, monto: datos.expensa }] });
  assert.equal((await leer('historial/inicioReal')).uid, 'admin');
  assert.equal((await db.collection('usuarios').get()).size, 21);
  for (let i=1; i<=19; i++) {
    const id = 'CASA' + i;
    assert.deepEqual(await leer('casas/' + id), { titular: id, orden: i, deudaInicial: 0 });
    assert.deepEqual(await leer('titulares/' + id), { personas: [{ nombre: id }] });
    assert.deepEqual(await leer('usuarios/' + id), { rol: 'casa', casaId: id, tokens: ['demo'] });
  }
  await assert.rejects(ejecutar(solicitud), /ya comenzó/);
});
