from pathlib import Path
from playwright.sync_api import sync_playwright
import json, os, re, sys
ROOT=Path(__file__).resolve().parents[1]
html=(ROOT/'index.html').read_text(encoding='utf-8')
dep=(ROOT/'src/departments.js').read_text(encoding='utf-8')
for rel in ['./eapos-pro-update.js','./src/receipt-render.js','./print-designer.js']:
    html=html.replace(f'<script src="{rel}"></script>','')
html=html.replace('<script src="./src/departments.js"></script>','<script>'+dep+'</script>')
html=html.replace("window.addEventListener('load',()=>initStorage(),{once:true});",'')
state={
 'settings':{'shopName':'t'},
 'users':[{'id':'U1','username':'o','name':'م','role':'admin','permissions':{}}],
 'categories':[{'id':'E','name':'كهرباء'},{'id':'P','name':'بويات'}],
 'items':[{'id':'w','name':'سلك','code':'1','barcode':'1','catId':'E','qty':50,'cost':6,'price':10},{'id':'b','name':'دهان','code':'2','barcode':'2','catId':'P','qty':50,'cost':40,'price':50}],
 'sales':[{'id':'S1','date':'2026-11-15T10:00:00','total':150,'paid':150,'pay':'نقدي','items':[{'id':'w','qty':10,'price':10,'cost':6},{'id':'b','qty':1,'price':50,'cost':40}]}],
 'purchases':[],'quotations':[],'purchaseReturns':[],'salesReturns':[],'suppliers':[],'customers':[],'maintenance':[],'technicians':[],
 'expenses':[{'id':'X1','desc':'إيجار','amount':20,'date':'2026-11-15','deptId':'P'}],'stocktakes':[],'supplierPayments':[],'customerPayments':[],
 'cashMovements':[{'id':'C1','direction':'in','amount':150,'ref':'S1','date':'2026-11-15T10:00:00'},{'id':'C2','direction':'out','amount':20,'ref':'X1','date':'2026-11-15T11:00:00'}],
 'stockMovements':[],'cardTransactions':[],'auditLog':[],'shifts':[],'customerCredits':[],'supplierCredits':[],'voidedSales':[]}
stub="<script>const __s="+json.dumps(state,ensure_ascii=False)+";window.eaposCurrentUser={id:'U1',role:'admin',permissions:{}};window.__created=[];window.eaposNative={getLicenseStatus:async()=>({activated:true}),getAuthStatus:async()=>({authenticated:true,hasAdmin:true}),loadState:async()=>JSON.parse(JSON.stringify(__s)),getInfo:async()=>({path:'t',integrity:'ok',schemaVersion:2}),saveState:async s=>s,saveSettings:async s=>s,createExpense:async e=>{window.__created.push(e);return JSON.parse(JSON.stringify(__s))},getDetailedProfitReport:async()=>({}),listPrinters:async()=>[]};</script>"
errs=[]
with sync_playwright() as p:
    la={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    c=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if c: la['executable_path']=c
    b=p.chromium.launch(**la); pg=b.new_page(viewport={'width':1440,'height':1000})
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.set_content(html.replace('<head>','<head>'+stub,1),wait_until='load')
    pg.evaluate("initStorage()"); pg.wait_for_timeout(800)
    pg.evaluate("go('cashbox')"); pg.evaluate("renderDepartmentPanels()")
    # The fixture transactions are dated 2026-11-15. Set the report range
    # explicitly so this regression stays valid when CI runs in another month.
    pg.locator('#deptCashFrom').fill('2026-11-15')
    pg.locator('#deptCashTo').fill('2026-11-15')
    pg.evaluate("renderDepartmentPanels()")
    cash=pg.inner_text('#deptCashRows')
    pg.evaluate("go('reports')"); pg.evaluate("renderDepartmentPanels()")
    pg.locator('#deptProfitFrom').fill('2026-11-15')
    pg.locator('#deptProfitTo').fill('2026-11-15')
    pg.evaluate("renderDepartmentPanels()")
    prof=pg.inner_text('#deptProfitRows')
    pg.evaluate("go('cashbox')"); pg.evaluate("openExpense()")
    has_sel=pg.evaluate("!!document.getElementById('eDept')")
    pg.fill('#eDesc','فاتورة'); pg.fill('#eAmount','15'); pg.select_option('#eDept','E')
    pg.evaluate("saveExpense()"); pg.wait_for_timeout(300)
    created=pg.evaluate("window.__created")
    print(cash.replace('\n',' | ')); print(prof.replace('\n',' | ')); print('select',has_sel,'created',created)
    assert has_sel and created and created[0].get('deptId')=='E', created
    assert 'كهرباء' in cash and 'بويات' in cash
    assert '١٠٠' in cash and '٥٠' in cash, cash
    assert '٣٠' in prof, prof
    assert not errs, errs
    b.close()
print('UI departments test passed')
