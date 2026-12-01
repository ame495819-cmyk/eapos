from pathlib import Path
from playwright.sync_api import sync_playwright
import json, os
ROOT=Path(__file__).resolve().parents[1]
html=(ROOT/'index.html').read_text(encoding='utf-8')
for rel in ['./eapos-pro-update.js','./src/receipt-render.js','./print-designer.js']:
    html=html.replace(f'<script src="{rel}"></script>', '')
html=html.replace("window.addEventListener('load',()=>initStorage(),{once:true});", '')
recovery_html=(ROOT/'recovery.html').read_text(encoding='utf-8')
state={
 'settings':{'shopName':'اختبار EaPOS','receiptWidth':'A4'},
 'users':[{'id':'USR-1','username':'owner','name':'المدير','role':'admin','permissions':{'canSell':True,'canPurchase':True,'canReturn':True,'canManageItems':True,'canViewReports':True,'canManageExpenses':True,'canManageSettings':True}}],
 'categories':[{'id':'CAT1','name':'كهرباء','parentId':''},{'id':'SUB1','name':'أسلاك','parentId':'CAT1'}],
 'items':[{'id':'I1','name':'سلك نحاس','code':'00000001','barcode':'123456','catId':'CAT1','subId':'SUB1','qty':200,'cost':6,'price':8,'min':5,'baseUnit':'متر','units':[{'name':'لفة','factor':100,'price':800,'cost':600}]}],
 'sales':[],'purchases':[],'quotations':[],'purchaseReturns':[],'salesReturns':[],'suppliers':[{'id':'SUP1','name':'المورد'}],
 'customers':[{'id':'C1','name':'عميل الاختبار'}],'maintenance':[],'technicians':[],'expenses':[],'stocktakes':[],
 'supplierPayments':[],'customerPayments':[],'cashMovements':[],'stockMovements':[],'cardTransactions':[],'auditLog':[],'shifts':[],
 'customerCredits':[],'supplierCredits':[],'voidedSales':[]
}
errs=[]
def native_stub(seed, authenticated=True):
    return "<script>const __seed="+json.dumps(seed,ensure_ascii=False)+";const __authenticated="+str(authenticated).lower()+r";const __state=JSON.parse(JSON.stringify(__seed));window.eaposCurrentUser=__authenticated?{id:'USR-1',username:'owner',name:'المدير',role:'admin',permissions:{canSell:true,canPurchase:true,canReturn:true,canManageItems:true,canViewReports:true,canManageExpenses:true,canManageSettings:true}}:null;window.eaposNative={getLicenseStatus:async()=>({activated:true}),getAuthStatus:async()=>({authenticated:__authenticated,hasAdmin:true}),loadState:async()=>JSON.parse(JSON.stringify(__state)),getInfo:async()=>({path:'test.sqlite',integrity:'ok',schemaVersion:2}),saveState:async s=>{Object.assign(__state,JSON.parse(JSON.stringify(s)));return __state},saveSettings:async s=>{__state.settings=s;return s},upsertRecord:async(k,r)=>{__state[k]??=[];const i=__state[k].findIndex(x=>x.id===r.id);if(i>=0)__state[k][i]=r;else __state[k].push(r);return JSON.parse(JSON.stringify(__state));},createSale:async sale=>{__state.sales.push(sale);const updatedItems=[];for(const l of sale.items){const it=__state.items.find(x=>x.id===l.id);it.qty-=Number(l.qty)*(Number(l.unitFactor)||1);updatedItems.push({...it});}return {sale,updatedItems,stockMovements:[],cashMovement:null,cardTransaction:null,auditEntry:null};},createPurchase:async purchase=>{__state.purchases.push(purchase);return {purchase,updatedItems:[],stockMovements:[]};},getDetailedProfitReport:async()=>({}),listPrinters:async()=>[],printHtml:async()=>({printed:true}),createSaleReturn:async()=>__state,createPurchaseReturn:async()=>__state,updatePurchase:async()=>__state,recoverAdminPassword:async()=>({reset:true,username:'owner'})};</script>"
