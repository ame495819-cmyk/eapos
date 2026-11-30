/* EaPOS v1.4.16 — single receipt renderer.
 *
 * v1.4.16: thermal rolls are laid out on the PRINTABLE width, not the paper
 * width. An "80 mm" printer (Xprinter XP-80 and most others) only prints 72 mm
 * ("80(72)mm" in the Windows driver) and a 58 mm printer prints 48 mm. Laying
 * the receipt out on 80 mm made the driver cut ~8 mm off the right edge, which
 * in Arabic is the start of every line.
 *
 * One function builds the HTML for BOTH the on-screen preview and the physical
 * print, so what the user previews is what the printer receives. Layout is a
 * normal document flow (not absolute positioning): item names wrap, the height
 * follows the content, and nothing can overlap or be clipped.
 *
 * Works in the renderer (window.EaposReceipt) and in Node tests (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EaposReceipt = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const SECTIONS = ['logo', 'shopName', 'shopPhone', 'shopAddress', 'title', 'date', 'customer', 'items', 'total', 'payment', 'footer'];
  const DEFAULTS = {
    logo: { y: 1, fontSize: 8, align: 'center', bold: false, visible: true, w: 40, h: 16 },
    shopName: { y: 2, fontSize: 17, align: 'center', bold: true, visible: true },
    shopPhone: { y: 9, fontSize: 10, align: 'center', bold: false, visible: true },
    shopAddress: { y: 13, fontSize: 9, align: 'center', bold: false, visible: true },
    title: { y: 20, fontSize: 14, align: 'center', bold: true, visible: true },
    date: { y: 27, fontSize: 9, align: 'center', bold: false, visible: true },
    customer: { y: 33, fontSize: 10, align: 'start', bold: false, visible: true },
    items: { y: 41, fontSize: 10, align: 'start', bold: false, visible: true },
    total: { y: 88, fontSize: 15, align: 'center', bold: true, visible: true },
    payment: { y: 98, fontSize: 10, align: 'start', bold: false, visible: true },
    footer: { y: 106, fontSize: 10, align: 'center', bold: false, visible: true }
  };
  const LABELS = {
    ar: { title: 'فاتورة بيع', customer: 'العميل', payment: 'طريقة الدفع', item: 'الصنف', qty: 'الكمية', price: 'السعر', lineTotal: 'الإجمالي', subtotal: 'المجموع الفرعي', discount: 'الخصم', tax: 'الضريبة', total: 'الإجمالي', paid: 'المدفوع', remaining: 'المتبقي', currency: 'ج.م', cash: 'عميل نقدي', thanks: 'شكرًا لزيارتكم' },
    en: { title: 'Sales invoice', customer: 'Customer', payment: 'Payment', item: 'Item', qty: 'Qty', price: 'Price', lineTotal: 'Total', subtotal: 'Subtotal', discount: 'Discount', tax: 'Tax', total: 'Total', paid: 'Paid', remaining: 'Remaining', currency: 'EGP', cash: 'Cash customer', thanks: 'Thank you for your visit' }
  };
  const PAPERS = {
    '58mm': { kind: 'roll', width: 58, printable: 48, margin: 1.5, scale: 1 },
    '80mm': { kind: 'roll', width: 80, printable: 72, margin: 2, scale: 1 },
    A5: { kind: 'sheet', width: 148, height: 210, margin: 8, scale: 1.2 },
    A4: { kind: 'sheet', width: 210, height: 297, margin: 10, scale: 1.35 }
  };
  const PAY_EN = { 'نقدي': 'Cash', 'آجل': 'Credit', 'بطاقة': 'Card', 'فيزا': 'Card' };
  const ICONS = { shopName: '🏪', shopPhone: '☎️', shopAddress: '📍', title: '🧾', date: '📅', payment: '💳', customer: '👤' };

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const num = n => { const v = Number(n); return Number.isFinite(v) ? v : 0; };
  const fmtPx = n => String(+Number(n).toFixed(1));

  function resolvePaper(settings) {
    const key = PAPERS[settings.receiptWidth] ? settings.receiptWidth : '80mm';
    const spec = PAPERS[key];
    const landscape = spec.kind === 'sheet' && settings.receiptOrientation === 'landscape';
    // Rolls: use the printer's printable width (auto, or the user's measured value).
    const rawPrint = settings.receiptPrintWidth;
    const customPrint = spec.kind === 'roll' && rawPrint !== undefined && rawPrint !== null && String(rawPrint).trim() !== '' && Number.isFinite(Number(rawPrint)) && Number(rawPrint) > 0;
    const rollWidth = customPrint ? Math.min(spec.width, Math.max(30, Number(rawPrint))) : spec.printable;
    const widthMm = spec.kind === 'roll' ? rollWidth : (landscape ? spec.height : spec.width);
    const raw = settings.receiptMargin;
    const custom = raw !== undefined && raw !== null && String(raw).trim() !== '' && Number.isFinite(Number(raw));
    const margin = Math.min(20, Math.max(0, custom ? Number(raw) : spec.margin));
    const portraitWidth = spec.kind === 'roll' ? widthMm : spec.width;
    return { key, kind: spec.kind, landscape, widthMm, paperWidthMm: spec.width, margin, scale: spec.scale, portraitWidth, portraitHeight: spec.kind === 'sheet' ? spec.height : 0 };
  }

  function sectionConfig(settings, key) {
    const saved = settings.invoiceTemplate && typeof settings.invoiceTemplate === 'object' ? settings.invoiceTemplate[key] : null;
    const cfg = { ...DEFAULTS[key], ...(saved && typeof saved === 'object' ? saved : {}) };
    cfg.y = Number.isFinite(Number(cfg.y)) ? Number(cfg.y) : DEFAULTS[key].y;
    cfg.fontSize = Math.min(48, Math.max(5, Number(cfg.fontSize) || DEFAULTS[key].fontSize));
    cfg.visible = cfg.visible !== false;
    return cfg;
  }

  function safeLogo(value) {
    const logo = String(value || '');
    return /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(logo) ? logo : '';
  }

  function computeTotals(sale) {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const lines = items.map(item => ({ name: String(item?.name ?? ''), qty: num(item?.qty), price: num(item?.price), total: round2(num(item?.qty) * num(item?.price)) }));
    const subtotal = round2(lines.reduce((sum, line) => sum + line.total, 0));
    let discount = num(sale.discount) > 0 ? round2(num(sale.discount)) : (num(sale.discountPercent) > 0 ? round2(subtotal * num(sale.discountPercent) / 100) : 0);
    discount = Math.min(discount, subtotal);
    const taxable = round2(subtotal - discount);
    const tax = num(sale.tax) > 0 ? round2(num(sale.tax)) : (num(sale.taxRate) > 0 ? round2(taxable * num(sale.taxRate) / 100) : 0);
    const total = sale.total !== undefined && sale.total !== null && Number.isFinite(Number(sale.total)) ? round2(Number(sale.total)) : round2(taxable + tax);
    const paid = sale.paid !== undefined && sale.paid !== null && Number.isFinite(Number(sale.paid)) ? round2(Number(sale.paid)) : total;
    const remaining = Math.max(0, round2(total - paid - num(sale.returned)));
    return { lines, subtotal, discount, tax, total, paid, remaining };
  }

  function buildReceipt(sale, settings) {
    sale = sale || {};
    const st = settings || {};
    const lang = st.appLanguage === 'en' ? 'en' : 'ar';
    const L = LABELS[lang];
    const dir = lang === 'en' ? 'ltr' : 'rtl';
    const paper = resolvePaper(st);
    const scale = paper.scale;
    const locale = st.numberFormat === 'latin' ? 'en-US' : 'ar-EG';
    const money = n => `${num(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const withCurrency = n => `<span class="amt"><bdi dir="ltr">${money(n)}</bdi> <span class="cur">${esc(L.currency)}</span></span>`;
    const icons = st.receiptIcons !== 'no';
    const icon = key => (icons && ICONS[key]) ? `<span class="ic">${ICONS[key]}</span> ` : '';
    const t = computeTotals(sale);

    const when = new Date(sale.date);
    const dateText = Number.isNaN(when.getTime()) ? '' : when.toLocaleString(locale);

    const logo = safeLogo(st.printLogo);
    const logoCfg = sectionConfig(st, 'logo');
    const contentWidth = paper.widthMm - paper.margin * 2;
    const logoW = Math.min(contentWidth, Math.max(5, num(st.invoiceTemplate?.logo?.w) || DEFAULTS.logo.w));
    const logoH = Math.max(5, num(st.invoiceTemplate?.logo?.h) || DEFAULTS.logo.h);

    const show = {
      logo: !!logo && logoCfg.visible,
      shopName: st.showShopName !== 'no' && !!st.shopName,
      shopPhone: st.showShopPhone === 'yes' && !!st.shopPhone,
      shopAddress: st.showShopAddress === 'yes' && !!st.shopAddress,
      title: true,
      date: !!dateText,
      customer: st.receiptCustomer !== 'no',
      items: true,
      total: true,
      payment: st.receiptPayment !== 'no',
      footer: true
    };

    const content = {
      logo: () => `<img class="logo" alt="" src="${logo}" style="max-width:${fmtPx(logoW)}mm;max-height:${fmtPx(logoH)}mm">`,
      shopName: () => `${icon('shopName')}${esc(st.shopName)}`,
      shopPhone: () => `${icon('shopPhone')}<bdi dir="ltr">${esc(st.shopPhone)}</bdi>`,
      shopAddress: () => `${icon('shopAddress')}${esc(st.shopAddress)}`,
      title: () => `${icon('title')}${esc(L.title)} <bdi dir="ltr">${esc(sale.id || '')}</bdi>`,
      date: () => `${icon('date')}${esc(dateText)}`,
      customer: () => `${icon('customer')}${esc(L.customer)}: ${esc(sale.customer || L.cash)}`,
      payment: () => `${icon('payment')}${esc(L.payment)}: ${esc((lang === 'en' && PAY_EN[sale.pay]) || sale.pay || '')}`,
      footer: () => esc(st.receiptFooter || L.thanks),
      items: () => paper.kind === 'roll' ? rollItems() : sheetItems(),
      total: () => totalsBlock()
    };

    function rollItems() {
      return `<div class="list">${t.lines.map(line => `<div class="it"><div class="nm">${esc(line.name)}</div><div class="ln"><bdi dir="ltr" class="qp">${fmtQty(line.qty)} × ${money(line.price)}</bdi><bdi dir="ltr" class="lt">${money(line.total)}</bdi></div></div>`).join('')}</div>`;
    }
    function sheetItems() {
      return `<table class="items"><colgroup><col style="width:6%"><col style="width:44%"><col style="width:12%"><col style="width:18%"><col style="width:20%"></colgroup><thead><tr><th>#</th><th>${esc(L.item)}</th><th>${esc(L.qty)}</th><th>${esc(L.price)}</th><th>${esc(L.lineTotal)}</th></tr></thead><tbody>${t.lines.map((line, index) => `<tr><td>${fmtQty(index + 1)}</td><td class="nm">${esc(line.name)}</td><td><bdi dir="ltr">${fmtQty(line.qty)}</bdi></td><td><bdi dir="ltr">${money(line.price)}</bdi></td><td><bdi dir="ltr">${money(line.total)}</bdi></td></tr>`).join('')}</tbody></table>`;
    }
    function fmtQty(q) { return q.toLocaleString(locale, { maximumFractionDigits: 3 }); }
    function totalsBlock() {
      const row = (label, value, cls = '') => `<div class="tr ${cls}"><span>${esc(label)}</span>${withCurrency(value)}</div>`;
      const rows = [];
      if (t.discount > 0 || t.tax > 0) {
        rows.push(row(L.subtotal, t.subtotal));
        if (t.discount > 0) rows.push(row(L.discount, t.discount));
        if (t.tax > 0) rows.push(row(L.tax, t.tax));
      }
      rows.push(row(L.total, t.total, 'grand'));
      const isCredit = sale.pay === 'آجل';
      if (isCredit && t.remaining > 0.004) {
        rows.push(row(L.paid, t.paid));
        rows.push(row(L.remaining, t.remaining));
      }
      return rows.join('');
    }

    const defaultIndex = key => SECTIONS.indexOf(key);
    const order = SECTIONS.filter(key => show[key]).map(key => ({ key, cfg: sectionConfig(st, key) }))
      .filter(entry => entry.cfg.visible)
      .sort((a, b) => (a.cfg.y - b.cfg.y) || (defaultIndex(a.key) - defaultIndex(b.key)));

    const alignCss = value => (['left', 'right', 'center', 'start', 'end'].includes(value) ? value : 'start');
    const body = order.map(({ key, cfg }) => {
      const style = `text-align:${alignCss(cfg.align)};font-size:${fmtPx(cfg.fontSize * scale)}px;font-weight:${cfg.bold ? 700 : 400}`;
      return `<div class="sec ${key}" style="${style}">${content[key]()}</div>`;
    }).join('');

    const pageCss = paper.kind === 'sheet' ? `@page{size:${paper.key} ${paper.landscape ? 'landscape' : 'portrait'};margin:0}` : '@page{margin:0}';
    const css = `${pageCss}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
:root{--m:${fmtPx(paper.margin)}mm}
body{width:${fmtPx(paper.widthMm)}mm;max-width:${fmtPx(paper.widthMm)}mm;padding:var(--m)${paper.kind === 'roll' ? ' var(--m) 4mm' : ''};font-family:Tahoma,"Segoe UI",Arial,sans-serif;color:#000;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact;overflow-wrap:anywhere}
.sec{margin:0 0 1.6mm;unicode-bidi:plaintext}
.sec.items,.sec.total{unicode-bidi:normal}
.ic{font-family:"Segoe UI Emoji","Segoe UI Symbol",sans-serif}
.logo{display:block;margin:0 auto;object-fit:contain}
.sec.logo{text-align:center}
.nm{unicode-bidi:plaintext;overflow-wrap:anywhere;word-break:normal}
.list .it{padding:1mm 0;border-bottom:1px dashed #777;break-inside:avoid}
.list .ln{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 2mm;align-items:baseline}
.list .lt{font-weight:700;white-space:nowrap}
.list .qp{white-space:nowrap}
table.items{width:100%;border-collapse:collapse;table-layout:fixed}
table.items thead{display:table-header-group}
table.items th{border-bottom:1.5px solid #000;padding:1mm .8mm;text-align:start;font-weight:700}
table.items td{border-bottom:1px dashed #777;padding:1mm .8mm;vertical-align:top;text-align:start}
table.items tr{break-inside:avoid}
table.items td:nth-child(n+3),table.items th:nth-child(n+3){text-align:end;white-space:nowrap}
.sec.total{border-top:1.5px solid #000;padding-top:1.2mm;margin-top:1.5mm}
${paper.kind === 'sheet' ? '.sec.total{max-width:85mm;margin-inline-start:auto}' : ''}
.tr{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 2mm;align-items:baseline;margin:.6mm 0;font-weight:400;font-size:.72em}
.tr.grand{font-weight:700;font-size:1em}
.amt{white-space:nowrap;unicode-bidi:isolate}
`;
    const html = `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${esc(L.title)} ${esc(sale.id || '')}</title><style>${css}</style></head><body>${body}</body></html>`;

    return {
      html,
      pageSize: { width: Math.round(paper.portraitWidth * 1000), height: Math.round(paper.portraitHeight * 1000) },
      landscape: paper.landscape,
      paper: { key: paper.key, kind: paper.kind, widthMm: paper.widthMm, paperWidthMm: paper.paperWidthMm, marginMm: paper.margin }
    };
  }

  return { buildReceipt, computeTotals, resolvePaper, SECTIONS, DEFAULTS, LABELS };
});
