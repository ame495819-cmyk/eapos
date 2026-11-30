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
 listPrinters:async()=>[],getDetailedProfitReport:async()=>({}),saveState:async s=>{Object.assign(__state,s);return clone()}
};
</script>""" % json.dumps(json.dumps(state,ensure_ascii=False))
errs=[]
with sync_playwright() as p:
    args={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    chromium=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if chromium: args['executable_path']=chromium
    browser=p.chromium.launch(**args); page=browser.new_page(viewport={'width':1440,'height':1000})
    page.on('pageerror',lambda e:errs.append(str(e)))
    page.set_content(html.replace('<head>','<head>'+stub,1),wait_until='load')
    page.evaluate('()=>initStorage()'); page.wait_for_timeout(500)
    page.evaluate("()=>{go('items');openItem();$('iCat').value='P';itemCatChanged();closeModal();openItem();}")
    assert page.locator('#iCat').input_value()=='P','last selected department must be remembered'
    page.evaluate('()=>closeModal()')
    page.evaluate("()=>openCategories()")
    page.fill('#catName','دهانات جديدة'); page.fill('#catOpeningCash','250')
    page.evaluate('()=>addCategory()'); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.categories.some(x=>x.name==='دهانات جديدة')")
    new_id=page.evaluate("()=>db.categories.find(x=>x.name==='دهانات جديدة').id")
    assert page.evaluate("id=>db.settings.deptOpening[id]",new_id)==250
    page.evaluate("()=>editDepartmentCash('E')")
    page.fill('#deptOpeningValue','400'); page.evaluate("()=>saveDepartmentOpening('E')"); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.settings.deptOpening.E")==400
    page.evaluate("()=>editDepartmentName('E')")
    page.fill('#deptNameValue','كهرباء معدلة'); page.evaluate("()=>saveDepartmentName('E')"); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.categories.find(x=>x.id==='E').name")== 'كهرباء معدلة'
    page.evaluate("()=>{go('cashbox');openCashMovement()}")
    assert page.locator('#cmDept').count()==1
    page.select_option('#cmDept','E'); page.fill('#cmDesc','إيداع'); page.fill('#cmAmount','25')
    page.evaluate('()=>saveCashMovement()'); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.cashMovements.some(x=>x.deptId==='E'&&x.amount===25)")
    page.evaluate('()=>openDepartmentTransfer()')
    page.select_option('#deptTransferFrom','E'); page.select_option('#deptTransferTo','P'); page.fill('#deptTransferAmount','10')
    page.evaluate('()=>saveDepartmentTransfer()'); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.cashMovements.some(x=>x.transferId)")
    page.evaluate("()=>{openExpense();$('eDesc').value='إيجار';$('eAmount').value='50';$('eDate').value='2026-11-30';$('eDept').value='P';saveExpense()}")
    page.wait_for_timeout(100)
    assert page.evaluate("()=>db.expenses.some(x=>x.deptId==='P')")
    page.evaluate("()=>editExpense(0)")
    assert page.locator('#eDept').count()==1
    page.select_option('#eDept','E'); page.evaluate('()=>saveExpenseEdit(0)'); page.wait_for_timeout(100)
    assert page.evaluate("()=>db.expenses[0].deptId")== 'E'
    assert page.locator('#eaposHomeDepartmentPanel').count()==1
    # Negative-stock sale policy: default strict, toggle persists through saveSettings and re-syncs on screen
    page.evaluate("()=>go('settings')"); page.wait_for_timeout(100)
    assert page.locator('#allowNegativeStock').count()==1
    assert page.locator('#allowNegativeStock').input_value()=='no'
    page.evaluate("()=>{const s=$('allowNegativeStock');s.value='yes';s.dispatchEvent(new Event('change',{bubbles:true}))}")
    page.evaluate('()=>saveSettings()'); page.wait_for_timeout(200)
    assert page.evaluate("()=>db.settings.allowNegativeStock===true"), 'negative-stock setting must be saved'
    page.evaluate("()=>go('home')"); page.evaluate("()=>go('settings')"); page.click('body'); page.wait_for_timeout(100)
    assert page.locator('#allowNegativeStock').input_value()=='yes'
    # Opening balances for customers/suppliers: field exists, saves, and shows up in dues without creating sales/purchases
    page.evaluate("()=>openCustomer()"); assert page.locator('#cOpening').count()==1
    page.fill('#cName','محمد'); page.fill('#cOpening','250')
    page.evaluate("()=>saveCustomer('')"); page.wait_for_timeout(200)
    assert page.evaluate("()=>db.customers.find(x=>x.name==='محمد').openingBalance")==250
    assert page.evaluate("()=>customerDueByName('محمد').due")==250
    page.evaluate("()=>openSupplier()"); assert page.locator('#spOpening').count()==1
    page.fill('#spName','مورد الأمل'); page.fill('#spOpening','400')
    page.evaluate("()=>saveSupplier('')"); page.wait_for_timeout(200)
    sid=page.evaluate("()=>db.suppliers.find(x=>x.name==='مورد الأمل').id")
    assert page.evaluate("id=>supplierBalance(id).due",sid)==400
    assert page.evaluate("()=>db.sales.length")==0 and page.evaluate("()=>db.purchases.length")==0
    page.evaluate("()=>{db.customers.find(x=>x.name==='محمد').openingPaid=100;db.suppliers.find(x=>x.name==='مورد الأمل').openingPaid=150}")
    assert page.evaluate("()=>customerDueByName('محمد').due")==150
    assert page.evaluate("id=>supplierBalance(id).due",sid)==250
    page.evaluate("()=>showCustomerStatement('محمد')"); page.wait_for_timeout(100)
    body=page.inner_text('#modal') if page.locator('#modal').count() else page.inner_text('body')
    assert 'رصيد سابق' in body, 'customer statement must show the opening balance row'
    page.evaluate('()=>closeModal()')
    page.evaluate("()=>{window.eaposCurrentUser={id:'U2',role:'cashier',permissions:{canSell:true,canManageItems:true,canManageExpenses:true}};applyUserPermissions();go('home')}")
    page.evaluate("()=>openItem()")
    assert page.locator('#iCost').evaluate("el=>getComputedStyle(el.closest('.field')).display")=='none'
    assert page.locator('#eaposHomeDepartmentPanel').evaluate("el=>getComputedStyle(el).display")=='none'

    # Fresh installation: the first-run wizard creates default departments and opening balances.
    empty_state={'settings':{},'categories':[],'items':[],'sales':[],'purchases':[],'salesReturns':[],'purchaseReturns':[],'expenses':[],'cashMovements':[],'cardTransactions':[],'stockMovements':[],'stocktakes':[],'customers':[],'suppliers':[],'supplierPayments':[],'customerPayments':[],'customerCredits':[],'supplierCredits':[],'quotations':[],'maintenance':[],'technicians':[],'auditLog':[],'shifts':[],'voidedSales':[],'measurementUnits':[]}
    wizard_stub=stub.replace(json.dumps(json.dumps(state,ensure_ascii=False)),json.dumps(json.dumps(empty_state,ensure_ascii=False)))
    wizard=browser.new_page(viewport={'width':1440,'height':1000}); wizard.on('pageerror',lambda e:errs.append(str(e)))
    wizard.set_content(html.replace('<head>','<head>'+wizard_stub,1),wait_until='load')
    wizard.evaluate('()=>initStorage()'); wizard.wait_for_timeout(400)
    assert wizard.locator('#setupShopName').count()==1
    wizard.fill('#setupShopName','محل الاختبار')
    wizard.evaluate('()=>eaposSetupNext()')
    assert wizard.locator('.wzDeptName').count()==3
    wizard.evaluate('()=>eaposSetupNext()')
    cash=wizard.locator('.wzDeptCash'); cash.nth(0).fill('100'); cash.nth(1).fill('200'); cash.nth(2).fill('300')
    wizard.evaluate('()=>eaposSetupFinish()'); wizard.wait_for_timeout(150)
    assert wizard.evaluate("()=>db.settings.setupDone===true && db.categories.length===3 && Object.values(db.settings.deptOpening).reduce((a,b)=>a+b,0)===600")
    assert not errs,errs
    browser.close()
print('PASS first-run wizard, opening balances, category rename, cash assignment, transfers, expense editing, last department, and manager-only cost/profit UI')
