from pathlib import Path
from playwright.sync_api import sync_playwright
import json, os
ROOT=Path(__file__).resolve().parents[1]
html=(ROOT/'index.html').read_text(encoding='utf-8')
for rel in ['./eapos-pro-update.js','./src/receipt-render.js','./print-designer.js']:
    html=html.replace(f'<script src="{rel}"></script>','')
for rel, source in [('./src/departments.js',(ROOT/'src/departments.js').read_text()),('./src/business-setup.js',(ROOT/'src/business-setup.js').read_text())]:
    html=html.replace(f'<script src="{rel}"></script>', '<script>'+source+'</script>')
html=html.replace("window.addEventListener('load',()=>initStorage(),{once:true});",'')
state={
 'settings':{'shopName':'اختبار','deptOpening':{}},
 'users':[{'id':'U1','username':'owner','name':'مدير','role':'admin','permissions':{'canSell':True,'canPurchase':True,'canReturn':True,'canManageItems':True,'canViewReports':True,'canManageExpenses':True,'canManageSettings':True}}],
 'categories':[{'id':'E','name':'كهرباء','parentId':'','color':'#0ea5e9'},{'id':'P','name':'بويات','parentId':'','color':'#22c55e'}],
 'items':[{'id':'I1','name':'سلك','code':'00000001','barcode':'1','catId':'E','qty':20,'cost':5,'price':10,'min':2}],
 'sales':[],'purchases':[],'salesReturns':[],'purchaseReturns':[],'expenses':[],'cashMovements':[],'cardTransactions':[],
 'stockMovements':[],'stocktakes':[],'customers':[],'suppliers':[],'supplierPayments':[],'customerPayments':[],
 'customerCredits':[],'supplierCredits':[],'quotations':[],'maintenance':[],'technicians':[],'auditLog':[],'shifts':[],'voidedSales':[],'measurementUnits':[]
}
stub="""<script>
const __state=JSON.parse(%s);
window.eaposCurrentUser={id:'U1',username:'owner',name:'مدير',role:'admin',permissions:{canSell:true,canPurchase:true,canReturn:true,canManageItems:true,canViewReports:true,canManageExpenses:true,canManageSettings:true}};
const clone=()=>JSON.parse(JSON.stringify(__state));
window.eaposNative={
 getLicenseStatus:async()=>({activated:true}),getAuthStatus:async()=>({authenticated:true,hasAdmin:true}),loadState:async()=>clone(),getInfo:async()=>({path:'test.sqlite',integrity:'ok',schemaVersion:2}),
 saveSettings:async s=>{__state.settings=s;return {saved:true}},
 updateDepartmentOpening:async x=>{__state.settings.deptOpening??={};__state.settings.deptOpening[x.deptId]=x.amount;let c=__state.categories.find(z=>z.id===x.deptId);c.openingCash=x.amount;return {category:c,settings:__state.settings}},
 upsertRecord:async(k,r)=>{__state[k]??=[];let i=__state[k].findIndex(x=>x.id===r.id);if(i<0)__state[k].push(r);else __state[k][i]=r;return clone()},
 createCashMovement:async m=>{__state.cashMovements.push(m);return clone()},
 createDepartmentTransfer:async t=>{__state.cashMovements.push({id:'OUT-'+t.id,transferId:t.id,deptId:t.fromDeptId,direction:'out',amount:t.amount,createdBy:'مدير',date:t.date},{id:'IN-'+t.id,transferId:t.id,deptId:t.toDeptId,direction:'in',amount:t.amount,createdBy:'مدير',date:t.date});return {movements:[]}},
 createExpense:async e=>{e.status='active';__state.expenses.push(e);__state.cashMovements.push({id:'C-'+e.id,ref:e.id,deptId:e.deptId||'__general',direction:'out',amount:e.amount,createdBy:'مدير',date:e.date});return clone()},
 updateExpense:async e=>{let x=__state.expenses.find(z=>z.id===e.id);Object.assign(x,e);return clone()},
 voidExpense:async id=>{let x=__state.expenses.find(z=>z.id===id);x.status='void';return clone()},
 __held:[],listHeldSales:async()=>JSON.parse(JSON.stringify(window.eaposNative.__held)),saveHeldSale:async h=>{window.eaposNative.__held.push(h);return h},deleteHeldSale:async id=>{window.eaposNative.__held=window.eaposNative.__held.filter(x=>x.id!==id);return {ok:true}},
 listPrinters:async()=>[],getDetailedProfitReport:async()=>({}),saveState:async s=>{Object.assign(__state,s);return clone()}
};
</script>""" % json.dumps(json.dumps(state,ensure_ascii=False))
AR=str.maketrans('٠١٢٣٤٥٦٧٨٩','0123456789')
def held_count(page): return page.locator('#heldCount').inner_text().translate(AR)
errs=[]
with sync_playwright() as p:
    args={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    chromium=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if chromium: args['executable_path']=chromium
    browser=p.chromium.launch(**args); page=browser.new_page(viewport={'width':1440,'height':1000})
    page.on('pageerror',lambda e:errs.append(str(e)))
    page.on('dialog',lambda d:d.accept())
    page.set_content(html.replace('<head>','<head>'+stub,1),wait_until='load')
    page.evaluate('()=>initStorage()'); page.wait_for_timeout(500)
    page.evaluate("()=>go('sales')"); page.wait_for_timeout(200)
    # department buttons toggle open/closed
    assert page.locator('#saleResults button').count()==0,'results start hidden'
    chip=page.locator('#saleDepartmentFilters .eapos-dept-chip',has_text='كهرباء')
    chip.click(); page.wait_for_timeout(100)
    assert page.locator('#saleResults button').count()==1,'first click opens the department items'
    page.locator('#saleDepartmentFilters .eapos-dept-chip',has_text='كهرباء').click(); page.wait_for_timeout(100)
    assert page.locator('#saleResults button').count()==0,'second click hides them again'
    page.locator('#saleDepartmentFilters .eapos-dept-chip',has_text='كل الأقسام').click(); page.wait_for_timeout(100)
    assert page.locator('#saleResults button').count()>=1,'all departments opens'
    page.locator('#saleDepartmentFilters .eapos-dept-chip',has_text='كل الأقسام').click(); page.wait_for_timeout(100)
    assert page.locator('#saleResults button').count()==0,'all departments toggles closed'
    # hold -> list -> resume keeps cart, hold -> cancel removes
    page.evaluate("()=>{addCart('I1');addCart('I1');$('saleCustomer').value='أحمد'}")
    page.click('#holdSaleBtn'); page.wait_for_timeout(200)
    assert page.evaluate("()=>cart.length")==0,'cart cleared after hold'
    assert held_count(page)=='1'
    assert page.evaluate("()=>db.sales.length")==0 and page.evaluate("()=>db.items[0].qty")==20,'hold has no stock/sales effect'
    page.click('#heldListBtn'); page.wait_for_timeout(200)
    assert 'أحمد' in page.locator('#modalBody').inner_text()
    page.locator('#modalBody button',has_text='استكمال').click(); page.wait_for_timeout(300)
    assert page.evaluate("()=>cart.length")==1 and page.evaluate("()=>cart[0].qty")==2
    assert page.locator('#saleCustomer').input_value()=='أحمد'
    assert held_count(page)=='0','resumed hold is removed'
    page.click('#holdSaleBtn'); page.wait_for_timeout(200)
    page.click('#heldListBtn'); page.wait_for_timeout(200)
    page.locator('#modalBody button',has_text='إلغاء').click(); page.wait_for_timeout(300)
    assert held_count(page)=='0','cancelled hold is removed'
    browser.close()
assert not errs, errs
print('PASS held invoices and department toggle UI')
