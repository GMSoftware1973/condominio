import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cuenta, ingresosMes, saldoTeorico, coincidencias, cuadre, addMes, enPeriodo } from '../public/calc.js';
import { textoBanco } from '../public/informe.js';

const cfg = { inicioMes:'2025-01', saldoInicial:1000, expensas:[{ desde:'2025-01', monto:550 }],
  extras:[{ id:'techo', mes:'2025-01', monto:100 }], banco:{ fecha:'2025-01-31', saldo:1000 } };
const casa = { id:'CASA1' };
const pago = { id:'p', fecha:'2025-01-10', casaId:casa.id, monto:650, estado:'aprobado' };
const mov = { id:'m', fecha:pago.fecha, credito:650, estado:'pendiente' };
test('dos depósitos registrados después del corte cuadran sin cambiar el historial', () => {
  const c = {...cfg, saldoInicial:64997.47, banco:{fecha:'2025-01-14', saldo:66097.47}};
  const pagos = [4,5].map(n => Object.freeze({...pago, id:'p'+n, casaId:'CASA'+n,
    estado:'conciliado', bancoId:'b'+n, monto:550, fecha:'2025-01-16'}));
  const banco = pagos.map((p,i) => ({id:p.bancoId, estado:'conciliado', credito:550,
    fecha:i ? '2025-01-11' : '2025-01-13', tipoVinc:'comp', vincId:p.id, casaId:p.casaId}));
  assert.equal(cuadre(c,pagos,[],banco).conciliado,true);
  assert.equal(saldoTeorico(c,pagos,[],c.banco.fecha),64997.47);
  banco[0].casaId = 'CASA9';
  assert.equal(cuadre(c,pagos,[],banco).diferencia,550);
});
test('gasto registrado en enero y debitado en febrero se computa en febrero', () => {
  const g = {...pago, estado:'conciliado', bancoId:'m'};
  const b = [{id:'m', fecha:'2025-02-01', debito:650, estado:'conciliado', tipoVinc:'egreso', vincId:g.id}];
  assert.equal(cuadre(cfg,[],[g],b,'2025-01').conciliado,true);
  assert.equal(cuadre({...cfg,banco:{fecha:'2025-02-28',saldo:350}},[],[g],b).conciliado,true);
});
test('una extraordinaria cubierta sigue pagada en febrero', () => {
  const febrero = cuenta(cfg, casa, [pago], '2025-02');
  assert.deepEqual(febrero.impagos.map(x => [x.mes,x.monto]), [['2025-02',550]]);
  assert.equal(febrero.deuda,550);
});
test('un pago específico parcial respeta el destino', () => {
  const c = cuenta(cfg,casa,[{ ...pago, aplicaA:'techo', monto:32.1 }],'2025-01');
  assert.deepEqual(c.impagos.map(x => x.pagado),[0,32.1]);
  assert.equal(c.deuda,617.9);
});
test('no duplica saldos anteriores ni computa pagos posteriores', () => {
  const pagos = ['2024-12-31','2025-02-01'].map(fecha => ({...pago,fecha}));
  assert.equal(cuenta(cfg,casa,pagos,'2025-01').deuda,650);
  assert.equal(saldoTeorico(cfg,pagos,pagos.slice(0,1),'2025-01-31'),1000);
  assert.equal(enPeriodo(cfg,'', '2025-01-31'),false);
});
test('saldo inicial a favor, otras casas, pendientes y gastos anulados', () => {
  const pagos = [{...pago,estado:'pendiente'},{...pago,casaId:'CASA2'}];
  assert.equal(cuenta(cfg,{...casa,deudaInicial:-700},pagos,'2025-01').deuda,-50);
  assert.equal(saldoTeorico(cfg,pagos,[{...pago,estado:'anulado'}]),1650);
});
test('rechaza ambigüedad en ambos sentidos y casa desconocida', () => {
  const sugerir = () => casa.id;
  assert.equal(coincidencias([mov],[pago],[],sugerir).length,1);
  assert.equal(coincidencias([mov],[pago],[],()=>null).length,0);
  assert.equal(coincidencias([mov,{...mov,id:'m2'}],[pago],[],sugerir).length,0);
  assert.equal(coincidencias([{...mov,credito:0,debito:650}],[],[pago,{...pago,id:'g'}],sugerir).length,0);
});
test('movimientos compensados pendientes no equivalen a conciliación', () => {
  const b = cuadre(cfg,[],[],[mov,{...mov,credito:0,debito:650}],'2025-01');
  assert.equal(b.conciliado,false);
  assert.match(textoBanco(b),/coincidente/);
  assert.equal(cuadre(cfg,[],[],[],'2025-02'),null);
});
test('verifica los vínculos y las diferencias', () => {
  const c = {...cfg,banco:{...cfg.banco,saldo:1650}};
  const p = {...pago,estado:'conciliado',bancoId:mov.id};
  const m = {...mov,estado:'conciliado',vincId:p.id,tipoVinc:'comp'};
  assert.equal(cuadre(c,[p],[],[m]).conciliado,true);
  assert.equal(cuadre(c,[p],[],[]).conciliado,false);
  assert.equal(cuadre(cfg,[p],[],[m]).diferencia,-650);
});
test('cambio de año y cobro de 19 casas', () => {
  assert.equal(addMes('2025-12',1),'2026-01');
  const pagos = Array.from({length:19},(_,i)=>({...pago,casaId:'CASA'+(i+1),monto:550}));
  assert.equal(saldoTeorico(cfg,pagos,[]),11450);
});

test('reparte un cobro común entre expensas, extraordinarias y anticipo', () => {
  const pagos = [{...pago,monto:700}];
  assert.deepEqual(ingresosMes(cfg,[casa],pagos,'2025-01'),{expensas:550,extras:100,otros:50,total:700});
  assert.deepEqual(ingresosMes(cfg,[casa],pagos,'2025-02'),{expensas:0,extras:0,otros:0,total:0});
});
test('descarta fechas imposibles y movimientos de otro tipo', () => {
  assert.equal(enPeriodo(cfg,'2025-02-29'),false);
  const p = {...pago,estado:'conciliado',bancoId:mov.id};
  const m = {...mov,estado:'conciliado',vincId:p.id,tipoVinc:'egreso'};
  assert.equal(cuadre({...cfg,banco:{...cfg.banco,saldo:1650}},[p],[],[m]).conciliado,false);
});
