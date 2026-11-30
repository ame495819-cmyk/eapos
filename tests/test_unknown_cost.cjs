// Unknown cost must be flagged as "incomplete profit", never silently reported as full profit.
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE=process.env.EAPOS_USE_NODE_SQLITE||'1';
const {openDatabase}=require('../src/database.cjs');
const f=path.join(os.tmpdir(),'unk-cost-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
const items=[
  {id:'K',name:'صنف معروف التكلفة',qty:10,cost:6,avgCost:6,price:10,baseUnit:'قطعة',units:[]},
  {id:'U',name:'صنف بدون تكلفة',qty:10,cost:0,price:10,baseUnit:'قطعة',units:[]}
];
db.saveState({settings:{},items,categories:[],customers:[],suppliers:[],sales:[],purchases:[],salesReturns:[],purchaseReturns:[],customerPayments:[],supplierPayments:[],expenses:[],cashMovements:[],stockMovements:[],users:[],auditLog:[],maintenance:[],technicians:[],stocktakes:[],cardTransactions:[],shifts:[],customerCredits:[],supplierCredits:[],voidedSales:[],quotations:[]});
const mk=(id,itemId)=>({id,date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',paid:10,total:10,subtotal:10,discount:0,items:[{id:itemId,name:itemId,qty:1,price:10}]});

db.createSale(mk('S-1','K'));
let r=db.getDetailedProfitReport({period:'all'});
assert.strictEqual(r.profitComplete,true,'known cost => complete');
assert.strictEqual(r.unknownCostLines,0);
assert.strictEqual(r.grossProfit,4);
assert(r.lines.every(l=>l.costUnknown===false));

db.createSale(mk('S-2','U'));
r=db.getDetailedProfitReport({period:'all'});
assert.strictEqual(r.profitComplete,false,'unknown cost => incomplete');
assert.strictEqual(r.unknownCostLines,1);
assert.strictEqual(r.unknownCostRevenue,10);
assert.deepStrictEqual(r.unknownCostItems,['صنف بدون تكلفة']);
assert.strictEqual(r.lines.find(l=>l.saleId==='S-2').costUnknown,true);
assert.strictEqual(r.lines.find(l=>l.saleId==='S-1').costUnknown,false);
assert.strictEqual(r.grossProfit,14,'numbers themselves are unchanged (flag only)');
console.log('unknown cost flag: PASS');
