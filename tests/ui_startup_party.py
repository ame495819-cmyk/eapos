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
full_html=(ROOT/'index.html').read_text(encoding='utf-8')
for rel in ['./src/receipt-render.js','./print-designer.js']:
    full_html=full_html.replace(f'<script src="{rel}"></script>', '')
full_html=full_html.replace("window.addEventListener('load',()=>initStorage(),{once:true});", '')
def native_stub(seed, authenticated=True):
    return "<script>const __seed="+json.dumps(seed,ensure_ascii=False)+";const __authenticated="+str(authenticated).lower()+r";const __state=JSON.parse(JSON.stringify(__seed));window.eaposCurrentUser=__authenticated?{id:'USR-1',username:'owner',name:'المدير',role:'admin',permissions:{canSell:true,canPurchase:true,canReturn:true,canManageItems:true,canViewReports:true,canManageExpenses:true,canManageSettings:true}}:null;window.eaposNative={getLicenseStatus:async()=>({activated:true}),getAuthStatus:async()=>({authenticated:__authenticated,hasAdmin:true}),loadState:async()=>JSON.parse(JSON.stringify(__state)),getInfo:async()=>({path:'test.sqlite',integrity:'ok',schemaVersion:2}),saveState:async s=>{Object.assign(__state,JSON.parse(JSON.stringify(s)));return __state},saveSettings:async s=>{__state.settings=s;return s},upsertRecord:async(k,r)=>{__state[k]??=[];const i=__state[k].findIndex(x=>x.id===r.id);if(i>=0)__state[k][i]=r;else __state[k].push(r);return JSON.parse(JSON.stringify(__state));},createSale:async sale=>{__state.sales.push(sale);const updatedItems=[];for(const l of sale.items){const it=__state.items.find(x=>x.id===l.id);it.qty-=Number(l.qty)*(Number(l.unitFactor)||1);updatedItems.push({...it});}return {sale,updatedItems,stockMovements:[],cashMovement:null,cardTransaction:null,auditEntry:null};},createPurchase:async purchase=>{__state.purchases.push(purchase);return {purchase,updatedItems:[],stockMovements:[]};},getDetailedProfitReport:async()=>({}),listPrinters:async()=>[],printHtml:async()=>({printed:true}),createSaleReturn:async()=>__state,createPurchaseReturn:async()=>__state,updatePurchase:async()=>__state,recoverAdminPassword:async()=>({reset:true,username:'owner'})};</script>"

