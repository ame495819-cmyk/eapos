'use strict';

// Isolated synthetic load + ledger-integrity test. Never opens the user's live DB.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.EAPOS_USE_NODE_SQLITE = '1';
const { openDatabase } = require('../src/database.cjs');

const ITEM_COUNT = Number(process.env.EAPOS_STRESS_ITEMS || 5000);
const SALES_COUNT = Number(process.env.EAPOS_STRESS_SALES || 2500);
const PURCHASES_COUNT = Number(process.env.EAPOS_STRESS_PURCHASES || 1000);
const CUSTOMER_COUNT = Number(process.env.EAPOS_STRESS_CUSTOMERS || 100);
const SUPPLIER_COUNT = Number(process.env.EAPOS_STRESS_SUPPLIERS || 100);
const SALE_RETURNS = Number(process.env.EAPOS_STRESS_SALE_RETURNS || 50);
const PURCHASE_RETURNS = Number(process.env.EAPOS_STRESS_PURCHASE_RETURNS || 25);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-stress-'));
const file = path.join(dir, 'stress.sqlite');
const db = openDatabase(file, 2);
const timings = {};
const timed = (name, fn) => {
  const start = process.hrtime.bigint();
  const result = fn();
  timings[name] = Number(process.hrtime.bigint() - start) / 1e6;
  return result;
};
const now = new Date().toISOString();
const sum = (rows, fn) => rows.reduce((n, row) => n + fn(row), 0);
const round = n => Math.round((n + Number.EPSILON) * 100) / 100;

