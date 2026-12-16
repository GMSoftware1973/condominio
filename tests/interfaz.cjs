const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const mock=`
export const initializeApp=()=>{},getAuth=initializeApp,getFirestore=initializeApp,isSupported=()=>false,
  getMessaging=initializeApp,getToken=initializeApp,signOut=initializeApp,signInWithEmailAndPassword=initializeApp,
  serverTimestamp=()=>123,arrayUnion=initializeApp,arrayRemove=initializeApp,deleteField=initializeApp,
  query=x=>x,where=initializeApp,or=initializeApp,orderBy=initializeApp,documentId=initializeApp,startAfter=initializeApp,limit=initializeApp;
const rol=location.search.slice(1);
export const onAuthStateChanged=(_,f)=>setTimeout(()=>f({uid:'u',getIdToken:async()=>'mock'}),5);
export const collection=(_,id)=>({id}),doc=(db,col,id)=>({parent:col?{id:col}:db,id:id||'auto',path:(col||db.id)+'/'+(id||'auto')});
export const getDoc=async()=>({exists:()=>true,data:()=>({rol,casaId:rol==='casa'?'CASA1':''})});
const registros={casas:Array.from({length:19},(_,i)=>({id:'CASA'+(i+1)})),comprobantes:[{id:'p',casaId:'CASA1',estado:'aprobado',monto:550,fecha:'2026-12-01'}],egresos:[{id:'e',categoria:'Luz',monto:125,fecha:'2026-12-02',estado:'registrado'}]};
export const getDocs=async ref=>{const docs=(registros[ref.id]||[]).map(x=>({id:x.id,data:()=>x}));return {docs,size:docs.length,forEach:f=>docs.forEach(f),exists:()=>true,data:()=>({inicioMes:'2026-11',saldoInicial:1000,expensas:[{desde:'2026-11',monto:550}]})}};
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
 page.on('pageerror',e=>{errors.push(e); console.error(e)});
 page.on('dialog',d=>d.accept());
 await page.route('**/*',r=>{
 const u=new URL(r.request().url());
 if(u.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:mock,headers:{'access-control-allow-origin':'*'}});
 if(u.hostname!=='local.test')return r.abort();
 if(u.pathname.includes('netlify'))return r.fulfill({json:{pagos:[]}});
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
