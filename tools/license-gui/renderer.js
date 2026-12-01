'use strict';
const $ = id => document.getElementById(id);
let type = 'trial';
function message(text, kind) { const el=$('message'); el.textContent=text; el.className='message '+kind; }
function setType(next) {
  type=next;
  $('trial').classList.toggle('active',type==='trial');
  $('perpetual').classList.toggle('active',type==='perpetual');
  $('daysWrap').style.display=type==='trial'?'flex':'none';
}
async function refresh() {
  const s=await window.eaposLicense.status();
  $('folder').value=s.outputDir;
  $('keyStatus').textContent=s.configured?'مفتاح الإنتاج محفوظ ومطابق للمפתח العام':'لم يتم إعداد مفتاح توقيع صالح';
  $('keyStatus').className='status'+(s.configured?' ok':'');
  $('issue').disabled=!s.configured;
  if(s.error) message(s.error,'error');
}
$('trial').addEventListener('click',()=>setType('trial'));
$('perpetual').addEventListener('click',()=>setType('perpetual'));
$('chooseKey').addEventListener('click',async()=>{
  const r=await window.eaposLicense.chooseKey();
  if(r.error) message(r.error,'error');
  else if(!r.canceled){message('تم التحقق من مفتاح التوقيع وحفظه مشفرًا على هذا الجهاز.','success');}
  await refresh();
});
$('issue').addEventListener('click',async()=>{
  $('issue').disabled=true;
  $('result').style.display='none';
  const r=await window.eaposLicense.issue({machineId:$('machine').value,customer:$('customer').value,type,days:Number($('days').value)});
  if(r.error){message(r.error,'error');await refresh();return;}
  $('token').value=r.token;
  $('result').style.display='block';
  message('تم إنشاء الترخيص بنجاح.\nالعميل: '+r.customer+'\nالنوع: '+(r.type==='trial'?'تجريبي ('+r.days+' يوم)':'دائم')+'\nتم حفظ الملف ونسخ المفتاح إلى الحافظة.\n'+r.file,'success');
  await refresh();
});
$('copy').addEventListener('click',async()=>{await navigator.clipboard.writeText($('token').value);message('تم نسخ مفتاح التفعيل.','success');});
$('openFolder').addEventListener('click',()=>window.eaposLicense.openFolder());
$('machine').addEventListener('input',e=>{e.target.value=e.target.value.toUpperCase().replace(/\s/g,'');});
refresh();