try {
  const items = Array.from({ length: ITEM_COUNT }, (_, i) => ({
    id: `ST-I-${i + 1}`, name: `صنف ضغط ${i + 1}`,
    code: String(i + 1).padStart(8, '0'), qty: 10000,
    cost: 5, avgCost: 5, price: 20, baseUnit: 'قطعة', units: []
  }));
  const customers = Array.from({ length: CUSTOMER_COUNT }, (_, i) => ({
    id: `ST-C-${i + 1}`, name: `عميل ضغط ${i + 1}`, phone: `0100000${String(i + 1).padStart(4, '0')}`
  }));
  const suppliers = Array.from({ length: SUPPLIER_COUNT }, (_, i) => ({
    id: `ST-S-${i + 1}`, name: `مورد ضغط ${i + 1}`
  }));

  timed('seedDatabaseMs', () => db.saveState({
    settings: { openingCash: 0 }, items, categories: [], customers, suppliers,
    sales: [], purchases: [], salesReturns: [], purchaseReturns: [],
    customerPayments: [], supplierPayments: [], customerCredits: [], supplierCredits: [],
    expenses: [], cashMovements: [], cardTransactions: [], stockMovements: [],
    users: [], auditLog: [], maintenance: [], technicians: [], stocktakes: [],
    shifts: [], quotations: [], measurementUnits: [], voidedSales: [], heldSales: []
  }));

  timed('createSalesMs', () => {
    for (let i = 0; i < SALES_COUNT; i++) {
      const customer = customers[i % CUSTOMER_COUNT].name;
      const itemId = items[i % ITEM_COUNT].id;
      db.createSale({
        id: `ST-SALE-${i + 1}`, date: now, customer, pay: 'آجل',
        subtotal: 20, discount: 0, total: 20, paid: 0,
        items: [{ id: itemId, qty: 1, price: 20 }]
      });
    }
  });

  timed('createPurchasesMs', () => {
    for (let i = 0; i < PURCHASES_COUNT; i++) {
      const supplierId = suppliers[i % SUPPLIER_COUNT].id;
      const itemId = items[i % ITEM_COUNT].id;
      db.createPurchase({
        id: `ST-PUR-${i + 1}`, date: now, supplierId, pay: 'آجل',
        subtotal: 10, discount: 0, total: 10, paid: 0,
        items: [{ id: itemId, qty: 2, cost: 5 }]
      });
    }
  });

  timed('saleReturnsMs', () => {
    for (let i = 0; i < SALE_RETURNS; i++) {
      db.createSaleReturn({
        id: `ST-SR-${i + 1}`, saleId: `ST-SALE-${i + 1}`,
        date: now, total: 20,
        items: [{ id: items[(i) % ITEM_COUNT].id, qty: 1 }]
      });
    }
  });


  timed('purchaseReturnsMs', () => {
    for (let i = 0; i < PURCHASE_RETURNS; i++) {
      db.createPurchaseReturn({
        id: `ST-PR-${i + 1}`, purchaseId: `ST-PUR-${i + 1}`,
        date: now, total: 5,
        items: [{ id: items[(i) % ITEM_COUNT].id, qty: 1 }]
      });
    }
  });


  timed('customerCollectionsMs', () => {
    for (let i = 0; i < CUSTOMER_COUNT; i++) {
      db.createCustomerPayment({
        id: `ST-CP-${i + 1}`, customer: customers[i].name, amount: 10, date: now
      });
    }
  });


  timed('supplierPaymentsMs', () => {
    for (let i = 0; i < SUPPLIER_COUNT; i++) {
      db.createSupplierPayment({
        id: `ST-SP-${i + 1}`, supplierId: suppliers[i].id, amount: 5, date: now
      });
    }
  });


  timed('indexedItemLookupsMs', () => {
    for (let i = 0; i < 1000; i++) {
      const found = db.getItemRecord(items[(i * 17) % ITEM_COUNT].id);
      assert.ok(found, `item lookup ${i} must resolve`);
    }
  });

  const state = timed('fullStateLoadMs', () => db.loadState());
  const report = timed('profitReportMs', () => db.getDetailedProfitReport({ period: 'all' }));

  // Independently recompute ledgers from the persisted invoice/payment records.
  const customerDue = round(sum(state.sales, x => Number(x.total || 0) - Number(x.returned || 0) - Number(x.paid || 0)));
  const supplierDue = round(sum(state.purchases, x => Number(x.total || 0) - Number(x.returned || 0) - Number(x.paid || 0)));
  const cashIn = round(sum(state.cashMovements.filter(x => x.direction === 'in'), x => Number(x.amount || 0)));
  const cashOut = round(sum(state.cashMovements.filter(x => x.direction === 'out'), x => Number(x.amount || 0)));
  const stockQty = round(sum(state.items, x => Number(x.qty || 0)));
  const expectedStockQty = ITEM_COUNT * 10000 - SALES_COUNT + PURCHASES_COUNT * 2 + SALE_RETURNS - PURCHASE_RETURNS;

  assert.equal(state.items.length, ITEM_COUNT, 'all seeded items must persist');
  assert.equal(state.sales.length, SALES_COUNT, 'all sales must persist');
  assert.equal(state.purchases.length, PURCHASES_COUNT, 'all purchases must persist');
  assert.equal(state.salesReturns.length, SALE_RETURNS, 'all sales returns must persist');
  assert.equal(state.purchaseReturns.length, PURCHASE_RETURNS, 'all purchase returns must persist');
  assert.equal(customerDue, round(SALES_COUNT * 20 - CUSTOMER_COUNT * 10 - SALE_RETURNS * 20),
    'customer balances must include collections and sales returns exactly once');
  assert.equal(supplierDue, round(PURCHASES_COUNT * 10 - SUPPLIER_COUNT * 5 - PURCHASE_RETURNS * 5),
    'supplier balances must include payments and purchase returns exactly once');
  assert.equal(cashIn, CUSTOMER_COUNT * 10, 'only customer collections should increase cash');
  assert.equal(cashOut, SUPPLIER_COUNT * 5, 'only supplier payments should decrease cash');
  assert.equal(round(cashIn - cashOut), round(CUSTOMER_COUNT * 10 - SUPPLIER_COUNT * 5));
  assert.equal(stockQty, expectedStockQty, 'total stock must reconcile across sales, purchases and both returns');
  assert.equal(round(report.grossSales), SALES_COUNT * 20, 'gross sales report must match invoices');
  assert.equal(round(report.returnedSales), SALE_RETURNS * 20, 'returned sales report must match sale returns');
  assert.equal(round(report.netSales), (SALES_COUNT - SALE_RETURNS) * 20, 'net sales must equal gross less returns');

  const info = db.info();
  assert.equal(info.integrity, 'ok', 'SQLite quick_check must report ok after the stress workload');
  const totalMs = Object.values(timings).reduce((a, b) => a + b, 0);
  const memory = process.memoryUsage();
  const fileBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
  const walFile = file + '-wal';
  const walBytes = fs.existsSync(walFile) ? fs.statSync(walFile).size : 0;
  const result = {
    status: 'PASS',
    scale: { items: ITEM_COUNT, customers: CUSTOMER_COUNT, suppliers: SUPPLIER_COUNT,
      sales: SALES_COUNT, purchases: PURCHASES_COUNT, saleReturns: SALE_RETURNS,
      purchaseReturns: PURCHASE_RETURNS },
    timingsMs: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)])),
    totalMeasuredMs: Math.round(totalMs),
    memoryMb: { rss: Math.round(memory.rss / 1048576), heapUsed: Math.round(memory.heapUsed / 1048576) },
    databaseFileMb: Number((fileBytes / 1048576).toFixed(2)),
    walFileMb: Number((walBytes / 1048576).toFixed(2)),
    ledgerChecks: {
      customerDue, supplierDue, cashIn, cashOut, stockQty,
      expectedStockQty, grossSales: round(report.grossSales),
      returnedSales: round(report.returnedSales), netSales: round(report.netSales)
    },
    databaseCounts: info.counts || null
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
