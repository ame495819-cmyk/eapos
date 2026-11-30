// Customer/supplier opening balances: allocated first by payments, never counted as sales/purchases.
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE=process.env.EAPOS_USE_NODE_SQLITE||'1';
const {openDatabase}=require('../src/database.cjs');
const f=path.join(os.tmpdir(),'opening-test.sqlite');for(const s of['','-wal','-shm'])try{fs.unlinkSync(f+s)}catch{}
const db=openDatabase(f,2);
const empty=()=>({settings:{},items:[],categories:[],customers:[],suppliers:[],sales:[],purchases:[],salesReturns:[],purchaseReturns:[],customerPayments:[],supplierPayments:[],expenses:[],cashMovements:[],stockMovements:[],users:[],auditLog:[],maintenance:[],technicians:[],stocktakes:[],cardTransactions:[],shifts:[],customerCredits:[],supplierCredits:[],voidedSales:[],quotations:[]});
db.saveState(empty());
const now=()=>new Date().toISOString();
const find=(k,id)=>db.loadState()[k].find(x=>x.id===id);

// --- customers
db.upsertRecord('customers',{id:'C1',name:'أحمد',openingBalance:500});
assert.strictEqual(find('customers','C1').openingBalance,500);
assert.strictEqual(find('customers','C1').openingPaid,0);
// client may not forge openingPaid
db.upsertRecord('customers',{id:'C1',name:'أحمد',openingBalance:500,openingPaid:500});
assert.strictEqual(find('customers','C1').openingPaid,0,'openingPaid cannot be set by a generic save');
assert.throws(()=>db.upsertRecord('customers',{id:'C9',name:'x',openingBalance:-5}),/غير سالب/);

let r=db.createCustomerPayment({id:'CP1',customer:'أحمد',amount:200,date:now()});
assert.strictEqual(r.updatedCustomer.openingPaid,200);
assert.deepStrictEqual(r.customerPayment.allocations,[{invoiceId:'OPENING',amount:200}]);
assert.ok(!r.customerCredit,'no advance credit while opening debt remains');
assert.throws(()=>db.upsertRecord('customers',{id:'C1',name:'أحمد',openingBalance:100}),/المسدد/,'cannot lower below what was paid');
db.upsertRecord('customers',{id:'C1',name:'أحمد',openingBalance:350}); // may lower down to paid amount
r=db.createCustomerPayment({id:'CP2',customer:'أحمد',amount:400,date:now()});
assert.strictEqual(find('customers','C1').openingPaid,350);
assert.ok(r.customerCredit&&Math.abs(r.customerCredit.amount-250)<1e-9,'overpayment beyond all debts becomes advance credit');
assert.strictEqual(db.loadState().sales.length,0,'opening balance creates no sales');

// --- suppliers
db.upsertRecord('suppliers',{id:'S1',name:'مورد',openingBalance:1000});
let p=db.createSupplierPayment({id:'SP1',supplierId:'S1',amount:400,date:now()});
assert.strictEqual(p.updatedSupplier.openingPaid,400);
assert.throws(()=>db.createSupplierPayment({id:'SP2',supplierId:'S1',amount:700,date:now()}),/أكبر من إجمالي المديونية/);
assert.strictEqual(find('suppliers','S1').openingPaid,400,'failed payment changes nothing');
db.createSupplierPayment({id:'SP3',supplierId:'S1',amount:600,date:now()});
assert.strictEqual(find('suppliers','S1').openingPaid,1000);
assert.strictEqual(db.loadState().purchases.length,0,'opening balance creates no purchases');
const audits=db.loadState().auditLog.filter(a=>a.action==='party_opening_balance');
assert.ok(audits.length>=2,'opening balance changes are audited');
console.log('opening balances: PASS');
