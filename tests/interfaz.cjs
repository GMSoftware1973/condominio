const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const mock=`
export const initializeApp=()=>{},getAuth=initializeApp,getFirestore=initializeApp,isSupported=()=>false,
  EmailAuthProvider={credential:initializeApp},reauthenticateWithCredential=initializeApp,
  getMessaging=initializeApp,getToken=initializeApp,signOut=initializeApp,signInWithEmailAndPassword=initializeApp,
  serverTimestamp=()=>123,arrayUnion=initializeApp,arrayRemove=initializeApp,deleteField=initializeApp,
  query=x=>x,where=initializeApp,or=initializeApp,orderBy=initializeApp,documentId=initializeApp,startAfter=initializeApp,limit=initializeApp;
const rol=location.search.slice(1);
export const onAuthStateChanged=(_,f)=>setTimeout(()=>f({uid:'u',getIdToken:async()=>'mock'}),5);
export const collection=(_,id)=>({id}),doc=(db,col,id)=>({parent:col?{id:col}:db,id:id||'auto',path:(col||db.id)+'/'+(id||'auto')});
export const getDoc=async()=>({exists:()=>true,data:()=>({rol,casaId:rol==='casa'?'CASA1':''})});
const registros={banco:[{id:'b',fecha:'2026-12-01',credito:550,estado:'conciliado',tipoVinc:'comp',vincId:'p',casaId:'CASA1'}],casas:Array.from({length:19},(_,i)=>({id:'CASA'+(i+1)})),comprobantes:[{id:'p',casaId:'CASA1',estado:'conciliado',bancoId:'b',monto:550,fecha:'2026-12-02'}],egresos:[{id:'e',categoria:'Luz',monto:125,fecha:'2026-12-02',estado:'registrado'}]};
export const getDocs=async ref=>{const docs=(registros[ref.id]||[]).map(x=>({id:x.id,data:()=>x}));return {docs,size:docs.length,forEach:f=>docs.forEach(f),exists:()=>true,data:()=>({inicioMes:'2026-11',saldoInicial:1000,banco:{fecha:'2026-12-01',saldo:1550},expensas:[{desde:'2026-11',monto:550}]})}};
export const getDocsFromServer=getDocs,onSnapshot=(ref,fn)=>{getDocs(ref).then(fn);return ()=>{}};
window.writes=[];
export const writeBatch=()=>({set:(r,d)=>writes.push([r.path,d]),update:(r,d)=>writes.push([r.path,d]),commit:async()=>{}});
export const runTransaction=async(_,fn)=>fn({...writeBatch(),get:async()=>({data:()=>null})});
`;
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
for(const rol of ['admin','casa','operador']){
 const page=await browser.newPage({viewport:{width:375,height:812},serviceWorkers:'block'});
 await page.clock.setFixedTime(new Date('2026-12-16T15:00:00Z'));
 page.setDefaultTimeout(3500);
 const errors=[];
 const solicitudes=[];
 page.on('pageerror',e=>{errors.push(e); console.error(e)});
 page.on('dialog',d=>d.accept());
 await page.route('**/*',r=>{
 const u=new URL(r.request().url());
 if(u.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:mock,headers:{'access-control-allow-origin':'*'}});
 if(u.hostname!=='local.test')return r.abort();
 if(u.pathname.includes('netlify')){
  const cuerpo=r.request().postDataJSON();
  solicitudes.push(cuerpo);
  if(cuerpo.action==='previsualizarInicio')return r.fulfill({json:{revision:'local',casas:19,accesos:20,cantidades:{comprobantes:1,egresos:1,imagenes:0,banco:0,avisos:1,cierres:1,historial:1}}});
  if(cuerpo.action==='iniciarAdministracion')return r.fulfill({status:409,json:{error:'Cambio simulado'}});
  return r.fulfill({json:{pagos:[]}});
 }
 const file=path.join('public',u.pathname==='/'?'index.html':u.pathname);
 return fs.existsSync(file)?r.fulfill({path:file}):r.abort();
 });
 await page.goto('http://local.test/?'+rol);
 await page.waitForSelector('#view .card');
 const go=async(hash,sel)=>{await page.evaluate(h=>location.hash=h,hash);await page.waitForSelector(sel);};
 if(rol==='casa'){await go('/subir','#senv');await go('/mi-casa','a[href="#/subir"]')}
 await go('/estado','.balance');
 const saldo=await page.locator('.big').first().innerText();
 assert.equal(saldo,'1.425,00 Bs');
 if(rol==='admin')assert.equal((await page.locator('#difCorte').textContent()).trim(),'Diferencia al corte · 0,00 Bs');
 console.log(rol,saldo);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),375);
 await go('/egreso/e','.imgbox');
 if(rol==='admin')assert.ok(await page.locator('#adjuntar').isVisible());
 await go('/reportes','#rep table');
 assert.equal(await page.locator('#rep a[href="#/egreso/e"]').count(),1);
 if(rol==='admin'){
  await page.click('#iprev');await page.waitForSelector('#ipub');
  await page.click('#ipub');await page.waitForFunction(()=>writes.some(([x])=>x.startsWith('cierres/')));
  assert.ok(await page.evaluate(()=>writes.some(([x,d])=>x.startsWith('avisos/')&&d.informe.saldoFinal===1000&&d.version===1)));
  await go('/admin/historial','#backup');
  const download=page.waitForEvent('download');await page.click('#backup');
  const data=JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
  assert.equal(data.colecciones.casas.length,19);
  await go('/admin/banco','#bzona');
  await go('/admin/config','#revisarInicio');
  const revisar=()=>page.click('#revisarInicio');
  await revisar();
  await page.waitForSelector('#inicioForm');
  assert.match(await page.innerText('#inicioPanel'),/19 casas y los 20 accesos/);
  await page.click('#inicioCancelar');
  assert.equal(await page.locator('#inicioForm').count(),0);
  await revisar();
  const campo=k=>page.locator('#inicioForm [name='+k+']');
  await campo('mes').fill('2027-01');
  await campo('saldo').fill('1250.50');
  await campo('expensa').fill('550');
  await campo('clave').fill('solo-simulacion');
  await campo('confirmacion').fill('BORRAR');
  await page.click('#inicioForm [type=submit]');
  assert.equal(solicitudes.filter(x=>x.action==='iniciarAdministracion').length,0);
  await campo('confirmacion').fill('INICIAR 19 CASAS');
  await page.click('#inicioForm [type=submit]');
  await page.getByText(/Cambio simulado/).waitFor();
  assert.deepEqual(solicitudes.filter(x=>x.action==='iniciarAdministracion'),[
    {action:'iniciarAdministracion',revision:'local',mes:'2027-01',saldo:1250.5,expensa:550,confirmacion:'INICIAR 19 CASAS'}
  ]);
 }else{
  await go('/admin/config',rol==='casa'?'a[href="#/subir"]':'#eprov');
  assert.equal(await page.locator('#revisarInicio').count(),0);
 }
 if(rol!=='casa'){
  await go('/admin/egresos','#eprov');await page.fill('#em','200');await page.fill('#eprov','Empresa');
  await page.click('#eg');await page.waitForFunction(()=>writes.some(([x,d])=>x.startsWith('egresos/')&&d.proveedor==='Empresa'));
  assert.ok(await page.evaluate(()=>writes.some(([x])=>x.startsWith('historial/'))));
 }
 assert.equal(errors.length,0);await page.close();
}
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
