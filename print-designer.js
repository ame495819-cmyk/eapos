/* EaPOS v1.4.4 — real shared print designer and external backup manager. */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clone = value => JSON.parse(JSON.stringify(value));
  const money = value => window.money(Number(value) || 0);

  const DEFAULT_LABEL = {
    shopName:{x:1,y:1,w:48,h:3,fontSize:8,align:'center',bold:true,visible:true},
    name:{x:1,y:4,w:48,h:4,fontSize:10,align:'center',bold:true,visible:true},
    barcode:{x:2,y:9,w:46,h:11,fontSize:8,align:'center',bold:false,visible:true},
    barcodeText:{x:1,y:20,w:48,h:3,fontSize:8,align:'center',bold:false,visible:true},
    code:{x:1,y:23,w:48,h:3,fontSize:7,align:'center',bold:false,visible:true},
    price:{x:1,y:26,w:48,h:3,fontSize:9,align:'center',bold:true,visible:true}
  };
  const LABEL_NAMES = {
    shopName:'اسم المحل', name:'اسم الصنف', barcode:'صورة الباركود',
    barcodeText:'رقم الباركود', code:'كود الصنف', price:'السعر'
  };

  function ensureSettings() { window.db.settings ||= {}; }
  async function compactPrintLogo() {
    const settings = window.db.settings || {};
    const source = String(settings.printLogo || '');
    if (!source || !source.startsWith('data:image/')) return;
    // Keep the embedded logo small enough for Electron's HTML print transport.
    if (source.length <= 350_000) return;
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('تعذر قراءة صورة الشعار المحفوظة'));
      image.src = source;
    });
    let scale = Math.min(1, 720 / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
    for (let attempt = 0; attempt < 5; attempt++) {
      const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
      const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('تعذر تجهيز صورة الشعار للطباعة');
      context.drawImage(image, 0, 0, width, height);
      let compact = canvas.toDataURL('image/webp', Math.max(.55, .84 - attempt * .07));
      // Some browsers may not support WebP encoding and return PNG instead.
      if (!compact.startsWith('data:image/webp')) compact = canvas.toDataURL('image/png');
      if (compact.length <= 350_000) {
        settings.printLogo = compact;
        return;
      }
      scale *= .72;
    }
    throw new Error('حجم الشعار كبير؛ اختر صورة أصغر أو أقل دقة');
  }
  function paperForLabel(value) {
    if (value === 'مخصص') return {
      width:Math.max(20, Number(window.db.settings.customPaperWidth) || 50),
      height:Math.max(10, Number(window.db.settings.customPaperHeight) || 30)
    };
    const match = String(value || '50×30 mm').match(/([\d.]+)\s*[×x]\s*([\d.]+)/);
    return match ? { width:Number(match[1]), height:Number(match[2]) } : { width:50, height:30 };
  }
  function resizeLayout(layout, fromPaper, toPaper, scaleHeight = true) {
    const sx = toPaper.width / Math.max(1, fromPaper.width);
    const sy = scaleHeight ? toPaper.height / Math.max(1, fromPaper.height) : 1;
    const next = clone(layout);
    for (const cfg of Object.values(next)) {
      cfg.x = Math.round(Number(cfg.x || 0) * sx * 10) / 10;
      cfg.w = Math.max(2, Math.round(Number(cfg.w || 2) * sx * 10) / 10);
      cfg.y = Math.round(Number(cfg.y || 0) * sy * 10) / 10;
      cfg.h = Math.max(0, Math.round(Number(cfg.h || 0) * sy * 10) / 10);
    }
    return next;
  }
  function currentLabelLayout() {
    const settings = window.db.settings;
    const paper = paperForLabel(settings.labelSize);
    if (settings.labelTemplate) {
      // Scale a saved template when the user changes label stock dimensions.
      // Older templates without size metadata are interpreted as matching the
      // currently selected paper to avoid unexpectedly moving existing designs.
      const previousPaper = settings.labelTemplatePaper && Number(settings.labelTemplatePaper.width) > 0 && Number(settings.labelTemplatePaper.height) > 0
        ? { width:Number(settings.labelTemplatePaper.width), height:Number(settings.labelTemplatePaper.height) }
        : settings.labelTemplateSize ? paperForLabel(settings.labelTemplateSize) : paper;
      return resizeLayout(settings.labelTemplate, previousPaper, paper, true);
    }
    return resizeLayout(DEFAULT_LABEL, { width:50, height:30 }, paper, true);
  }
  function labelSample() {
    return window.db.items?.find(item => !item.archived && (item.barcode || item.code)) ||
      {name:'شاحن سريع',code:'IT-1001',barcode:'6223000001001',price:125};
  }
  async function barcodeSvg(item) {
    const code = String(item?.barcode || item?.code || '').trim();
    if (!code) throw new Error('الصنف لا يحتوي على رقم باركود أو كود صالح');
    return window.eaposNative.generateBarcodeSvg(code);
  }
  function labelFieldContent(key, item, svg) {
    const settings = window.db.settings || {};
    switch (key) {
      case 'shopName': return esc(settings.shopName || 'اسم المحل');
      case 'name': return esc(item.name || 'اسم الصنف');
      case 'barcode': return `<div class="eapos-barcode-svg">${svg}</div>`;
      case 'barcodeText': return esc(item.barcode || item.code || '');
      case 'code': return esc(item.code || '');
      case 'price': return money(item.price);
      default: return '';
    }
  }
  async function labelHtml(item) {
    const settings = window.db.settings || {};
    const layout = currentLabelLayout();
    const paper = paperForLabel(settings.labelSize || '50×30 mm');
    const svg = await barcodeSvg(item);
    const visible = Object.keys(LABEL_NAMES).filter(key => {
      const cfg = layout[key];
      if (!cfg?.visible) return false;
      if (key === 'shopName' && settings.labelShop !== 'yes') return false;
      if (key === 'name' && settings.labelName === 'no') return false;
      if (key === 'code' && settings.labelCode === 'no') return false;
      if (key === 'price' && settings.labelPrice !== 'yes') return false;
      return true;
    });
    const fields = visible.map(key => {
      const cfg = layout[key];
      const fieldHeight = key === 'barcode' ? (Number(cfg.h) || Math.max(7, paper.height * .42)) : (Number(cfg.h) || 3);
      const left = Math.min(paper.width - 2, Math.max(0, Number(cfg.x) || 0));
      const top = Math.min(paper.height - 1, Math.max(0, Number(cfg.y) || 0));
      const width = Math.max(2, Math.min(paper.width - left, Number(cfg.w) || paper.width - 2));
      const safeHeight = Math.max(1, Math.min(paper.height - top, fieldHeight));
      return `<div class="label-field label-${key}" style="left:${left}mm;top:${top}mm;width:${width}mm;height:${safeHeight}mm;font-size:${Math.max(5,Number(cfg.fontSize)||8)}px;text-align:${cfg.align||'center'};font-weight:${cfg.bold?700:400}">${labelFieldContent(key,item,svg)}</div>`;
    }).join('');
    const css = `*{box-sizing:border-box}html,body{margin:0;padding:0;color:#000;font-family:Tahoma,Arial,sans-serif;direction:rtl}@page{size:${paper.width}mm ${paper.height}mm;margin:0}.eapos-label-sheet{position:relative;width:${paper.width}mm;height:${paper.height}mm;overflow:hidden;margin:0 auto;background:#fff}.label-field{position:absolute;line-height:1.05;overflow:hidden;display:flex;align-items:center;justify-content:center}.eapos-barcode-svg{width:100%;height:100%;display:flex;align-items:center;justify-content:center}.eapos-barcode-svg svg{display:block;width:100%;height:100%;max-width:100%;max-height:100%}`;
    return { html:`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>${css}</style><body><div class="eapos-label-sheet">${fields}</div></body></html>`, pageSize:{width:Math.round(paper.width * 1000),height:Math.round(paper.height * 1000)} };
  }
  function sendPrint(output, printerName, copies = 1) {
    if (!window.eaposNative?.printHtml) throw new Error('خدمة الطباعة الأصلية في Windows غير متاحة');
    const safeCopies = Math.max(1, Math.min(20, Math.floor(Number(copies) || 1)));
    return window.eaposNative.printHtml({ html:output.html, printerName:printerName || '', pageSize:output.pageSize, copies:safeCopies, landscape:!!output.landscape, silent:true });
  }

  function injectDesignerStyles() {
    if ($('eaposDesignerStyles')) return;
    const style = document.createElement('style');
    style.id = 'eaposDesignerStyles';
    style.textContent = `
      .eapos-designer-grid{display:grid;grid-template-columns:minmax(225px,.82fr) minmax(260px,1.18fr);gap:14px;align-items:start}
      .eapos-designer-tools{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px;display:grid;grid-template-columns:1fr 1fr;gap:9px;align-content:start}
      .eapos-designer-tools .full{grid-column:1/-1}.eapos-designer-work{border:1px solid #dbe2ed;border-radius:12px;background:#eef2f7;padding:12px;overflow:auto;max-height:62vh;display:flex;justify-content:center;align-items:flex-start}
      .eapos-design-sheet{position:relative;background:#fff;border:1px solid #94a3b8;box-shadow:0 6px 20px #0f172a18;flex:none;direction:rtl;overflow:hidden;color:#111}
      .eapos-design-node{position:absolute;border:1px dashed transparent;cursor:move;box-sizing:border-box;overflow:hidden;line-height:1.2;user-select:none;touch-action:none;padding:1px;background:#ffffff08}
      .eapos-design-node:hover{border-color:#60a5fa;background:#eff6ff55}.eapos-design-node.selected{border:1px solid #2563eb;background:#dbeafe44;outline:1px solid #2563eb}
      .eapos-design-node table{font-size:inherit}.eapos-design-node th,.eapos-design-node td{padding:2px;border-bottom:1px solid #cbd5e1}
      .eapos-design-resize{position:absolute;right:0;bottom:0;width:13px;height:13px;background:#2563eb;border:2px solid white;border-radius:3px;cursor:nwse-resize;z-index:2}
      .eapos-design-hint{font-size:11px;color:#64748b;margin:10px 0 0;line-height:1.6}
      .eapos-backup-help{font-size:12px;color:#64748b;line-height:1.7}.eapos-backup-path{direction:ltr;text-align:left;overflow-wrap:anywhere;font-family:Consolas,monospace}
      @media(max-width:820px){.eapos-designer-grid{grid-template-columns:1fr}.eapos-designer-work{max-height:45vh}.eapos-designer-tools{grid-template-columns:1fr 1fr}}
      @media(max-width:560px){.eapos-designer-tools{grid-template-columns:1fr 1fr}.eapos-designer-work{padding:6px}}
    `;
    document.head.appendChild(style);
  }

  function editorModal(kind) {
    ensureSettings();
    const layout = currentLabelLayout();
    const names = LABEL_NAMES;
    const keys = Object.keys(names);
    const itemOptions = (window.db.items || []).filter(item => !item.archived).map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
    const paperValue = window.db.settings.labelSize || '50×30 mm';
    const paperOptions = ['30×20 mm','40×25 mm','50×30 mm','60×40 mm','مخصص'].map(value => `<option>${value}</option>`).join('');
    window.modal('مصمم ملصقات الباركود الاحترافي', `
      <div class="eapos-designer-grid">
        <div class="eapos-designer-tools">
          <div class="field full"><label>مقاس الورق</label><select id="eaposDesignPaper">${paperOptions}</select></div>
          ${`<div class="field full"><label>الصنف المستخدم في المعاينة</label><select id="eaposDesignItem">${itemOptions || '<option value="">عينة توضيحية</option>'}</select></div>`}
          <div class="field full"><label>العنصر المحدد</label><select id="eaposDesignSelected">${keys.map(key => `<option value="${key}">${names[key]}</option>`).join('')}</select></div>
          <div class="field"><label>الموضع X (مم)</label><input id="eaposDesignX" type="number" min="0" step="0.5"></div>
          <div class="field"><label>الموضع Y (مم)</label><input id="eaposDesignY" type="number" min="0" step="0.5"></div>
          <div class="field"><label>العرض (مم)</label><input id="eaposDesignW" type="number" min="2" step="0.5"></div>
          <div class="field"><label>الارتفاع (مم)</label><input id="eaposDesignH" type="number" min="0" step="0.5"></div>
          <div class="field"><label>حجم الخط (px)</label><input id="eaposDesignFont" type="number" min="5" max="36"></div>
          <div class="field"><label>محاذاة النص</label><select id="eaposDesignAlign"><option value="right">يمين</option><option value="center">وسط</option><option value="left">يسار</option></select></div>
          <div class="field"><label>عريض</label><select id="eaposDesignBold"><option value="true">نعم</option><option value="false">لا</option></select></div>
          <label class="field full" style="display:flex;align-items:center;gap:8px"><input id="eaposDesignVisible" type="checkbox" style="width:auto"> إظهار العنصر</label>
          <div class="actions full"><button class="btn small" id="eaposDesignReset">استعادة التصميم الافتراضي</button><button class="btn small" id="eaposDesignTest">معاينة بالطباعة الفعلية</button></div>
        </div>
        <div><div class="eapos-designer-work"><div id="eaposDesignSheet" class="eapos-design-sheet"></div></div><p class="eapos-design-hint">اسحب العنصر لتغيير مكانه، واسحب المربع الأزرق في زاويته لتغيير عرضه وارتفاعه. اضغط «حفظ القالب» ليتم استخدام نفس القالب في فواتير البيع وملصقات الأصناف.</p></div>
      </div>`, `<button class="btn" onclick="closeModal()">إلغاء</button><button class="btn primary" id="eaposDesignSave">حفظ القالب</button>`);
    injectDesignerStyles();
    const paper = $('eaposDesignPaper');
    paper.value = paperValue;
    const selected = $('eaposDesignSelected');
    let activeKey = keys[0];
    const itemSelect = $('eaposDesignItem');
    if (itemSelect && window.db.items.some(item => String(item.id) === String(itemSelect.value))) {
      // Keep the first available item selected for an actual barcode preview.
    }

    function getPaper() {
      return paperForLabel(paper.value);
    }
    let previousPaper = getPaper();
    function currentItem() {
      return itemSelect ? window.db.items.find(item => String(item.id) === String(itemSelect.value)) || labelSample() : labelSample();
    }
    function loadControls() {
      const cfg = layout[activeKey];
      if (!cfg) return;
      $('eaposDesignX').value = cfg.x;
      $('eaposDesignY').value = cfg.y;
      $('eaposDesignW').value = cfg.w;
      $('eaposDesignH').value = cfg.h ?? 0;
      $('eaposDesignFont').value = cfg.fontSize;
      $('eaposDesignAlign').value = cfg.align;
      $('eaposDesignBold').value = String(!!cfg.bold);
      $('eaposDesignVisible').checked = !!cfg.visible;
    }
    function updateControls() {
      const cfg = layout[activeKey];
      const page = getPaper();
      cfg.x = Math.min(Math.max(0, Number($('eaposDesignX').value) || 0), page.width - 2);
      cfg.y = Math.min(Math.max(0, Number($('eaposDesignY').value) || 0), page.height - 1);
      cfg.w = Math.max(2, Math.min(page.width - cfg.x, Number($('eaposDesignW').value) || 2));
      cfg.h = Math.max(0, Math.min(page.height - cfg.y, Number($('eaposDesignH').value) || 0));
      cfg.fontSize = Math.max(5, Math.min(36, Number($('eaposDesignFont').value) || 10));
      cfg.align = $('eaposDesignAlign').value;
      cfg.bold = $('eaposDesignBold').value === 'true';
      cfg.visible = $('eaposDesignVisible').checked;
      drawStage();
    }
    function previewNode(key, item, barcode) {
      return labelFieldContent(key, item, barcode);
    }
    async function drawStage() {
      const page = getPaper();
      const stage = $('eaposDesignSheet');
      const printableHeight = page.height;
      const scale = Math.min(4.5, Math.max(1, 450 / page.width));
      stage.style.width = `${page.width * scale}px`;
      stage.style.height = `${printableHeight * scale}px`;
      stage.innerHTML = '<div style="padding:14px;color:#64748b;font:12px Tahoma">جارٍ إعداد المعاينة...</div>';
      let actualBarcode = '';
      try { actualBarcode = await barcodeSvg(currentItem()); }
      catch (error) { actualBarcode = `<span style="color:#b91c1c;font-size:9px">${esc(error.message)}</span>`; }
      const stageLayout = layout;
      stage.innerHTML = keys.map(key => {
        const cfg = stageLayout[key];
        if (!cfg.visible) return '';
        const html = previewNode(key, currentItem(), actualBarcode);
        const defaultHeight = key === 'items' ? Math.max(22, 12 * scale) : Math.max(10, (Number(cfg.h) || 5) * scale);
        const h = Number(cfg.h) > 0 ? `${Number(cfg.h) * scale}px` : (key === 'items' ? 'auto' : `${defaultHeight}px`);
        return `<div class="eapos-design-node ${key === activeKey ? 'selected' : ''}" data-key="${key}" style="left:${Number(cfg.x || 0) * scale}px;top:${Number(cfg.y || 0) * scale}px;width:${Number(cfg.w || 2) * scale}px;height:${h};min-height:${defaultHeight}px;font-size:${Number(cfg.fontSize || 10) * scale / 3.78}px;text-align:${cfg.align};font-weight:${cfg.bold ? 700 : 400}">${html}<span class="eapos-design-resize" data-resize="1" title="تغيير المقاس"></span></div>`;
      }).join('');
      stage.querySelectorAll('.eapos-design-node').forEach(node => {
        node.addEventListener('pointerdown', event => {
          const key = node.dataset.key;
          activeKey = key; selected.value = key; loadControls();
          const cfg = layout[key];
          const startX = event.clientX, startY = event.clientY;
          const startLeft = cfg.x, startTop = cfg.y, startW = cfg.w, startH = cfg.h || 5;
          const resizing = !!event.target.closest('[data-resize]');
          event.preventDefault();
          node.setPointerCapture?.(event.pointerId);
          const move = moveEvent => {
            const dx = (moveEvent.clientX - startX) / scale;
            const dy = (moveEvent.clientY - startY) / scale;
            if (resizing) {
              const page = getPaper();
              cfg.w = Math.max(4, Math.min(page.width - cfg.x, Math.round((startW + dx) * 2) / 2));
              cfg.h = Math.max(0, Math.min(page.height - cfg.y, Math.round((startH + dy) * 2) / 2));
              $('eaposDesignW').value = cfg.w; $('eaposDesignH').value = cfg.h;
              node.style.width = `${cfg.w * scale}px`;
              if (cfg.h > 0) node.style.height = `${cfg.h * scale}px`;
            } else {
              const page = getPaper();
              cfg.x = Math.min(Math.max(0, Math.round((startLeft + dx) * 2) / 2), Math.max(0, page.width - cfg.w));
              cfg.y = Math.min(Math.max(0, Math.round((startTop + dy) * 2) / 2), Math.max(0, page.height - Math.max(cfg.h || 2, 2)));
              $('eaposDesignX').value = cfg.x; $('eaposDesignY').value = cfg.y;
              node.style.left = `${cfg.x * scale}px`; node.style.top = `${cfg.y * scale}px`;
            }
          };
          const finish = () => {
            node.removeEventListener('pointermove', move);
            node.removeEventListener('pointerup', finish);
            node.removeEventListener('pointercancel', finish);
          };
          node.addEventListener('pointermove', move);
          node.addEventListener('pointerup', finish);
          node.addEventListener('pointercancel', finish);
        });
      });
    }

    selected.addEventListener('change', () => { activeKey = selected.value; loadControls(); drawStage(); });
    ['eaposDesignX','eaposDesignY','eaposDesignW','eaposDesignH','eaposDesignFont','eaposDesignAlign','eaposDesignBold','eaposDesignVisible'].forEach(id => $(id).addEventListener('input', updateControls));
    paper.addEventListener('change', () => {
      ensureSettings();
      const nextPaper = getPaper();
      window.db.settings.labelSize = paper.value;
      const scaled = resizeLayout(layout, previousPaper, nextPaper, true);
      Object.keys(layout).forEach(key => delete layout[key]);
      Object.assign(layout, scaled);
      previousPaper = nextPaper;
      drawStage();
    });
    itemSelect?.addEventListener('change', drawStage);
    $('eaposDesignReset').addEventListener('click', () => {
      const defaults = resizeLayout(DEFAULT_LABEL, { width:50, height:30 }, getPaper(), true);
      Object.keys(layout).forEach(key => delete layout[key]); Object.assign(layout, defaults);
      loadControls(); drawStage();
    });
    $('eaposDesignTest').addEventListener('click', async () => {
      try {
        const output = await labelHtml(currentItem());
        await sendPrint(output, window.db.settings.barcodePrinter || window.db.settings.receiptPrinter, window.db.settings.barcodeCopies);
        window.toast('تم إرسال عينة القالب إلى خدمة الطباعة الفعلية');
      } catch (error) { window.toast('تعذرت تجربة الطباعة: ' + error.message); }
    });
    $('eaposDesignSave').addEventListener('click', async () => {
      try {
        ensureSettings();
        window.db.settings.labelTemplate = clone(layout);
        window.db.settings.labelTemplateSize = paper.value;
        window.db.settings.labelTemplatePaper = { ...getPaper() };
        window.db.settings.labelSize = paper.value;
        if ($('labelSize')) $('labelSize').value = paper.value;
        await window.persist();
        window.toast('تم حفظ القالب؛ سيُستخدم في الطباعة الفعلية');
        window.closeModal();
      } catch (error) { window.toast('فشل حفظ القالب: ' + error.message); }
    });
    loadControls(); drawStage();
  }

  // ---- Receipts -----------------------------------------------------------
  // The preview, the designer and the physical print all use EaposReceipt.buildReceipt,
  // so what is previewed is exactly the HTML that reaches the printer.
  const RECEIPT_NAMES = {
    logo:'شعار المحل', shopName:'اسم المحل', shopPhone:'هاتف المحل', shopAddress:'عنوان المحل', title:'عنوان الفاتورة',
    date:'التاريخ والوقت', customer:'العميل', items:'جدول الأصناف', total:'الإجماليات (إجمالي / خصم / ضريبة)',
    payment:'طريقة الدفع', footer:'رسالة أسفل الفاتورة'
  };
  function receiptRenderer() {
    if (!window.EaposReceipt?.buildReceipt) throw new Error('وحدة رسم الفاتورة غير محمّلة (src/receipt-render.js)');
    return window.EaposReceipt;
  }
  function invoiceHtml(sale, settings = window.db.settings || {}) { return receiptRenderer().buildReceipt(sale, settings); }
  function sampleSale() {
    return {
      id:'DEMO-1001', date:new Date().toISOString(), customer:'عميل تجريبي', pay:'نقدي', discount:25, tax:14, total:239,
      items:[{ name:'شاحن سريع 20W أصلي مع كابل Type-C مضفر وحماية من الحرارة الزائدة', qty:2, price:100 }, { name:'USB Cable 1m', qty:1, price:50 }, { name:'سماعة بلوتوث', qty:1, price:25 }]
    };
  }
  const MM_TO_PX = 96 / 25.4;
  function mountPreview(host, output, maxWidthPx) {
    const widthPx = Math.round(output.paper.widthMm * MM_TO_PX);
    const zoom = Math.min(1, Math.max(.3, (maxWidthPx || widthPx) / widthPx));
    host.innerHTML = '';
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.title = 'معاينة الفاتورة';
    frame.style.cssText = `width:${widthPx}px;border:1px solid #cbd5e1;background:#fff;box-shadow:0 4px 16px #0f172a18;zoom:${zoom};display:block;margin:0 auto`;
    frame.srcdoc = output.html;
    frame.addEventListener('load', () => {
      try {
        const contentHeight = frame.contentDocument.documentElement.scrollHeight;
        const sheetHeight = output.paper.kind === 'sheet' ? Math.round((output.landscape ? output.pageSize.width : output.pageSize.height) / 1000 * MM_TO_PX) : 0;
        frame.style.height = `${Math.max(contentHeight + 2, sheetHeight)}px`;
      } catch { frame.style.height = '520px'; }
    });
    host.appendChild(frame);
  }
  async function prepareReceiptSettings() {
    // A broken or oversized logo must never block the sale receipt itself.
    try { await compactPrintLogo(); return window.db.settings; }
    catch (error) {
      window.toast('تعذر تجهيز الشعار؛ ستُطبع الفاتورة بدونه: ' + error.message);
      return { ...window.db.settings, printLogo:'' };
    }
  }

  function invoiceEditorModal() {
    ensureSettings();
    const renderer = receiptRenderer();
    const keys = renderer.SECTIONS;
    const saved = window.db.settings.invoiceTemplate || {};
    const draft = {
      receiptWidth: window.db.settings.receiptWidth || '80mm',
      receiptOrientation: window.db.settings.receiptOrientation || 'portrait',
      receiptMargin: window.db.settings.receiptMargin ?? '',
      receiptPrintWidth: window.db.settings.receiptPrintWidth ?? '',
      printLogo: window.db.settings.printLogo || ''
    };
    const tpl = {};
    for (const key of keys) tpl[key] = { ...renderer.DEFAULTS[key], ...(saved[key] || {}) };
    let order = [...keys].sort((a, b) => (Number(tpl[a].y) - Number(tpl[b].y)) || (keys.indexOf(a) - keys.indexOf(b)));
    let active = 'shopName';

    window.modal('مصمم الفواتير', `
      <div class="eapos-designer-grid">
        <div class="eapos-designer-tools">
          <div class="field"><label>مقاس الورق</label><select id="rcPaper">${['58mm','80mm','A5','A4'].map(v => `<option>${v}</option>`).join('')}</select></div>
          <div class="field"><label>اتجاه الصفحة (A4/A5)</label><select id="rcOrientation"><option value="portrait">طولي</option><option value="landscape">عرضي</option></select></div>
          <div class="field full"><label>عرض الطباعة الفعلي لرول الكاشير (مم) — فارغ = تلقائي: 72 لورق 80 مم، 48 لورق 58 مم</label><input id="rcPrintWidth" type="number" min="30" max="80" step="0.5" placeholder="تلقائي"></div>
          <div class="field full"><label>هامش جانبي (مم) — اتركه فارغًا للقيمة المناسبة للمقاس</label><input id="rcMargin" type="number" min="0" max="20" step="0.5" placeholder="تلقائي"></div>
          <div class="field full"><label>شعار المحل (PNG أو JPG أو WebP — حتى 3 MB)</label><input id="rcLogoFile" type="file" accept="image/png,image/jpeg,image/webp"></div>
          <div class="field"><label>أقصى عرض للشعار (مم)</label><input id="rcLogoW" type="number" min="5" max="150" step="1"></div>
          <div class="field"><label>أقصى ارتفاع للشعار (مم)</label><input id="rcLogoH" type="number" min="5" max="80" step="1"></div>
          <div class="actions full"><button class="btn small" id="rcRemoveLogo" type="button">إزالة الشعار</button></div>
          <div class="field full"><label>القسم</label><select id="rcSection">${keys.map(k => `<option value="${k}">${RECEIPT_NAMES[k]}</option>`).join('')}</select></div>
          <div class="field"><label>محاذاة</label><select id="rcAlign"><option value="start">بداية السطر</option><option value="center">وسط</option><option value="right">يمين</option><option value="left">يسار</option></select></div>
          <div class="field"><label>حجم الخط (px)</label><input id="rcFont" type="number" min="5" max="36"></div>
          <div class="field"><label>عريض</label><select id="rcBold"><option value="true">نعم</option><option value="false">لا</option></select></div>
          <label class="field" style="display:flex;align-items:center;gap:8px"><input id="rcVisible" type="checkbox" style="width:auto"> إظهار القسم</label>
          <div class="actions full"><button class="btn small" id="rcUp" type="button">▲ أعلى</button><button class="btn small" id="rcDown" type="button">▼ أسفل</button><button class="btn small" id="rcReset" type="button">استعادة الافتراضي</button><button class="btn small" id="rcTest" type="button">طباعة عينة فعلية</button></div>
        </div>
        <div><div class="eapos-designer-work" id="rcWork" style="display:block"></div><p class="eapos-design-hint">المعاينة هنا هي نفس الـ HTML الذي يُرسل للطابعة (عينة بيانات). استخدم ▲ ▼ لترتيب الأقسام؛ الأسماء الطويلة تلتف تلقائيًا والارتفاع يتبع المحتوى.</p></div>
      </div>`, `<button class="btn" onclick="closeModal()">إلغاء</button><button class="btn primary" id="rcSave">حفظ القالب</button>`);
    injectDesignerStyles();

    const settingsForPreview = () => {
      const template = {};
      order.forEach((key, index) => { template[key] = { ...tpl[key], y: index * 10 }; });
      return { ...window.db.settings, ...draft, receiptMargin: draft.receiptMargin, receiptPrintWidth: draft.receiptPrintWidth, invoiceTemplate: template };
    };
    const redraw = () => mountPreview($('rcWork'), invoiceHtml(sampleSale(), settingsForPreview()), $('rcWork').clientWidth - 24);
    const loadControls = () => {
      const cfg = tpl[active];
      $('rcSection').value = active; $('rcAlign').value = cfg.align || 'start'; $('rcFont').value = cfg.fontSize;
      $('rcBold').value = String(!!cfg.bold); $('rcVisible').checked = cfg.visible !== false;
      $('rcLogoW').value = tpl.logo.w ?? 40; $('rcLogoH').value = tpl.logo.h ?? 16;
    };
    $('rcPaper').value = draft.receiptWidth; $('rcOrientation').value = draft.receiptOrientation; $('rcMargin').value = draft.receiptMargin; $('rcPrintWidth').value = draft.receiptPrintWidth;
    loadControls(); redraw();

    $('rcPaper').addEventListener('change', () => { draft.receiptWidth = $('rcPaper').value; redraw(); });
    $('rcOrientation').addEventListener('change', () => { draft.receiptOrientation = $('rcOrientation').value; redraw(); });
    $('rcMargin').addEventListener('input', () => { draft.receiptMargin = $('rcMargin').value; redraw(); });
    $('rcPrintWidth').addEventListener('input', () => { draft.receiptPrintWidth = $('rcPrintWidth').value; redraw(); });
    $('rcSection').addEventListener('change', () => { active = $('rcSection').value; loadControls(); });
    const applyControls = () => {
      const cfg = tpl[active];
      cfg.align = $('rcAlign').value; cfg.fontSize = Math.max(5, Math.min(36, Number($('rcFont').value) || cfg.fontSize));
      cfg.bold = $('rcBold').value === 'true'; cfg.visible = $('rcVisible').checked;
      tpl.logo.w = Math.max(5, Number($('rcLogoW').value) || 40); tpl.logo.h = Math.max(5, Number($('rcLogoH').value) || 16);
      redraw();
    };
    ['rcAlign','rcFont','rcBold','rcVisible','rcLogoW','rcLogoH'].forEach(id => $(id).addEventListener('input', applyControls));
    const move = delta => {
      const from = order.indexOf(active), to = from + delta;
      if (to < 0 || to >= order.length) return;
      [order[from], order[to]] = [order[to], order[from]]; redraw();
    };
    $('rcUp').addEventListener('click', () => move(-1));
    $('rcDown').addEventListener('click', () => move(1));
    $('rcLogoFile').addEventListener('change', event => {
      const file = event.target.files?.[0];
      if (!file) return;
      if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024) {
        window.toast('اختر صورة PNG أو JPG أو WebP لا يزيد حجمها عن 3 MB'); event.target.value = ''; return;
      }
      const reader = new FileReader();
      reader.onload = async () => {
        const previous = window.db.settings.printLogo;
        try {
          window.db.settings.printLogo = String(reader.result || '');
          await compactPrintLogo();                       // shrinks window.db.settings.printLogo in place
          draft.printLogo = window.db.settings.printLogo;
          tpl.logo.visible = true; active = 'logo'; loadControls(); redraw();
          window.toast('تم تجهيز الشعار بحجم مناسب للطباعة؛ اضغط «حفظ القالب» لتثبيته');
        } catch (error) { window.toast(error.message || 'تعذر تجهيز صورة الشعار'); }
        finally { window.db.settings.printLogo = previous; }   // nothing is saved until «حفظ القالب»
      };
      reader.onerror = () => window.toast('تعذر قراءة ملف الشعار');
      reader.readAsDataURL(file);
    });
    $('rcRemoveLogo').addEventListener('click', () => { draft.printLogo = ''; tpl.logo.visible = false; redraw(); });
    $('rcReset').addEventListener('click', () => {
      for (const key of keys) tpl[key] = { ...renderer.DEFAULTS[key] };
      order = [...keys].sort((a, b) => (tpl[a].y - tpl[b].y) || (keys.indexOf(a) - keys.indexOf(b)));
      draft.receiptMargin = ''; $('rcMargin').value = ''; draft.receiptPrintWidth = ''; $('rcPrintWidth').value = ''; loadControls(); redraw();
    });
    $('rcTest').addEventListener('click', async () => {
      try {
        const output = invoiceHtml(sampleSale(), settingsForPreview());
        await sendPrint(output, window.db.settings.receiptPrinter || '', 1);
        window.toast('تم إرسال عينة الفاتورة إلى الطابعة');
      } catch (error) { window.toast('تعذرت تجربة الطباعة: ' + error.message); }
    });
    $('rcSave').addEventListener('click', async () => {
      try {
        const settings = settingsForPreview();
        window.db.settings.invoiceTemplate = clone(settings.invoiceTemplate);
        window.db.settings.receiptWidth = draft.receiptWidth;
        window.db.settings.receiptOrientation = draft.receiptOrientation;
        window.db.settings.receiptMargin = String(draft.receiptMargin).trim() === '' ? '' : Number(draft.receiptMargin);
        window.db.settings.receiptPrintWidth = String(draft.receiptPrintWidth).trim() === '' ? '' : Number(draft.receiptPrintWidth);
        window.db.settings.printLogo = draft.printLogo;
        if ($('receiptWidth')) $('receiptWidth').value = draft.receiptWidth;
        await window.persist();
        window.toast('تم حفظ تصميم الفاتورة؛ سيُستخدم في الطباعة الفعلية');
        window.closeModal();
      } catch (error) { window.toast('فشل حفظ التصميم: ' + error.message); }
    });
  }

  window.previewReceipt = async sale => {
    if (!sale) return window.toast('الفاتورة غير موجودة');
    try {
      const settings = await prepareReceiptSettings();
      const output = invoiceHtml(sale, settings);
      window.modal('معاينة الفاتورة ' + esc(sale.id || ''), '<div id="rcPreviewHost" class="eapos-designer-work" style="display:block;max-height:70vh"></div><p class="muted">هذه المعاينة هي نفس المحتوى الذي يُرسل للطابعة.</p>', '<button class="btn" onclick="closeModal()">إغلاق</button><button class="btn primary" id="rcPreviewPrint" type="button">طباعة</button>');
      injectDesignerStyles();
      mountPreview($('rcPreviewHost'), output, Math.min(620, $('rcPreviewHost').clientWidth - 24));
      $('rcPreviewPrint').addEventListener('click', () => window.printReceipt(sale));
    } catch (error) { window.toast('تعذرت معاينة الفاتورة: ' + error.message); }
  };

  window.invoiceDesigner = invoiceEditorModal;
  window.barcodeDesigner = () => editorModal('label');
  window.printReceipt = async sale => {
    if (!sale) return window.toast('الفاتورة غير موجودة');
    try {
      const settings = await prepareReceiptSettings();
      const output = invoiceHtml(sale, settings);
      await sendPrint(output, window.db.settings.receiptPrinter || '', window.db.settings.receiptCopies);
      window.toast('تم إرسال الفاتورة إلى الطابعة');
    } catch (error) { window.toast('تعذرت طباعة الفاتورة: ' + error.message); }
  };
  window.printLabelNative = async id => {
    const item = window.db.items.find(record => String(record.id) === String(id));
    if (!item) return window.toast('الصنف غير موجود');
    try {
      const output = await labelHtml(item);
      await sendPrint(output, window.db.settings.barcodePrinter || window.db.settings.receiptPrinter || '', window.db.settings.barcodeCopies);
      window.toast('تم إرسال ملصق الباركود بالقالب المحفوظ');
    } catch (error) { window.toast('تعذرت طباعة ملصق الباركود: ' + error.message); }
  };
  window.printLabel = id => {
    const item = window.db.items.find(record => String(record.id) === String(id));
    if (!item) return;
    window.modal('طباعة باركود — ' + esc(item.name), `<div style="border:1px dashed #94a3b8;background:#fff;padding:14px;text-align:center;max-width:320px;margin:auto"><b>${esc(window.db.settings.shopName || '')}</b><p>${esc(item.name)}</p><p>${esc(item.barcode || item.code || '')}</p><b>${money(item.price)}</b></div><p class="muted">سيتم إنشاء باركود Code 128 حقيقي والطباعة بنفس قالب الملصق المحفوظ.</p>`, `<button class="btn" id="eaposLabelModalClose" type="button">إغلاق</button><button class="btn primary" id="eaposLabelModalPrint" type="button">طباعة الملصق</button>`);
    $('eaposLabelModalClose')?.addEventListener('click', window.closeModal);
    $('eaposLabelModalPrint')?.addEventListener('click', () => window.printLabelNative(id));
  };

  window.refreshExternalBackups = async () => {
    const status = $('externalBackupStatus');
    const pathEl = $('externalBackupPath');
    const rows = $('externalBackupRows');
    if (!window.eaposNative?.getBackupState || !status || !rows || !pathEl) return;
    try {
      const state = await window.eaposNative.getBackupState();
      pathEl.textContent = state.available ? state.directory : 'لم يتم العثور على قرص غير C قابل للكتابة؛ اختر مجلدًا يدويًا.';
      status.textContent = state.available ? 'مسار النسخ جاهز' : 'المسار غير مضبوط';
      status.className = state.available ? 'tag green' : 'tag orange';
      rows.innerHTML = state.backups.length ? state.backups.map(backup => `<tr><td>${esc(backup.name)}</td><td>${new Date(backup.modifiedAt).toLocaleString('ar-EG')}</td><td>${(backup.size / 1024 / 1024).toFixed(2)} MB</td><td><button class="btn small primary" type="button" data-eapos-restore="${esc(backup.name)}">استعادة</button></td></tr>`).join('') : '<tr><td colspan="4" class="empty">لا توجد نسخ في هذا المجلد. اضغط "اختيار مكان حفظ النسخ" أو اضغط "📂 استعادة ملف نسخة" بالأعلى</td></tr>';
      rows.querySelectorAll('[data-eapos-restore]').forEach(button => button.addEventListener('click', () => window.restoreExternalBackup(button.dataset.eaposRestore)));
    } catch (error) {
      status.textContent = 'تعذر قراءة النسخ'; status.className = 'tag red'; pathEl.textContent = error.message;
    }
  };
  window.chooseExternalBackupDirectory = async () => {
    try {
      const directory = await window.eaposNative.chooseBackupDirectory();
      if (directory) { window.toast('تم حفظ مسار النسخ الخارجي'); await window.refreshExternalBackups(); }
    } catch (error) { window.toast('تعذر اختيار المجلد: ' + error.message); }
  };
  window.createExternalBackupNow = async () => {
    try {
      const result = await window.eaposNative.createExternalBackup();
      window.toast(result.created ? `تم إنشاء نسخة خارجية سليمة (${(result.size / 1024 / 1024).toFixed(2)} MB)` : 'البيانات لم تتغير؛ النسخة الخارجية الحالية محدثة بالفعل');
      await window.refreshExternalBackups();
    } catch (error) { window.toast('فشل إنشاء النسخة الخارجية: ' + error.message); }
  };
  window.restoreExternalBackup = async name => {
    if (!window.confirm('سيتم أخذ نسخة من البيانات الحالية أولًا، ثم استبدالها بالنسخة المختارة. هل تريد المتابعة؟')) return;
    try {
      const restored = await window.eaposNative.restoreExternalBackup(name);
      window.db = window.normalizeDatabase(restored);
      const settings = window.db.settings || {};
      for (const [id,key] of Object.entries({shopNameData:'shopName',shopPhone:'shopPhone',shopAddress:'shopAddress',showShopName:'showShopName',showShopPhone:'showShopPhone',showShopAddress:'showShopAddress',appLanguage:'appLanguage',shopName:'shopName',receiptWidth:'receiptWidth',labelSize:'labelSize',receiptPrinter:'receiptPrinter',barcodePrinter:'barcodePrinter',labelPrice:'labelPrice',labelShop:'labelShop',labelCode:'labelCode',labelName:'labelName',customPaperWidth:'customPaperWidth',customPaperHeight:'customPaperHeight',receiptPhone:'receiptPhone',receiptCustomer:'receiptCustomer',receiptPayment:'receiptPayment',receiptFooter:'receiptFooter',receiptCopies:'receiptCopies',barcodeCopies:'barcodeCopies',receiptOrientation:'receiptOrientation',openingCash:'openingCash'})) { if ($(id) && settings[key] !== undefined) $(id).value = settings[key]; }
      window.renderAll();
      window.toast('تم التحقق من النسخة واستعادتها بنجاح');
      await window.refreshExternalBackups();
    } catch (error) { window.toast('فشلت استعادة النسخة: ' + error.message); }
  };

  // All print and backup services are loaded by Electron's preload bridge.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => window.refreshExternalBackups());
  else window.refreshExternalBackups();
})();
