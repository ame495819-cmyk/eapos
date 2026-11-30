// Negative-stock policy: strict by default, allowed only when the shop setting is on.
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE=process.env.EAPOS_USE_NODE_SQLITE||'1';
const {openDatabase}=require('../src/database.cjs');
const f=path.join(os.tmpdir(),'neg-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
const item={id:'I1',name:'لمبة',qty:2,cost:5,avgCost:5,price:10,baseUnit:'قطعة',units:[]};
db.saveState({settings:{},items:[item],categories:[],customers:[],suppliers:[],sales:[],purchases:[],salesReturns:[],purchaseReturns:[],customerPayments:[],supplierPayments:[],expenses:[],cashMovements:[],stockMovements:[],users:[],auditLog:[],maintenance:[],technicians:[],stocktakes:[],cardTransactions:[],shifts:[],customerCredits:[],supplierCredits:[],voidedSales:[],quotations:[]});
const mk=(id,q)=>({id,date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:10*q,total:10*q,subtotal:10*q,discount:0,items:[{id:'I1',name:'لمبة',qty:q,price:10}]});
assert.throws(()=>db.createSale(mk('S-1',5)),/غير كافية/,'strict by default');
db.saveSettings({allowNegativeStock:true});
db.createSale(mk('S-2',5));
assert.strictEqual(db.loadState().items.find(x=>x.id==='I1').qty,-3,'stock goes negative when allowed');
db.saveSettings({allowNegativeStock:false});
assert.throws(()=>db.createSale(mk('S-3',1)),/غير كافية/,'strict again when switched off');
console.log('negative stock policy: PASS');
