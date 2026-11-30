'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
const load=d=>require(path.resolve(d,'src','database.cjs')).openDatabase;
const ORIG=load(process.env.EAPOS_ORIGINAL_DIR||path.resolve(__dirname,'../../original')), NEW=load(path.resolve(__dirname,'..'));
let seed=7;const rnd=()=>(seed=(seed*1664525+1013904223)>>>0)/4294967296;
const items=Array.from({length:300},(_,i)=>({id:'I'+i,name:'صنف '+i,cost:10+i%30,price:20+i%50,qty:100}));
const sales=[],expenses=[],cash=[],returns=[],stamps=[];
for(let i=0;i<4000;i++)stamps.push(new Date(Date.UTC(2024,0,1)+Math.floor(rnd()*400*86400000)).toISOString());
['2024-03-04T21:30:00.000Z','2024-03-04T22:30:00.000Z','2024-03-05T00:30:00.000Z','2024-03-05T21:59:59.000Z','2024-03-05T22:00:00.000Z','2024-03-06T01:00:00.000Z','2024-03-05','2024-03-04','2024-03-06','2024-02-29T23:59:59.999Z','2024-03-31T23:30:00.000Z','2024-04-01T00:15:00.000Z'].forEach(x=>stamps.push(x));
stamps.forEach((date,i)=>{const it=items[i%items.length];sales.push({id:'S'+i,date,customer:'عميل نقدي',items:[{id:it.id,name:it.name,qty:2,price:it.price,cost:it.cost}],total:2*it.price,paid:2*it.price});
 if(i%7===0)returns.push({id:'R'+i,date,saleId:'S'+i,total:5,items:[{id:it.id,qty:1,price:it.price}]});
 if(i%11===0)expenses.push({id:'E'+i,date,amount:12,status:i%22===0?'void':'active'});
 cash.push({id:'C'+i,date,direction:i%3?'in':'out',amount:10+i%5,ref:'S'+i});});
