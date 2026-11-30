'use strict';
// يتأكد أن التصفير لا يتعلق على قاعدة كبيرة: 5,000 صنف + 20,000 فاتورة + 20,000 حركة خزنة.
process.env.EAPOS_USE_NODE_SQLITE = '1';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-reset-large-'));
const db = openDatabase(path.join(dir, 'db.sqlite'), 2);
const items = Array.from({ length: 5000 }, (_, i) => ({ id: 'I' + i, name: 'صنف ' + i, code: 'C' + i, barcode: 'B' + i, cost: 5, price: 9, qty: 100, baseUnit: 'قطعة', units: [] }));
const sales = [], cash = [];
for (let i = 0; i < 20000; i += 1) {
  const date = new Date(Date.now() - i * 60000).toISOString();
  sales.push({ id: 'S' + i, date, customer: 'عميل نقدي', pay: 'نقدي', subtotal: 27, total: 27, paid: 27,
    items: [0, 1, 2].map(k => ({ id: 'I' + ((i + k) % 5000), name: 'x', qty: 1, price: 9, cost: 5, unit: 'قطعة', unitFactor: 1 })) });
  cash.push({ id: 'M' + i, date, direction: 'in', amount: 27, ref: 'S' + i, description: 'بيع' });
}
const t0 = Date.now();
db.saveState({ settings: { shop: 'x' }, items, categories: [{ id: 'C1', name: 'قسم' }], sales, cashMovements: cash, shifts: [] });
const seed = Date.now() - t0;
const tl = Date.now(); db.loadState(); const loadMs = Date.now() - tl;
const t1 = Date.now();
const r = db.resetData({ scope: 'all', confirm: 'تصفير' });
const resetMs = Date.now() - t1;
const st = db.loadState();
assert.equal(r.reset, true);
assert.equal(st.sales.length, 0); assert.equal(st.items.length, 0); assert.equal(st.cashMovements.length, 0);
assert.ok(st.auditLog.some(a => a.action === 'data_reset'));
console.log(`seed ${seed}ms, one full loadState ${loadMs}ms, reset(all) ${resetMs}ms`);
assert.ok(resetMs < 15000, 'reset took too long: ' + resetMs + 'ms');
console.log('PASS large-database reset completes quickly and leaves a clean, usable database');