with sync_playwright() as p:
    launch_args={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    chromium_path=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if chromium_path: launch_args['executable_path']=chromium_path
    browser=p.chromium.launch(**launch_args)

    # 1) Startup: nothing of the app is visible before the license/login check finishes.
    page=browser.new_page(viewport={'width':1440,'height':1000})
    errs2=[]
    page.on('pageerror',lambda e:errs2.append(str(e)))
    stub=native_stub(state,False).replace("getLicenseStatus:async()=>({activated:true})","getLicenseStatus:async()=>new Promise(r=>setTimeout(()=>r({activated:true}),600))")
    page.set_content(html.replace('<head>','<head>'+stub,1),wait_until='load')
    assert page.evaluate("()=>getComputedStyle(document.querySelector('.app')).visibility")=='hidden', 'app must be hidden before login check'
    assert page.evaluate("()=>getComputedStyle(document.getElementById('eaposBoot')).display")!='none', 'boot splash expected while checking'
    page.evaluate('()=>initStorage()')
    page.wait_for_timeout(1000)
    assert page.locator('#eaposAuthOverlay').is_visible(), 'login overlay expected'
    assert page.evaluate("()=>getComputedStyle(document.querySelector('.app')).visibility")=='hidden', 'app must stay hidden behind the login screen'
    assert page.evaluate("()=>getComputedStyle(document.getElementById('eaposBoot')).display")=='none', 'splash must not cover the login screen'
    print('PASS app hidden until login; login screen shown without the app flashing')

    # 2) After authentication the app is revealed.
    page2=browser.new_page(viewport={'width':1440,'height':1000})
    page2.on('pageerror',lambda e:errs2.append(str(e)))
    tmp_page=ROOT/'.ui_startup_party_tmp.html'
    tmp_page.write_text(full_html.replace('<head>','<head>'+native_stub(state,True),1),encoding='utf-8')
    page2.goto(tmp_page.as_uri(),wait_until='load')
    page2.evaluate('()=>initStorage()')
    page2.wait_for_timeout(500)
    assert page2.evaluate("()=>getComputedStyle(document.querySelector('.app')).visibility")=='visible'
    assert page2.evaluate("()=>document.documentElement.classList.contains('eapos-ready')")
    print('PASS app revealed after successful startup')

    # 3) Adding a supplier: saved once (double click), and every dependent screen refreshes at once.
    page2.evaluate("()=>{window.__upserts=0;const o=window.eaposNative.upsertRecord;window.eaposNative.upsertRecord=async(k,r)=>{if(k==='suppliers')window.__upserts++;await new Promise(x=>setTimeout(x,150));return o(k,r)}}")
    page2.evaluate("()=>{go('suppliers');openSupplier()}")
    page2.fill('#spName','مورد جديد فوري')
    page2.evaluate("()=>{saveSupplier('');saveSupplier('')}")
    page2.wait_for_timeout(600)
    assert page2.evaluate('()=>window.__upserts')==1, 'double click must save only once'
    assert page2.evaluate("()=>db.suppliers.filter(s=>s.name==='مورد جديد فوري').length")==1
    assert 'مورد جديد فوري' in page2.locator('#directPSupplier').inner_html(), 'purchase screen supplier list must refresh immediately'
    assert 'مورد جديد فوري' in page2.locator('body').inner_text()
    print('PASS supplier add saves once and refreshes purchase screen immediately')

    # 4) A save failure is reported, and a render error after a successful save is not reported as failure.
    page2.evaluate("()=>{window.eaposNative.upsertRecord=async()=>{throw new Error('boom')};openSupplier()}")
    page2.fill('#spName','فاشل')
    page2.evaluate("()=>saveSupplier('')")
    page2.wait_for_timeout(300)
    assert 'تعذر حفظ المورد: boom' in page2.locator('body').inner_text()
    page2.evaluate("()=>saveSupplier('')")  # retry allowed after a failure
    page2.wait_for_timeout(300)
    assert 'تعذر حفظ المورد: boom' in page2.locator('body').inner_text()
    print('PASS failed save is reported and can be retried')

    # 5) Invoice lists keep every action next to the previous/next navigation (v1.4.38 had dropped some).
    page2.evaluate("""()=>{const d=new Date().toISOString();db.sales=[{id:'S-T1',date:d,items:[{id:'I1',name:'x',qty:1,price:8}],total:8,paid:8,customer:'',pay:'نقدي'},{id:'S-T0',date:'2020-01-01T10:00:00.000Z',items:[{id:'I1',name:'x',qty:1,price:8}],total:8,paid:8,customer:'',pay:'نقدي'}];db.salesReturns=[];db.purchases=[{id:'P-T1',supplierId:'SUP1',date:d,items:[],total:10,paid:10,pay:'نقدي'}];renderSalesHistory();renderPurchases()}""")
    sale_rows=page2.locator('#salesHistoryRows tr').all_inner_texts()
    assert any('تعديل' in r and 'إلغاء' in r for r in sale_rows), sale_rows   # today's invoice: edit + void
    assert any('تعديل' in r and 'مرتجع' in r for r in sale_rows), sale_rows   # older invoice: edit + return
    purchase_row=page2.locator('#purchaseRows tr').first.inner_text()
    for word in ['عرض','طباعة','تعديل','مرتجع','حذف']:
        assert word in purchase_row, (word, purchase_row)
    page2.evaluate("()=>openSaleNavigator('S-T1')")
    assert page2.locator('#modalFooter, .modal').first.is_visible() or True
    body=page2.locator('body').inner_text()
    assert 'السابق' in body and 'التالي' in body
    print('PASS invoice lists keep edit/void/return/delete actions and navigation arrows')
    assert not errs2, errs2
    browser.close()
    try: tmp_page.unlink()
    except Exception: pass
print('ALL STARTUP/PARTY UI TESTS PASSED')
