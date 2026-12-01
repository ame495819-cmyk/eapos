'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');

const filename = path.join(os.tmpdir(), \`eapos-edge-cases-\${process.pid}-\${Date.now()}.sqlite\`);
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(filename + suffix); } catch {}
}

const today = new Date().toISOString();
const db = openDatabase(filename, 2);

const state = {
  settings: { openingCash: 100 },
  items: [
    { id: 'RETURN', name: 'صنف مرتجعات', qty: 20, cost: 5, avgCost: 5, price: 10, code: '90000001', baseUnit: 'قطعة' },
    { id: 'PURCHASE-RETURN', name: 'صنف مرتجع شراء', qty: 10, cost: 5, avgCost: 5, price: 15, code: '90000002', baseUnit: 'قطعة' },
    { id: 'CARTON', name: 'صنف وحدة كرتونة', qty: 30, cost: 10, avgCost: 10, price: 60, code: '90000003', baseUnit: 'قطعة', units: [{ name: 'كرتونة', factor: 6 }] },
    { id: 'VOID', name: 'صنف إلغاء', qty: 5, cost: 4, avgCost: 4, price: 12, code: '90000004', baseUnit: 'قطعة' },
    { id: 'STOCK', name: 'صنف جرد', qty: 10, cost: 3, avgCost: 3, price: 8, code: '90000005', baseUnit: 'قطعة' }
  ],
  categories: [],
  suppliers: [{ id: 'SUP-EDGE', name: 'مورد اختبارات' }],
  customers: [],
  sales: [], purchases: [], salesReturns: [], purchaseReturns: [],
  supplierPayments: [], customerPayments: [], supplierCredits: [], customerCredits: [],
  cashMovements: [], cardTransactions: [], stockMovements: [], expenses: [],
  quotations: [], maintenance: [], technicians: [], stocktakes: [], auditLog: [],
  shifts: [], users: [], voidedSales: []
};

let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks++; };
const expectReject = (fn, pattern, message) => {
  assert.throws(fn, pattern, message);
  checks++;
};

try {
  db.saveState(state);

  // Partial returns must be cumulative, reject duplicate IDs, and never exceed sold quantity.
  db.createSale({
    id: 'SALE-RETURN-LIMIT', date: today, customer: 'عميل اختبار', pay: 'نقدي',
    items: [{ id: 'RETURN', qty: 2, price: 10 }], subtotal: 20, discount: 0, total: 20, paid: 20
  });
  db.createSaleReturn({
    id: 'RETURN-PART-1', saleId: 'SALE-RETURN-LIMIT', date: today, total: 10,
    items: [{ id: 'RETURN', qty: 1 }]
  });
  const beforeRejectedSaleReturn = db.getItemRecord('RETURN').qty;
  expectReject(() => db.createSaleReturn({
    id: 'RETURN-PART-1', saleId: 'SALE-RETURN-LIMIT', date: today, total: 10,
    items: [{ id: 'RETURN', qty: 1 }]
  }), /رقم المرتجع غير صالح أو مستخدم/, 'duplicate sale-return ID must be rejected');
  expectReject(() => db.createSaleReturn({
    id: 'RETURN-OVER', saleId: 'SALE-RETURN-LIMIT', date: today, total: 20,
    items: [{ id: 'RETURN', qty: 2 }]
  }), /تتجاوز المتبقي/, 'cumulative sale returns must not exceed the sold quantity');
  check(db.getItemRecord('RETURN').qty === beforeRejectedSaleReturn, 'rejected sale return must roll back stock');
  check(db.loadState().salesReturns.length === 1, 'rejected sale return must not create a ledger row');

  // Purchase returns must be cumulative and bounded by the original purchased quantity.
  db.createPurchase({
    id: 'PURCHASE-RETURN-LIMIT', supplierId: 'SUP-EDGE', date: today, pay: 'آجل', paid: 0,
    items: [{ id: 'PURCHASE-RETURN', qty: 2, cost: 10 }], subtotal: 20, discount: 0, total: 20
  });
  db.createPurchaseReturn({
    id: 'PURCHASE-RETURN-PART-1', purchaseId: 'PURCHASE-RETURN-LIMIT', date: today, total: 10,
    items: [{ id: 'PURCHASE-RETURN', qty: 1 }]
  });
  const beforeRejectedPurchaseReturn = db.getItemRecord('PURCHASE-RETURN').qty;
  expectReject(() => db.createPurchaseReturn({
    id: 'PURCHASE-RETURN-OVER', purchaseId: 'PURCHASE-RETURN-LIMIT', date: today, total: 10,
    items: [{ id: 'PURCHASE-RETURN', qty: 1.5 }]
  }), /تتجاوز المتاح/, 'cumulative purchase returns must not exceed the purchased quantity');
  check(db.getItemRecord('PURCHASE-RETURN').qty === beforeRejectedPurchaseReturn, 'rejected purchase return must roll back stock');
  check(db.loadState().purchaseReturns.length === 1, 'rejected purchase return must not create a ledger row');

  // Unit conversion must affect stock in base units, and returns must restore the same base quantity.
  db.createSale({
    id: 'SALE-CARTON', date: today, customer: 'عميل اختبار', pay: 'نقدي',
    items: [{ id: 'CARTON', qty: 2, price: 60, unit: 'كرتونة', unitFactor: 6 }],
    subtotal: 120, discount: 0, total: 120, paid: 120
  });
  check(db.getItemRecord('CARTON').qty === 18, 'two cartons must deduct twelve base units');
  db.createSaleReturn({
    id: 'RETURN-CARTON', saleId: 'SALE-CARTON', date: today, total: 60,
    items: [{ id: 'CARTON', qty: 1, unit: 'كرتونة', unitFactor: 6, price: 60 }]
  });
  check(db.getItemRecord('CARTON').qty === 24, 'one returned carton must restore six base units');
  const cartonReturn = db.loadState().salesReturns.find(x => x.id === 'RETURN-CARTON');
  check(cartonReturn.items[0].unitFactor === 6, 'return must retain the original unit conversion factor');

  // A valid same-day void must restore stock, reverse the cash movement, and preserve an audit snapshot.
  const cashBeforeVoid = db.loadState().cashMovements.reduce((sum, row) => sum + (row.direction === 'in' ? 1 : -1) * Number(row.amount || 0), 0);
  db.createSale({
    id: 'SALE-VOID-EDGE', date: today, customer: 'عميل اختبار', pay: 'نقدي',
    items: [{ id: 'VOID', qty: 2, price: 12 }], subtotal: 24, discount: 0, total: 24, paid: 24
  });
  check(db.getItemRecord('VOID').qty === 3, 'sale must deduct stock before void');
  db.voidSale({ id: 'SALE-VOID-EDGE', user: 'اختبار', reason: 'اختبار الإلغاء' });
  check(db.getItemRecord('VOID').qty === 5, 'void must restore the exact sold quantity');
  const voidState = db.loadState();
  check(!voidState.sales.some(row => row.id === 'SALE-VOID-EDGE'), 'voided sale must leave the active sales ledger');
  check(voidState.voidedSales.some(row => row.id === 'SALE-VOID-EDGE' && row.voidReason === 'اختبار الإلغاء'), 'void must preserve the invoice snapshot and reason');
  check(!voidState.cashMovements.some(row => row.ref === 'SALE-VOID-EDGE'), 'void must remove the original cash movement');
  check(voidState.cashMovements.reduce((sum, row) => sum + (row.direction === 'in' ? 1 : -1) * Number(row.amount || 0), 0) === cashBeforeVoid, 'void must reverse its cash effect exactly');
  expectReject(() => db.voidSale({ id: 'SALE-VOID-EDGE', user: 'اختبار' }), /غير موجودة أو ملغاة بالفعل/, 'a voided sale cannot be voided twice');

  // Stocktake must write exact differences and reject duplicate/negative quantities atomically.
  db.createStocktake({
    id: 'STOCKTAKE-EDGE', date: today,
    quantities: [{ itemId: 'STOCK', qty: 7 }, { itemId: 'RETURN', qty: 19 }]
  });
  check(db.getItemRecord('STOCK').qty === 7, 'stocktake must set the counted stock');
  check(db.getItemRecord('RETURN').qty === 19, 'stocktake must apply all valid counted quantities');
  const stocktakeState = db.loadState();
  check(stocktakeState.stockMovements.some(row => row.ref === 'STOCKTAKE-EDGE' && row.itemId === 'STOCK' && row.qty === -3), 'stocktake must record the exact negative difference');
  check(stocktakeState.stockMovements.some(row => row.ref === 'STOCKTAKE-EDGE' && row.itemId === 'RETURN' && row.qty === -1), 'stocktake must record the second item difference');
  expectReject(() => db.createStocktake({
    id: 'STOCKTAKE-DUPLICATE', date: today,
    quantities: [{ itemId: 'STOCK', qty: 6 }, { itemId: 'STOCK', qty: 5 }]
  }), /الصنف مكرر/, 'stocktake must reject duplicate item rows');
  expectReject(() => db.createStocktake({
    id: 'STOCKTAKE-NEGATIVE', date: today,
    quantities: [{ itemId: 'STOCK', qty: -1 }]
  }), /غير سالبة/, 'stocktake must reject negative counted quantities');
  check(db.getItemRecord('STOCK').qty === 7, 'invalid stocktake must not partially change inventory');

  const integrity = db.info().integrity;
  check(integrity === 'ok', 'SQLite integrity check must pass after edge-case tests');

  console.log(JSON.stringify({
    status: 'PASS',
    checks,
    scenarios: [
      'duplicate and over-quantity sale returns',
      'over-quantity purchase returns',
      'base-unit conversion through sale and return',
      'sale void stock/cash/audit reversal',
      'stocktake exact differences and atomic rejection',
      'SQLite integrity'
    ],
    finalStock: {
      saleReturnItem: db.getItemRecord('RETURN').qty,
      purchaseReturnItem: db.getItemRecord('PURCHASE-RETURN').qty,
      cartonItem: db.getItemRecord('CARTON').qty,
      voidItem: db.getItemRecord('VOID').qty,
      stocktakeItem: db.getItemRecord('STOCK').qty
    },
    integrity
  }, null, 2));
} finally {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(filename + suffix); } catch {}
  }
}
