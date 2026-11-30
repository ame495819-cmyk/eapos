'use strict';
// Native HTML printing for EaPOS.
//
// The HTML is written to a temporary file and loaded with loadFile(). It used to
// be sent as a data: URL; encodeURIComponent() inflates Arabic text about 5x, so
// a normal-sized receipt could exceed Chromium's ~2 MB URL limit even though it
// passed our own character-count check. A file has no such limit.
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_HTML_BYTES = 25 * 1024 * 1024;
const MAX_COPIES = 100;
const MIN_PAGE_MICRONS = 20_000;      // 20 mm
const MAX_PAGE_MICRONS = 1_200_000;   // 1.2 m
const MICRONS_PER_CSS_PX = 25400 / 96;
const PRINT_TIMEOUT_MS = 90_000;

function normalizePageSize(pageSize) {
  if (!pageSize || typeof pageSize !== 'object') return null;
  const width = Math.round(Number(pageSize.width));
  const height = Math.round(Number(pageSize.height));
  const inRange = value => Number.isFinite(value) && value >= MIN_PAGE_MICRONS && value <= MAX_PAGE_MICRONS;
  if (!inRange(width)) return null;
  if (Number.isFinite(height) && height === 0) return { width, height: 0 };   // continuous roll: measured later
  if (!inRange(height)) return null;
  return { width, height };
}

function normalizePrintRequest(options) {
  const raw = options?.html;
  if (raw === undefined || raw === null) throw new Error('محتوى الطباعة فارغ (لم يتم إنشاء أي محتوى للفاتورة). أعد فتح الفاتورة وحاول مرة أخرى');
  if (typeof raw !== 'string') throw new Error('نوع محتوى الطباعة غير صالح');
  if (!raw.trim()) throw new Error('محتوى الطباعة فارغ (لم يتم إنشاء أي محتوى للفاتورة). أعد فتح الفاتورة وحاول مرة أخرى');
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > MAX_HTML_BYTES) {
    const mb = value => (value / 1024 / 1024).toFixed(1);
    throw new Error(`حجم محتوى الطباعة ${mb(bytes)} MB يتجاوز الحد المسموح (${mb(MAX_HTML_BYTES)} MB). قلّل عدد البنود أو استخدم شعارًا أصغر`);
  }
  return {
    html: raw,
    printerName: String(options.printerName || '').trim(),
    copies: Math.max(1, Math.min(MAX_COPIES, Math.floor(Number(options.copies) || 1))),
    landscape: !!options.landscape,
    pageSize: normalizePageSize(options.pageSize),
    silent: options.silent !== undefined ? !!options.silent : undefined
  };
}

async function printHtml({ options, BrowserWindow, tempDir, timeoutMs = PRINT_TIMEOUT_MS }) {
  const request = normalizePrintRequest(options);
  await fs.mkdir(tempDir, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(tempDir, 'job-'));
  const file = path.join(workDir, 'print.html');
  let win = null;
  try {
    await fs.writeFile(file, request.html, 'utf8');
    const widthPx = request.pageSize ? Math.max(200, Math.round(request.pageSize.width / MICRONS_PER_CSS_PX)) : 800;
    win = new BrowserWindow({
      show: false, frame: false, width: widthPx, height: 800, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    await win.loadFile(file);

    // Wait for fonts and images, then drop images that failed to decode so a
    // broken logo can never print as an error icon or block the receipt.
    const removed = await win.webContents.executeJavaScript(`(async()=>{
      try{await document.fonts.ready}catch(e){}
      const images=[...document.images];
      await Promise.all(images.map(i=>i.decode?i.decode().catch(()=>{}):Promise.resolve()));
      const bad=images.filter(i=>!i.naturalWidth);
      bad.forEach(i=>i.remove());
      return bad.length;
    })()`);
    if (removed) console.warn(`EaPOS print: ${removed} image(s) could not be decoded and were skipped`);

    let isSilent = request.silent !== undefined ? request.silent : !!request.printerName;
    let targetPrinter = request.printerName;
    if (!targetPrinter && isSilent) {
      try {
        if (win.webContents && typeof win.webContents.getPrintersAsync === 'function') {
          const installed = await win.webContents.getPrintersAsync();
          const def = (installed || []).find(p => p.isDefault) || (installed || [])[0];
          if (def) targetPrinter = def.name;
        }
      } catch (e) {
        console.warn('Failed to resolve default printer for silent print:', e);
      }
    }

    const printOptions = { silent: isSilent, printBackground: true, margins: { marginType: 'none' }, copies: request.copies, landscape: request.landscape };
    if (targetPrinter) printOptions.deviceName = targetPrinter;
    if (request.pageSize) {
      let { width, height } = request.pageSize;
      if (height === 0) {
        // Continuous roll: use the real content height so the printer neither
        // cuts the receipt short nor feeds a blank page.
        const contentPx = Number(await win.webContents.executeJavaScript('Math.ceil(Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0))'));
        const safePx = (Number.isFinite(contentPx) && contentPx > 0 ? contentPx : 400) + 4;
        height = Math.min(MAX_PAGE_MICRONS, Math.max(MIN_PAGE_MICRONS, Math.round(safePx * MICRONS_PER_CSS_PX)));
      }
      printOptions.pageSize = { width, height };
    }

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('انتهت مهلة الطباعة؛ تأكد أن الطابعة متصلة وليست متوقفة مؤقتًا في Windows')), timeoutMs);
      win.webContents.print(printOptions, (success, failureReason) => {
        clearTimeout(timer);
        if (success) resolve(); else reject(new Error(failureReason || 'فشلت الطباعة أو تم إلغاؤها'));
      });
    });
    return { success: true, printerName: request.printerName || 'dialog' };
  } finally {
    try { if (win && !win.isDestroyed()) win.close(); } catch {}
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { printHtml, normalizePrintRequest, normalizePageSize, MAX_HTML_BYTES, MAX_COPIES };
