const { test } = require('node:test');
const assert = require('node:assert/strict');
const { recordar } = require('../netlify/functions/recordatorio.js');

test('solo las casas deudoras reciben un aviso individual y no se repite el mismo día', async () => {
  const cfg = {inicioMes:'2025-01',expensas:[{desde:'2025-01',monto:550}]};
  const avisos = [], envios = [];
  const db = {
    doc:()=>({get:async()=>({exists:true,data:()=>cfg})}),
    collection:nombre=>({
      doc:id=>id,
      get:async()=>({docs:nombre==='casas'
        ? ['CASA1','CASA2','CASA3'].map(id=>({id,data:()=>({})}))
        : [{id:'p',data:()=>({casaId:'CASA2',monto:550,estado:'aprobado',fecha:'2025-01-10'})}]})
    }),
    batch:()=>({update:(_,d)=>Object.assign(cfg,d), set:(_,d)=>avisos.push(d),commit:async()=>{}})
  };
  const admin = {firestore:{FieldValue:{serverTimestamp:()=>0}}};
  const enviar = async (_,filtro)=>{envios.push(filtro({where:(k,op,id)=>id}));return {enviados:1}};
  const ejecutar = ()=>recordar(db,admin,enviar,'2025-01-15');
  assert.equal((await ejecutar()).enviados,2);
  assert.equal((await ejecutar()).omitido,'ya se envió hoy');
  assert.deepEqual(envios,['CASA1','CASA3']);
  assert.equal(avisos.length,2);
  avisos.forEach(a=>{assert.equal(a.casas.length,1);assert.deepEqual(Object.keys(a.detalle),a.casas)});
});
