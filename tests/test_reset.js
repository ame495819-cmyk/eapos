'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE='1';
const {openDatabase}=require(path.resolve(__dirname,'..','src','database.cjs'));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eapos-reset-'));
const f=path.join(dir,'db.sqlite');
const db=openDatabase(f,2);
db.saveState({settings:{shop:'x'},items:[{id:'I1',name:'سلعة',cost:5,price:9,qty:50,baseUnit:'قطعة',units:[]}],categories:[{id:'C1',name:'قسم'}],customers:[{id:'CU1',name:'عميل'}],suppliers:[{id:'SU1',name:'مورد'}]});
db.createSale({id:'S1',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',subtotal:18,total:18,paid:18,items:[{id:'I1',name:'سلعة',qty:2,price:9,cost:5,unit:'قطعة',unitFactor:1}]});
let st=db.loadState();
assert(st.sales.length===1);
const unitsBefore=st.measurementUnits.length;
// bad input
assert.throws(()=>db.resetData({scope:'all'}),/التأكيد/);
assert.throws(()=>db.resetData({scope:'nope',confirm:'تصفير'}),/نطاق/);
assert.strictEqual(db.loadState().sales.length,1);
// transactions only, keep stock
let r=db.resetData({scope:'transactions',confirm:'تصفير'});
st=db.loadState();
assert(r.reset);assert.strictEqual(st.sales.length,0);assert.strictEqual(st.stockMovements.length,0);
assert.strictEqual(st.items.length,1);assert.strictEqual(st.items[0].qty,48);
assert.strictEqual(st.customers.length,1);assert.strictEqual(st.measurementUnits.length,unitsBefore);
assert(st.auditLog.some(a=>a.action==='data_reset'));
assert(db.listBackups().some(b=>b.id>0),'safety backup taken');
// zero stock
db.resetData({scope:'transactions',zeroStock:true,confirm:'تصفير'});
assert.strictEqual(db.loadState().items[0].qty,0);
// all
db.resetData({scope:'all',confirm:'تصفير'});
st=db.loadState();
assert.strictEqual(st.items.length,0);assert.strictEqual(st.customers.length,0);assert.strictEqual(st.suppliers.length,0);assert.strictEqual(st.categories.length,0);
assert.strictEqual(st.measurementUnits.length,unitsBefore);
// still usable after reset
db.upsertRecord('items',{id:'I2',name:'جديد',cost:1,price:2,qty:3,baseUnit:'قطعة',units:[]});
assert.strictEqual(db.loadState().items.length,1);
// persists across reopen
const db2=openDatabase(f,2);assert.strictEqual(db2.loadState().sales.length,0);
// reset and scheduled backups share one strict two-file retention limit
for(let i=0;i<4;i++)db2.createBackup('hourly');
const retained=fs.readdirSync(dir,{recursive:true}).filter(n=>/\.sqlite$/.test(String(n))&&/eapos-\d{13}/.test(String(n)));
assert.strictEqual(retained.length,2,'reset and scheduled backups share the newest-two retention policy');
console.log('PASS data reset (scopes, stock zeroing, safety backup, units kept, reopen)');
// retention: many same-day copies collapse to the newest 2
{
  const d3=fs.mkdtempSync(path.join(os.tmpdir(),'eapos-ret-'));const db3=openDatabase(path.join(d3,'db.sqlite'),2);
  db3.saveState({settings:{},items:[],categories:[],customers:[],suppliers:[]});
  for(let i=0;i<20;i++)db3.createBackup('hourly');
  const n=fs.readdirSync(d3,{recursive:true}).filter(x=>/\.sqlite$/.test(String(x))&&/eapos-\d{13}/.test(String(x))).length;
  assert.strictEqual(n,2,'retention keeps newest 2 same-day copies, got '+n);
  console.log('PASS backup retention');
}
// audit actor
{
  const d4=fs.mkdtempSync(path.join(os.tmpdir(),'eapos-aud-'));const db4=openDatabase(path.join(d4,'db.sqlite'),2);
  db4.saveState({settings:{},items:[{id:'I1',name:'س',cost:1,price:2,qty:10,baseUnit:'قطعة',units:[]}],categories:[],customers:[],suppliers:[]});
  db4.setAuditActor({name:'أحمد',username:'ahmed'});
  db4.createSale({id:'SA1',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',subtotal:2,total:2,paid:2,items:[{id:'I1',name:'س',qty:1,price:2,cost:1,unit:'قطعة',unitFactor:1}]});
  db4.resetData({scope:'transactions',confirm:'تصفير'});
  const log=db4.loadState().auditLog;
  assert(log.some(a=>a.action==='sale_created'&&a.by==='أحمد'),'sale audit has actor');
  assert(log.some(a=>a.action==='data_reset'&&a.by==='أحمد'),'reset audit has actor');
  console.log('PASS audit actor');
}
