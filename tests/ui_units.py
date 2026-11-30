# Smoke test for the central measurement-units dictionary UI.
from pathlib import Path
src=(Path(__file__).resolve().parent/'ui_smoke.py').read_text(encoding='utf-8')
exec(src.split('with sync_playwright() as p:')[0])
state['measurementUnits']=[
 {'id':'U1','name':'قطعة','isActive':True},{'id':'U2','name':'علبة','isActive':True},
 {'id':'U3','name':'لفة','isActive':True},{'id':'U4','name':'متر','isActive':False}]
state['items'][0]['baseUnit']='متر'   # disabled unit must still show for this item
stub=native_stub(state,True).replace("window.eaposNative={","window.eaposNative={deleteMeasurementUnit:async id=>{const u=__state.measurementUnits.find(x=>x.id===id);if(u.name==='متر')throw new Error('لا يمكن حذف وحدة مستخدمة في أصناف أو فواتير سابقة');__state.measurementUnits=__state.measurementUnits.filter(x=>x.id!==id);return __state},",1)
with sync_playwright() as p:
    la={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    cp=os.environ.get('CHROMIUM_PATH') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
    if cp: la['executable_path']=cp
    b=p.chromium.launch(**la); page=b.new_page(viewport={'width':1440,'height':1000})
    page.on('dialog',lambda d:d.accept('سنتيمتر') if d.type=='prompt' else d.accept())
    page.set_content(html.replace('<head>','<head>'+stub),wait_until='load')
    errs=[]; page.on('pageerror',lambda e:errs.append(str(e)))
    page.evaluate('()=>initStorage()'); page.wait_for_timeout(300)
    page.evaluate("()=>{go('settings');settingsHubShow('units')}")
    assert page.is_visible('#measurementUnitsAdminPanel'), 'panel visible for admin'
    assert page.locator('#measurementUnitsRows tr').count()==4
    page.fill('#newMeasurementUnitName','كرتونة'); page.evaluate('()=>addMeasurementUnit()'); page.wait_for_timeout(200)
    assert page.locator('#measurementUnitsRows tr').count()==5
    page.fill('#newMeasurementUnitName',' علبة '); page.evaluate('()=>addMeasurementUnit()'); page.wait_for_timeout(200)
    assert page.locator('#measurementUnitsRows tr').count()==5, 'duplicate rejected'
    page.evaluate("()=>toggleMeasurementUnit('U2')"); page.wait_for_timeout(200)
    opts=page.evaluate("()=>[...document.createRange().createContextualFragment('<select>'+eaposUnitOptions('')+'</select>').querySelectorAll('option')].map(o=>o.value)")
    assert 'علبة' not in opts and 'قطعة' in opts, opts
    assert 'متر' not in opts
    opts2=page.evaluate("()=>eaposUnitOptions('متر')"); assert 'متر (معطلة)' in opts2
    page.evaluate("()=>editMeasurementUnit('U1')"); page.wait_for_timeout(200)
    assert page.evaluate("()=>db.measurementUnits.find(u=>u.id==='U1').name")=='سنتيمتر'
    page.evaluate("()=>removeMeasurementUnit('U3')"); page.wait_for_timeout(200)
    assert page.evaluate("()=>db.measurementUnits.some(u=>u.id==='U3')")==False
    page.evaluate("()=>removeMeasurementUnit('U4')"); page.wait_for_timeout(200)
    assert page.evaluate("()=>db.measurementUnits.some(u=>u.id==='U4')")==True, 'used unit kept'
    page.evaluate("()=>{go('items');openItem(db.items[0])}"); page.wait_for_timeout(300)
    assert page.evaluate("()=>$('iBaseUnit').tagName")=='SELECT'
    assert page.evaluate("()=>$('iBaseUnit').value")=='متر', 'old disabled base unit kept on edit'
    page.evaluate("()=>$('btnAddExtraUnit').click()")
    assert page.evaluate("()=>document.querySelector('.unit-name').tagName")=='SELECT'
    assert not errs, errs
    print('PASS units dictionary UI'); b.close()
