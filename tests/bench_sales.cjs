'use strict';
process.env.EAPOS_USE_NODE_SQLITE = '1';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-sale-bench-'));
const db = openDatabase(path.join(directory, 'eapos.sqlite'), 2);
try {
  const items = Array.from({ length: 5000 }, (_, i) => ({ id: `I${i}`, name: `صنف ${i}`, code: String(i + 1).padStart(8, '0'), cost: 10, avgCost: 10, price: 20, qty: 10000 }));
  db.saveState({ settings: {}, items, categories: [], sales: [], purchases: [], salesReturns: [], purchaseReturns: [], customers: [], suppliers: [], expenses: [], cashMovements: [], stockMovements: [], cardTransactions: [], auditLog: [], shifts: [], users: [], quotations: [], measurementUnits: [], stocktakes: [], supplierPayments: [], customerPayments: [], customerCredits: [], supplierCredits: [], maintenance: [], technicians: [], voidedSales: [] });
  const count = Number(process.argv[2] || 1000);
  const start = process.hrtime.bigint();
  for (let i = 0; i < count; i++) {
    db.createSale({ id: `BENCH-S-${i}`, date: new Date().toISOString(), customer: 'عميل نقدي', pay: 'نقدي', subtotal: 20, total: 20, paid: 20, items: [{ id: `I${i % 5000}`, qty: 1, price: 20 }] });
  }
  const totalMs = Number(process.hrtime.bigint() - start) / 1e6;
  const saved = db.loadState().sales.length;
  const maxMs = Number(process.env.EAPOS_BENCH_MAX_MS || 120000);
  console.log(JSON.stringify({ items: 5000, invoices: count, totalMs: Math.round(totalMs), averageMs: Number((totalMs / count).toFixed(3)), savedInvoices: saved, maxAllowedMs: maxMs }, null, 2));
  if (saved !== count) throw new Error(`Expected ${count} saved invoices, got ${saved}`);
  if (totalMs > maxMs) throw new Error(`Sales benchmark exceeded ${maxMs} ms: ${Math.round(totalMs)} ms`);
} finally {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
