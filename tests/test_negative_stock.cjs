// Negative-stock policy: strict by default, allowed only when the shop setting is on.
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE=process.env.EAPOS_USE_NODE_SQLITE||'1';
const {openDatabase}=require('../src/database.cjs');
const f=path.join(os.tmpdir(),'neg-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
const item={id:'I1',name:'لمبة',qty:2,cost:5,avgCost:5,price:10,baseUnit:'قطعة',units:[{name:'علبة',factor:10,price:100}]};
db.saveState({settings:{},items:[item],categories:[],customers:[],suppliers:[{id:'SP1',name:'مورد اختبار'}],sales:[],purchases:[],salesReturns:[],purchaseReturns:[],customerPayments:[],supplierPayments:[],expenses:[],cashMovements:[],stockMovements:[],users:[],auditLog:[],maintenance:[],technicians:[],stocktakes:[],cardTransactions:[],shifts:[],customerCredits:[],supplierCredits:[],voidedSales:[],quotations:[]});
const mk=(id,q)=>({id,date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:10*q,total:10*q,subtotal:10*q,discount:0,items:[{id:'I1',name:'لمبة',qty:q,price:10}]});
assert.throws(()=>db.createSale(mk('S-1',5)),/غير كافية/,'strict by default');
db.saveSettings({allowNegativeStock:true});
db.createSale(mk('S-2',5));
assert.strictEqual(db.loadState().items.find(x=>x.id==='I1').qty,-3,'stock goes negative when allowed');
db.saveSettings({allowNegativeStock:false});
assert.throws(()=>db.createSale(mk('S-3',1)),/غير كافية/,'strict again when switched off');
// The client cannot invent a different conversion factor for a valid unit.
assert.throws(()=>db.createSale({id:'S-4',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:10,total:10,subtotal:10,discount:0,items:[{id:'I1',qty:1,price:10,unit:'علبة',unitFactor:100}]}),/معامل تحويل/);
assert.throws(()=>db.createPurchase({id:'P-1',date:new Date().toISOString(),supplierId:'SP1',pay:'نقدي',paid:10,total:10,subtotal:10,discount:0,items:[{id:'I1',qty:1,cost:10,unit:'علبة',unitFactor:100}]}),/معامل تحويل/);
db.adjustStock({itemId:'I1',qty:20});
db.createSale({id:'S-5',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:100,total:100,subtotal:100,discount:0,items:[{id:'I1',qty:1,price:100,unit:'علبة',unitFactor:10}]});
assert.strictEqual(db.loadState().items.find(x=>x.id==='I1').qty,10,'one carton must deduct exactly its configured ten base pieces');
// Voided invoices retain the original unit definition even after stock returns to zero.
db.createSale({id:'S-6',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:10,total:10,subtotal:10,discount:0,items:[{id:'I1',qty:1,price:10,unit:'قطعة',unitFactor:1}]});
db.voidSale({id:'S-6',user:'اختبار'});
db.adjustStock({itemId:'I1',qty:0});
const itemBeforeUnitEdit=db.loadState().items.find(x=>x.id==='I1');
db.upsertRecord('items',{...itemBeforeUnitEdit,baseUnit:'متر',units:[]});
assert.strictEqual(db.loadState().items.find(x=>x.id==='I1').baseUnit,'قطعة','voided sale history must lock the original unit definition');
console.log('negative stock policy: PASS');
