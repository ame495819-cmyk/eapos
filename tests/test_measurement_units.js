'use strict';
const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
process.env.EAPOS_USE_NODE_SQLITE='1';
const {openDatabase}=require(path.resolve(__dirname,'..','src','database.cjs'));
const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'eapos-mu-')),'db.sqlite');
const db=openDatabase(f,2);
const base={settings:{},items:[{id:'WIRE',name:'سلك',cost:0,price:0,qty:50,baseUnit:'متر',units:[{name:'لفة',factor:100,price:900,cost:700},{name:'حزمة',factor:1}]}],categories:[],customers:[],suppliers:[],sales:[],salesReturns:[],purchases:[],purchaseReturns:[],customerPayments:[],expenses:[],cashMovements:[],stockMovements:[],maintenance:[],technicians:[],stocktakes:[],supplierPayments:[],cardTransactions:[],auditLog:[],shifts:[],users:[],customerCredits:[],supplierCredits:[]};
db.saveState(base);
let st=db.loadState();
const names=st.measurementUnits.map(u=>u.name);
['قطعة','كرتونة','متر','لفة','لتر','طن'].forEach(n=>assert(names.includes(n),'default unit missing '+n));
// add
db.upsertRecord('measurementUnits',{id:'MU-T1',name:'  وحدة اختبار  ',isActive:true});
st=db.loadState();assert(st.measurementUnits.find(u=>u.id==='MU-T1').name==='وحدة اختبار');
// duplicate (case/space-insensitive)
assert.throws(()=>db.upsertRecord('measurementUnits',{id:'MU-T2',name:'وحدة اختبار'}),/موجودة/);
db.upsertRecord('measurementUnits',{id:'MU-E1',name:'Box'});
assert.throws(()=>db.upsertRecord('measurementUnits',{id:'MU-E2',name:' box '}),/موجودة/);
// rename
db.upsertRecord('measurementUnits',{...db.loadState().measurementUnits.find(u=>u.id==='MU-T1'),name:'وحدة معدلة'});
assert(db.loadState().measurementUnits.find(u=>u.id==='MU-T1').name==='وحدة معدلة');
// disable keeps record
db.upsertRecord('measurementUnits',{...db.loadState().measurementUnits.find(u=>u.id==='MU-T1'),isActive:false});
assert.strictEqual(db.loadState().measurementUnits.find(u=>u.id==='MU-T1').isActive,false);
// delete unused
db.deleteMeasurementUnit('MU-T1');
assert(!db.loadState().measurementUnits.some(u=>u.id==='MU-T1'));
// delete used (base unit of item + extra unit) must be rejected
const idOf=n=>db.loadState().measurementUnits.find(u=>u.name===n).id;
assert.throws(()=>db.deleteMeasurementUnit(idOf('متر')),/مستخدمة/);
assert.throws(()=>db.deleteMeasurementUnit(idOf('لفة')),/مستخدمة/);
// delete unit used in a sale line must be rejected
db.upsertRecord('measurementUnits',{id:'MU-S1',name:'حزمة'});
const wireForSale = db.loadState().items.find(x => x.id === 'WIRE');
db.upsertRecord('items', { ...wireForSale, units: [...(wireForSale.units || []), { name: 'حزمة', factor: 1 }] });
db.createSale({id:'S-MU-1',date:new Date().toISOString(),customer:'عميل نقدي',pay:'نقدي',subtotal:9,total:9,paid:9,items:[{id:'WIRE',name:'سلك',qty:1,price:9,cost:0,unit:'حزمة',unitFactor:1}]});
assert.throws(()=>db.deleteMeasurementUnit('MU-S1'),/مستخدمة/);
// legacy units preserved and seeded on reopen
const db2=openDatabase(f,2);
assert(db2.loadState().measurementUnits.some(u=>u.name==='حزمة'));
console.log('PASS measurement units dictionary');
