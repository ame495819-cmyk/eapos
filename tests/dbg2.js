const path=require('path'),fs=require('fs'),os=require('os'),assert=require('assert');
const {openDatabase}=require(path.resolve(__dirname,'..','src','database.cjs'));
const f=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'d-')),'e.sqlite');const db=openDatabase(f,2);
db.saveState({settings:{},items:[{id:'I1',name:'a',qty:5,cost:1,price:2}],sales:[{id:'S1',date:'2024-05-05',items:[],total:2,paid:2}],suppliers:[{id:'SUP1',name:'مورد اختبار',archived:false}],purchases:[]});
db.saveState({settings:{},items:[{id:'I1',name:'a',qty:5,cost:1,price:2}],sales:[{id:'S1',date:'2024-05-05',items:[],total:2,paid:2}],suppliers:[{id:'SUP1',name:'مورد اختبار',archived:false}],purchases:[{id:'P1',supplierId:'SUP1',date:'2024-05-05',items:[],total:1,paid:1}]});
const fns=Object.keys(db).filter(k=>/^delete/.test(k));console.log('delete fns:',fns.join(','));
for(const fn of fns){try{db[fn]('NOPE')}catch(e){}
 const st=db.loadState();assert.strictEqual(st.sales.length,1,fn+' wiped sales');assert.strictEqual(st.purchases.length,1,fn+' wiped purchases');assert.strictEqual(st.items.length,1,fn+' wiped items');}
console.log('PASS deleting a missing record never wipes data');
