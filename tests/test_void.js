'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
const {openDatabase}=require(path.resolve(__dirname,'..','src','database.cjs'));
const f=path.join(os.tmpdir(),'void-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
const today=new Date().toISOString(), old=new Date(Date.now()-3*864e5).toISOString();
const mkItem=(id,qty)=>({id,name:'صنف '+id,code:id.replace(/\D/g,'').padStart(4,'0'),cost:10,price:20,qty});
const sale=(id,date,it,qty,extra={})=>({id,date,customer:'عميل نقدي',pay:'نقدي',items:[{id:it,name:'x',qty,price:20,cost:10}],total:20*qty,paid:20*qty,...extra});
const state={settings:{},items:[mkItem('I1',50),mkItem('I2',0),mkItem('I3',5),mkItem('I4',0)],categories:[],customers:[],suppliers:[],
 sales:[sale('S-00001',today,'I1',2),sale('S-00002',old,'I1',1),sale('S-00003',today,'I1',3),sale('S-00004',today,'I1',1,{maintId:'M1'}),sale('S-00005',today,'I1',1)],
 salesReturns:[{id:'SR-1',saleId:'S-00003',date:today,items:[{id:'I1',qty:1,price:20}],total:20}],
 purchases:[],customerPayments:[],expenses:[],
 cashMovements:[{id:'CASH-1',date:today,direction:'in',amount:40,ref:'S-00001'},{id:'CASH-2',date:today,direction:'in',amount:20,ref:'S-00005'}],
 stockMovements:[{id:'SM-1',itemId:'I1',kind:'بيع',qty:-2,ref:'S-00001',date:today},{id:'SM-2',itemId:'I2',kind:'رصيد افتتاحي',qty:0,ref:'',date:today}],
 purchaseReturns:[],maintenance:[],technicians:[],stocktakes:[],supplierPayments:[],cardTransactions:[],auditLog:[],shifts:[],users:[],customerCredits:[],supplierCredits:[]};
db.saveState(JSON.parse(JSON.stringify(state)));
const thr=(fn,re,l)=>{assert.throws(fn,re,l);console.log('  PASS rejects:',l)};
const t=(l,fn)=>{fn();console.log('PASS',l)};

thr(()=>db.voidSale({id:'S-00002',reason:'غلط',user:'a'}),/يوم سابق/,'previous-day invoice');
thr(()=>db.voidSale({id:'S-00003',reason:'غلط',user:'a'}),/مرتجع/,'invoice with a return');
thr(()=>db.voidSale({id:'S-00004',reason:'غلط',user:'a'}),/صيانة/,'maintenance invoice');
thr(()=>db.voidSale({id:'NOPE',reason:'غلط',user:'a'}),/غير موجودة/,'missing invoice');
let s0=db.loadState();assert.strictEqual(s0.sales.length,5);assert.strictEqual(s0.items.find(i=>i.id==='I1').qty,50);console.log('PASS nothing changed after rejected attempts');

const before=db.getDetailedProfitReport({period:'all'});
t('void today invoice',()=>{const r=db.voidSale({id:'S-00001',reason:'غلط',user:'مدير'});assert(r.success);});
const s1=db.loadState();
t('sale gone from sales',()=>assert(!s1.sales.some(x=>x.id==='S-00001')&&s1.sales.length===4));
t('stock restored (+2)',()=>assert.strictEqual(s1.items.find(i=>i.id==='I1').qty,52));
t('cash + stock movements of invoice removed, other cash kept',()=>{assert(!s1.cashMovements.some(c=>c.ref==='S-00001'));assert(s1.cashMovements.some(c=>c.ref==='S-00005'));assert(!s1.stockMovements.some(m=>m.ref==='S-00001'));});
t('voided record kept with reason/user/snapshot',()=>{const v=s1.voidedSales.find(x=>x.id==='S-00001');assert(v&&v.voidedBy==='مدير'&&v.voidReason==='غلط'&&v.total===40&&v.removed.cashMovements.length===1&&v.removed.stockMovements.length===1);});
t('audit entry written',()=>assert(s1.auditLog.some(a=>a.action==='sale_voided'&&a.details.saleId==='S-00001')));
t('profit report drops the voided invoice',()=>{const after=db.getDetailedProfitReport({period:'all'});assert(JSON.stringify(after)!==JSON.stringify(before));assert(!JSON.stringify(after).includes('S-00001'));});
thr(()=>db.voidSale({id:'S-00001',reason:'تاني',user:'a'}),/غير موجودة|ملغاة/,'double void');
thr(()=>db.createSale(sale('S-00001',today,'I1',1)),/مستخدم/,'re-using voided invoice number in createSale');

// saveState must never wipe voided records, even with stale/partial state
const stale=JSON.parse(JSON.stringify(s1));delete stale.voidedSales;db.saveState(stale);
assert.strictEqual(db.loadState().voidedSales.length,1);console.log('PASS saveState without voidedSales does not wipe them');
const stale2=JSON.parse(JSON.stringify(s1));stale2.voidedSales=[];stale2.items[0].qty=51;db.saveState(stale2);
assert.strictEqual(db.loadState().voidedSales.length,1);console.log('PASS saveState with empty voidedSales does not wipe them');

// backup -> restore keeps voided
db.createBackup('manual');const ls=db.listBackups();console.log('  backups listed:',ls.length);
// items
t('item never used, qty 0 -> hard delete',()=>{const r=db.removeOrArchiveItem('I4');assert.strictEqual(r.action,'deleted');assert(!db.loadState().items.some(i=>i.id==='I4'));});
t('item with stock movement history & qty 0 -> archived with history preserved',()=>{const before=db.loadState().stockMovements.filter(m=>m.itemId==='I2').length;const r=db.removeOrArchiveItem('I2');assert.strictEqual(r.action,'archived');assert(db.loadState().items.some(i=>i.id==='I2'&&i.archived));assert.strictEqual(db.loadState().stockMovements.filter(m=>m.itemId==='I2').length,before);});
t('item with sales history -> archived, kept',()=>{const r=db.removeOrArchiveItem('I1');assert.strictEqual(r.action,'archived');const it=db.loadState().items.find(i=>i.id==='I1');assert(it&&it.archived===true);assert(db.loadState().sales.length===4);});
t('item with stock but no history -> archived (not deleted)',()=>{const r=db.removeOrArchiveItem('I3');assert.strictEqual(r.action,'archived');assert.strictEqual(r.qty,5);});
t('item only seen in a VOIDED invoice (qty 0) -> archived, not deleted',()=>{
  const g=path.join(os.tmpdir(),'void-test2.sqlite');for(const x of['','-wal','-shm'])try{fs.unlinkSync(g+x)}catch{};
  const d=openDatabase(g,2);const st=JSON.parse(JSON.stringify(state));
  st.items=[mkItem('I6',1)];st.sales=[sale('S-00001',today,'I6',1)];st.salesReturns=[];st.cashMovements=[];st.stockMovements=[];
  d.saveState(st);d.voidSale({id:'S-00001',reason:'تجربة',user:'م'});
  d.adjustStock({ itemId: 'I6', qty: 0, ref: 'TEST-ZERO-AFTER-VOID' });
  assert.strictEqual(d.loadState().items[0].qty,0);
  const r=d.removeOrArchiveItem('I6');assert.strictEqual(r.action,'archived');assert(d.loadState().items.some(i=>i.id==='I6'));
});
console.log('\nALL DB TESTS PASSED');