with sync_playwright() as p:
    launch_args={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    chromium_path=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if chromium_path: launch_args['executable_path']=chromium_path
    browser=p.chromium.launch(**launch_args)
    page=browser.new_page(viewport={'width':1440,'height':1000})
    page.set_content(html.replace('<head>','<head>'+native_stub(state,True)),wait_until='load')
    page.on('pageerror',lambda e:errs.append(str(e)+'\n'+getattr(e,'stack','')))
    assert page.locator('#eaposStartupGate').is_visible(), 'startup gate must cover the dashboard before authentication checks'
    assert page.locator('.app').evaluate("el=>getComputedStyle(el).visibility")=='hidden', 'dashboard must remain hidden before authentication'
    page.evaluate('()=>initStorage()')
    page.wait_for_timeout(400)
    assert page.locator('#eaposStartupGate').count()==0, 'startup gate must close after successful authentication and storage initialization'
    assert page.locator('.app').evaluate("el=>getComputedStyle(el).visibility")=='visible', 'dashboard must become visible only after authentication'
    assert page.locator('#maintenance').count()==0
    assert page.locator('.nav button[data-page="maintenance"]').count()==0
    assert 'نسيت بيانات الدخول' not in page.locator('body').inner_text()
    page.evaluate("()=>go('items')")
    group_text=page.locator('#itemRows').inner_text()
    assert 'كهرباء' in group_text and 'أسلاك' in group_text and 'سلك نحاس' in group_text, group_text
    assert page.locator('#itemRows tr.group-row').count()>=1
    print('PASS grouped categories and item display')
    page.evaluate("()=>{go('sales');addCart('I1')}")
    price=page.locator('#cart input[type=number]').first
    assert price.count()==1
    price.fill('9.5');price.press('Tab');page.wait_for_timeout(50)
    assert abs(page.evaluate('()=>cart[0].price')-9.5)<1e-9
    assert page.evaluate('()=>db.items[0].price')==8, 'editing invoice price must not change item-card price'
    print('PASS editable invoice-only sale price')
    unit_select=page.locator('#cart select.cart-unit-select')
    assert unit_select.count()==1
    unit_select.select_option(label='لفة (1 لفة = 100 متر)')
    page.wait_for_timeout(50)
    assert page.evaluate('()=>cart[0].unitFactor')==100
    print('PASS multi-unit selection and conversion factor')
    page.evaluate("()=>go('quotations')")
    page.locator('#quotations button.btn.primary').click()
    page.locator('#qCustomer').fill('عميل الاختبار')
    page.evaluate("()=>addQuoteItem('I1')")
    page.wait_for_timeout(50)
    page.locator('#modalBody input[type=number]').last.fill('850')
    page.locator('#modalFoot button.btn.primary').click()
    page.wait_for_timeout(150)
    assert page.evaluate("()=>db.quotations.length") == 1
    assert 'عميل الاختبار' in page.locator('#quoteRows').inner_text()
    print('PASS customer quotation save')
    page.evaluate("()=>convertQuotationToSale(db.quotations[0].id)")
    assert page.locator('#saleCustomer').input_value()=='عميل الاختبار'
    assert page.evaluate('()=>cart.length')==1
    print('PASS quotation to sale handoff')
    login=browser.new_page()
    page_login=html.replace('<head>','<head>'+native_stub(state,False))
    login.set_content(page_login,wait_until='load');login.on('pageerror',lambda e:errs.append(str(e)+'\n'+getattr(e,'stack','')))
    assert login.locator('#eaposStartupGate').is_visible(), 'unauthenticated startup must initially show the startup gate'
    assert login.locator('.app').evaluate("el=>getComputedStyle(el).visibility")=='hidden', 'dashboard must not flash before login'
    login.evaluate('()=>initStorage()');login.wait_for_timeout(150)
    assert login.locator('#eaposStartupGate').count()==0
    assert login.locator('.app').evaluate("el=>getComputedStyle(el).visibility")=='hidden', 'dashboard must remain hidden while login is required'
    assert login.locator('#eaposLoginForm').count()==1
    assert login.get_by_text('نسيت بيانات الدخول؟ عرضها').count()==0
    print('PASS login screen no forgotten-password button')
    rec=browser.new_page()
    rec.set_content(recovery_html.replace('<head>','<head>'+native_stub(state,True)),wait_until='load');rec.on('pageerror',lambda e:errs.append(str(e)+'\n'+getattr(e,'stack','')))
    rec.locator('#pass').fill('newpass123');rec.locator('#confirm').fill('newpass123');rec.locator('button[type=submit]').click();rec.wait_for_timeout(100)
    assert 'تم تغيير كلمة مرور المدير بنجاح' in rec.locator('#msg').inner_text()
    print('PASS separate recovery utility UI')
    # Invoice navigation: previous/next follows the filtered date-descending history.
    page.evaluate("""() => {
      db.sales.push(
        {id:'S-NAV-OLD',date:'2026-01-01T10:00:00.000Z',customer:'عميل قديم',items:[{id:'I1',name:'سلك نحاس',qty:1,price:8}],total:8,paid:8,pay:'نقدي'},
        {id:'S-NAV-NEW',date:'2026-01-02T10:00:00.000Z',customer:'عميل جديد',items:[{id:'I1',name:'سلك نحاس',qty:2,price:8}],total:16,paid:16,pay:'نقدي'}
      );
      db.purchases.push(
        {id:'P-NAV-OLD',supplierId:'SUP1',date:'2026-01-01T10:00:00.000Z',items:[{id:'I1',name:'سلك نحاس',qty:2,cost:6}],total:12,paid:12,returned:0,pay:'نقدي'},
        {id:'P-NAV-NEW',supplierId:'SUP1',date:'2026-01-02T10:00:00.000Z',items:[{id:'I1',name:'سلك نحاس',qty:3,cost:6}],total:18,paid:18,returned:0,pay:'نقدي'}
      );
      renderSalesHistory(); renderPurchases();
    }""")
    page.evaluate("() => openSaleNavigator('S-NAV-NEW')")
    assert page.locator('#modalTitle').inner_text() == 'فاتورة بيع S-NAV-NEW'
    assert page.locator('#modalFoot button').filter(has_text='← السابق').is_enabled()
    assert page.locator('#modalFoot button').filter(has_text='التالي →').is_disabled()
    page.locator('#modalFoot button').filter(has_text='← السابق').click()
    assert page.locator('#modalTitle').inner_text() == 'فاتورة بيع S-NAV-OLD'
    assert page.locator('#modalFoot button').filter(has_text='← السابق').is_disabled()
    assert page.locator('#modalFoot button').filter(has_text='التالي →').is_enabled()
    page.locator('#modalFoot button').filter(has_text='التالي →').click()
    assert page.locator('#modalTitle').inner_text() == 'فاتورة بيع S-NAV-NEW'
    page.evaluate("() => openPurchaseNavigator('P-NAV-NEW')")
    assert page.locator('#modalTitle').inner_text() == 'فاتورة شراء P-NAV-NEW'
    page.locator('#modalFoot button').filter(has_text='← السابق').click()
    assert page.locator('#modalTitle').inner_text() == 'فاتورة شراء P-NAV-OLD'
    page.locator('#modalFoot button').filter(has_text='← السابق').is_disabled()
    page.locator('#modalFoot button').filter(has_text='التالي →').click()
    assert page.locator('#modalTitle').inner_text() == 'فاتورة شراء P-NAV-NEW'
    assert page.evaluate("() => db.sales.find(x=>x.id==='S-NAV-OLD').total===8 && db.purchases.find(x=>x.id==='P-NAV-OLD').total===12")
    print('PASS sales and purchase invoice previous/next navigation without data mutation')
    print('page errors:',errs[:10])
    real_errors=[e for e in errs if not ("Failed to execute 'write' on 'Document'" in e or "Identifier '__seed' has already been declared" in e)]
    if real_errors: raise AssertionError('Browser page errors detected: '+repr(real_errors))
    browser.close()
print('ALL UI SMOKE TESTS PASSED')
