// Held invoices: stored separately, zero accounting effect, cleared on reset.
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE=process.env.EAPOS_USE_NODE_SQLITE||'1';
const {openDatabase}=require('../src/database.cjs');
const f=path.join(os.tmpdir(),'held-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
db.saveState({settings:{},items:[{id:'I1',name:'لمبة',qty:5,cost:5,avgCost:5,price:10,baseUnit:'قطعة',units:[]}],categories:[],customers:[],suppliers:[],sales:[],purchases:[],salesReturns:[],purchaseReturns:[],customerPayments:[],supplierPayments:[],expenses:[],cashMovements:[],stockMovements:[],users:[],auditLog:[],maintenance:[],technicians:[],stocktakes:[],cardTransactions:[],shifts:[],customerCredits:[],supplierCredits:[],voidedSales:[],quotations:[]});
const snap=()=>{const s=db.loadState();return JSON.stringify({q:s.items.map(i=>i.qty),sales:s.sales.length,cash:s.cashMovements.length,mv:s.stockMovements.length,cust:s.customers.length});};
const before=snap();
const held={id:'H-1',customer:'أحمد',discountVal:5,discountType:'amount',items:[{id:'I1',name:'لمبة',qty:2,price:10}]};
const rec=db.saveHeldSale(held);
assert.strictEqual(rec.total,20);
assert.strictEqual(db.listHeldSales().length,1);
assert.strictEqual(snap(),before,'holding has no stock/cash/sales/customer effect');
assert.throws(()=>db.saveHeldSale({id:'H-2',items:[]}),/بدون أصناف/);
assert.throws(()=>db.saveHeldSale({id:'H-3',items:[{id:'I1',qty:0,price:1}]}),/غير صحيحة/);
db.saveHeldSale({...held,items:[{id:'I1',name:'لمبة',qty:3,price:10}]});
assert.strictEqual(db.listHeldSales().length,1,'same id updates in place');
assert.strictEqual(db.listHeldSales()[0].total,30);
assert.deepStrictEqual(db.deleteHeldSale('H-1','resumed'),{ok:true,removed:true});
assert.strictEqual(db.listHeldSales().length,0);
assert.deepStrictEqual(db.deleteHeldSale('nope','cancelled'),{ok:true,removed:false});
const actions=db.loadState().auditLog.map(a=>a.action);
assert(actions.includes('sale_held')&&actions.includes('held_sale_resumed'),'audited');
for(let i=0;i<50;i++)db.saveHeldSale({id:'X'+i,items:[{id:'I1',qty:1,price:1}]});
assert.throws(()=>db.saveHeldSale({id:'X-over',items:[{id:'I1',qty:1,price:1}]}),/للحد الأقصى/);
db.resetData({scope:'transactions',confirm:'تصفير'});
assert.strictEqual(db.listHeldSales().length,0,'reset clears held carts');
console.log('held sales: PASS');
