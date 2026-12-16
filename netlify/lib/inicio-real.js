const { createHash } = require('node:crypto');

// Lista cerrada. Ni los nombres de colecciones ni los documentos vienen del navegador.
const pruebas = ['comprobantes', 'egresos', 'imagenes', 'banco', 'avisos', 'cierres', 'historial'];
const campos = {
  casas: ['claves'], titulares: ['claves'], usuarios: ['rol', 'avisosVistos'],
  config: ['inicioReal']
};

function validarInicio(b, sesion) {
  if (b.confirmacion !== 'INICIAR 19 CASAS' || !b.revision) throw new Error('Falta confirmar el inicio.');
  if (!sesion.auth_time || Date.now() / 1000 - sesion.auth_time > 300)
    throw new Error('Volvé a confirmar tu contraseña de administrador.');
  if (typeof b.mes !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(b.mes))
    throw new Error('Revisá el mes de inicio.');
  for (const n of [b.saldo, b.expensa]) {
    if (!Number.isFinite(n) || Math.abs(n) > 999999999 || Math.round(n * 100) / 100 !== n)
      throw new Error('Los importes deben tener hasta dos decimales.');
  }
  if (b.expensa <= 0) throw new Error('La expensa debe ser positiva.');
}

async function inicioReal(db, FieldValue, sesion, b) {
  const ejecutar = b.action === 'iniciarAdministracion';
  if (ejecutar) validarInicio(b, sesion);
  return db.runTransaction(async tx => {
    const datos = {};
    // Leer metadatos de los archivos, nunca el contenido de las imágenes.
    const grupos = [...pruebas, ...Object.keys(campos)];
    const resultados = await Promise.all(grupos.map(grupo => {
      const consulta = db.collection(grupo).select(...(campos[grupo] || []));
      return tx.get(consulta);
    }));
    grupos.forEach((grupo, i) => { datos[grupo] = resultados[i].docs; });
    const admin = datos.usuarios.find(d => d.id === sesion.uid);
    if (admin?.get('rol') !== 'admin') throw new Error('Solo el administrador puede iniciar la gestión.');
    const config = datos.config.find(d => d.id === 'general');
    if (!config) throw new Error('Guardá la configuración inicial antes de continuar.');
    if (config.get('inicioReal') || datos.historial.some(d => d.id === 'inicioReal'))
      throw new Error('La administración real ya comenzó.');
    if (datos.casas.length !== 19) throw new Error('Se necesitan exactamente 19 casas. Revisá el padrón.');

    const hash = createHash('sha256');
    for (const d of Object.values(datos).flat()) {
      hash.update(JSON.stringify([d.ref.path, d.updateTime.seconds, d.updateTime.nanoseconds]));
    }
    const revision = hash.digest('hex');
    const cantidades = Object.fromEntries(pruebas.map(k => [k, datos[k].length]));
    if (!ejecutar) return { revision, cantidades, casas: datos.casas.length, accesos: datos.usuarios.length };
    if (b.revision !== revision) throw new Error('Los datos cambiaron. Volvé a revisar la vista previa.');

    // Una única transacción. Si no cabe o hay un error, no se aplica ninguna parte.
    for (const grupo of pruebas) for (const d of datos[grupo]) tx.delete(d.ref);
    for (const d of datos.casas) tx.update(d.ref, { deudaInicial: 0, claves: FieldValue.delete() });
    for (const d of datos.titulares) {
      if (d.id === 'beneficiarios') tx.delete(d.ref);
      else if (d.get('claves') !== undefined) tx.update(d.ref, { claves: FieldValue.delete() });
    }
    for (const d of datos.usuarios) {
      if (d.get('avisosVistos') !== undefined) tx.update(d.ref, { avisosVistos: FieldValue.delete() });
    }
    tx.update(config.ref, {
      inicioReal: true, inicioMes: b.mes, saldoInicial: b.saldo,
      expensas: [{ desde: b.mes, monto: b.expensa }], extras: [],
      recordatorio: false, ultimoRecordatorio: FieldValue.delete(),
      banco: FieldValue.delete(), cortes: FieldValue.delete(), benef: FieldValue.delete()
    });
    tx.set(db.doc('actividad/pagos'), { fecha: FieldValue.serverTimestamp() });
    tx.create(db.doc('historial/inicioReal'), {
      uid: sesion.uid, usuario: sesion.email || sesion.uid, rol: 'admin',
      creado: FieldValue.serverTimestamp(),
      cambios: [{ accion: 'Inicio de administración real', ruta: b.mes }]
    });
    return { iniciado: true };
  });
}

module.exports = { inicioReal };