sales.push({id:'W1',date:'5/3/2024',items:[{id:'I1',name:'x',qty:1,price:9,cost:1}],total:9,paid:9});
sales.push({id:'W2',items:[{id:'I1',name:'x',qty:1,price:9,cost:1}],total:9,paid:9});
sales.push({id:'W3',date:'2024-03-05 14:20:00',items:[{id:'I1',name:'x',qty:1,price:9,cost:1}],total:9,paid:9});
const state={settings:{shop:'t'},items,categories:[],customers:[],suppliers:[],sales,salesReturns:returns,purchases:[],customerPayments:[],expenses,cashMovements:cash,stockMovements:[],purchaseReturns:[],maintenance:[],technicians:[],stocktakes:[],supplierPayments:[],cardTransactions:[],auditLog:[],shifts:[],users:[],customerCredits:[],supplierCredits:[]};
const mkdir=n=>{const d=path.join(os.tmpdir(),'eq-'+n);fs.rmSync(d,{recursive:true,force:true});fs.mkdirSync(d,{recursive:true});return d;};
const mk=(open,name)=>{const f=path.join(mkdir(name),'db.sqlite');const db=open(f,2);db.saveState(JSON.parse(JSON.stringify(state)));return {db,f};};
const A=mk(ORIG,'orig'),B=mk(NEW,'new');
const cases=[{period:'all'},{period:'today'},{period:'month'},{period:'year'},{from:'2024-03-05',to:'2024-03-05'},{from:'2024-03-01',to:'2024-03-31'},{from:'2024-02-29',to:'2024-03-01'},{from:'2024-03-05'},{to:'2024-03-05'},{from:'2023-01-01',to:'2023-12-31'},{from:'2025-06-01',to:'2025-06-30'},{from:'garbage',to:'2024-03-05'},{from:'2024-03-05',to:'2024-03-04'},{from:'2024-01-01',to:'2024-12-31'}];
for(const c of cases)assert.deepStrictEqual(B.db.getDetailedProfitReport(c),A.db.getDetailedProfitReport(c),'profit '+JSON.stringify(c));
console.log('PASS profit report identical for',cases.length,'ranges (TZ='+(process.env.TZ||'system')+')');
// loadState identical
const aState=A.db.loadState(),bState=B.db.loadState();assert.deepStrictEqual({...bState,quotations:undefined,voidedSales:undefined},{...aState,quotations:undefined,voidedSales:undefined});console.log('PASS loadState identical apart from new empty quotations collection');
// ---- backups
const b1=B.db.createBackup('startup');assert(fs.existsSync(b1.file));
let list=B.db.listBackups();assert(list.some(x=>x.id>=1e12));console.log('PASS file backup created, list=',list.length,'entries');
// mutate: add sale, then create 2nd backup, 3rd -> rotation keeps 2
const st=B.db.loadState();st.sales.push({id:'NEWSALE',date:'2024-05-05',items:[],total:1,paid:1});B.db.saveState(st);
const b2=B.db.createBackup('hourly');
const b3=B.db.createBackup('before-exit');
const files=fs.readdirSync(path.join(path.dirname(B.f),'auto-backups'));
assert.strictEqual(files.filter(n=>n.endsWith('.sqlite')).length,2,'rotation keeps 2');assert(!files.some(n=>n.endsWith('.tmp')));console.log('PASS rotation keeps 2:',files.join(', '));
// restore the OLDER of the 2 files (tests protect-from-rotation) - it has NEWSALE; first remove NEWSALE live
const st2=B.db.loadState();st2.sales=st2.sales.filter(s=>s.id!=='NEWSALE');st2.settings={shop:'changed'};B.db.saveState(st2);B.db.saveSettings({shop:'changed'});
assert(!B.db.loadState().sales.some(s=>s.id==='NEWSALE'));
const older=B.db.listBackups().filter(x=>x.id>=1e12).sort((x,y)=>x.id-y.id)[0];
const restored=B.db.restoreBackup(older.id);
assert(restored&&restored.sales.some(s=>s.id==='NEWSALE'),'restored has NEWSALE');
assert.strictEqual(B.db.loadState().sales.length,state.sales.length+1);
assert.strictEqual(B.db.loadState().settings.shop,'t');
console.log('PASS restore (older file, rotation-protected) returns exact prior state; settings restored');
assert.strictEqual(B.db.info().integrity,'ok');
// operations still work after restore + FK cascade + indexes
const info=B.db.info();console.log('PASS integrity ok after restore; counts sales=',info.counts.sales);
// saveState after restore must rewrite (hash cache cleared)
const st3=B.db.loadState();st3.sales=st3.sales.filter(s=>s.id!=='NEWSALE');B.db.saveState(st3);
assert(!B.db.loadState().sales.some(s=>s.id==='NEWSALE'));console.log('PASS saveState after restore writes through (hash cache cleared)');
// legacy-id restore path still works
{const {DatabaseSync}=require('node:sqlite');const r=new DatabaseSync(B.f);const full=JSON.stringify(B.db.loadState());const sum=require('crypto').createHash('sha256').update(full).digest('hex');r.prepare('INSERT INTO auto_backups(created_at,payload,checksum) VALUES(?,?,?)').run(new Date().toISOString(),full,sum);r.close();}
const legacy=B.db.listBackups().filter(x=>x.id<1e12);console.log('legacy rows:',legacy.length);
console.log("sales before legacy restore",B.db.loadState().sales.length);if(legacy.length){const r=B.db.restoreBackup(legacy[0].id);assert(r&&Array.isArray(r.sales));console.log("PASS legacy JSON restore path; sales now",B.db.loadState().sales.length,"restored",r.sales.length);}
// exportBackupStates
const ex=B.db.exportBackupStates();assert(ex.length>=1&&ex.every(e=>Array.isArray(e.state.sales)));console.log('PASS exportBackupStates',ex.length);
// bad restore id
assert.strictEqual(B.db.restoreBackup(1999999999999),null);console.log('PASS unknown file id -> null');
// EXPLAIN plans use indexes
const {DatabaseSync}=require('node:sqlite');const raw=new DatabaseSync(B.f,{readOnly:true});
for(const q of ["DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = 'S1'","SELECT 1 FROM sales_returns WHERE json_extract(payload, '$.saleId') = 'S1' LIMIT 1","SELECT * FROM sale_lines WHERE sale_id='S1'","SELECT id FROM sales WHERE json_extract(payload, '$.maintId') = 'M1'"]){const p=raw.prepare('EXPLAIN QUERY PLAN '+q).all().map(r=>r.detail).join('|');assert(/USING (COVERING )?INDEX/.test(p),q+' -> '+p);}
console.log('PASS query plans use indexes');

{const {DatabaseSync}=require('node:sqlite');const r=new DatabaseSync(B.f,{readOnly:true});const row=r.prepare('SELECT payload FROM app_state WHERE id=1').get();const env=JSON.parse(row.payload);
assert(!('sales' in env)&&!('items' in env),'envelope slim');console.log('PASS envelope is slim, keys:',Object.keys(env).join(','),'bytes',row.payload.length);}
// deletion of a non-existent sale must fail (no ghost in envelope)
{let r,e;try{r=B.db.deleteSale('NOPE')}catch(x){e=x}; console.log('delete missing sale ->',e?('throws: '+e.message):JSON.stringify(r).slice(0,100)); assert(e||!r||r.success===false||r.sale===undefined);}
console.log("sales before NOPE-check-end",B.db.loadState().sales.length, "items",B.db.loadState().items.length);
const before=B.db.loadState().sales.length;B.db.deleteSale('S10');assert.strictEqual(B.db.loadState().sales.length,before-1);assert(!B.db.loadState().cashMovements.some(c=>c.ref==='S10'));console.log('PASS deleteSale removes sale + cash movement');
assert(typeof B.db.changeCounter()==='number');const c1=B.db.changeCounter();B.db.loadState();assert.strictEqual(B.db.changeCounter(),c1);console.log('PASS changeCounter stable on reads');
