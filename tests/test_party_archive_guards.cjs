'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-party-archive-'));
const db = openDatabase(path.join(dir, 'test.sqlite'), 2);
const date = new Date().toISOString();
const emptyState = () => ({
  settings: {},
  categories: [{ id: 'CAT1', name: 'كهرباء' }],
  items: [{ id: 'I1', name: 'سلك', code: '00000001', qty: 20, cost: 5, avgCost: 5, price: 10, baseUnit: 'قطعة', units: [] }],
  customers: [{ id: 'C1', name: 'عميل اختبار', openingBalance: 100, openingPaid: 0 }],
  suppliers: [{ id: 'S1', name: 'مورد اختبار', openingBalance: 100, openingPaid: 0 }],
  sales: [], purchases: [], salesReturns: [], purchaseReturns: [], expenses: [],
  customerPayments: [], supplierPayments: [], customerCredits: [], supplierCredits: [],
  cashMovements: [], cardTransactions: [], stockMovements: [], stocktakes: [],
  quotations: [], maintenance: [], technicians: [], users: [], shifts: [],
  auditLog: [], measurementUnits: [], voidedSales: []
});

try {
  db.saveState(emptyState());
  let customer = db.loadState().customers[0];
  assert.throws(() => db.upsertRecord('customers', { ...customer, archived: true }), /لا يمكن أرشفة العميل/);
  let state = db.loadState();
  state.customers[0].archived = true;
  assert.throws(() => db.saveState(state), /لا يمكن أرشفة العميل/);
  state = db.loadState();
  state.customers = [];
  assert.throws(() => db.saveState(state), /لا يمكن حذف العميل من قاعدة البيانات/);

  db.createCustomerPayment({ id: 'CP-OPEN', customer: 'عميل اختبار', amount: 100, date });
  customer = db.loadState().customers[0];
  assert.equal(customer.openingPaid, 100);
  db.upsertRecord('customers', { ...customer, archived: true });
  assert.equal(db.loadState().customers[0].archived, true);
  assert.throws(() => db.createCustomerPayment({ id: 'CP-ARCH', customer: 'عميل اختبار', amount: 1, date }), /العميل مؤرشف/);
  assert.throws(() => db.createSale({
    id: 'SALE-ARCH', date, customer: 'عميل اختبار', pay: 'نقدي', total: 10, paid: 10, discount: 0,
    items: [{ id: 'I1', qty: 1, price: 10 }]
  }), /العميل مؤرشف/);

  state = db.loadState();
  state.sales.push({ id: 'SALE-STATE-ARCH', customer: 'عميل اختبار', date, total: 10, paid: 10, items: [] });
  assert.throws(() => db.saveState(state), /العميل مؤرشف/);
  state = db.loadState();
  state.customerPayments.push({ id: 'CP-STATE-ARCH', customer: 'عميل اختبار', amount: 1, date });
  assert.throws(() => db.saveState(state), /العميل مؤرشف/);
  assert.throws(() => db.upsertRecord('quotations', { id: 'Q-ARCH', customer: 'عميل اختبار', items: [] }), /العميل مؤرشف/);
  state = db.loadState();
  state.quotations.push({ id: 'Q-STATE-ARCH', customer: 'عميل اختبار', items: [] });
  assert.throws(() => db.saveState(state), /العميل مؤرشف/);

  db.upsertRecord('customers', { ...db.loadState().customers[0], archived: false });
  db.createSale({
    id: 'SALE-ACTIVE', date, customer: 'عميل اختبار', pay: 'نقدي', total: 10, paid: 10, discount: 0,
    items: [{ id: 'I1', qty: 1, price: 10 }]
  });

  let supplier = db.loadState().suppliers[0];
  assert.throws(() => db.upsertRecord('suppliers', { ...supplier, archived: true }), /لا يمكن أرشفة المورد/);
  state = db.loadState();
  state.suppliers[0].archived = true;
  assert.throws(() => db.saveState(state), /لا يمكن أرشفة المورد/);
  state = db.loadState();
  state.suppliers = [];
  assert.throws(() => db.saveState(state), /لا يمكن حذف المورد من قاعدة البيانات/);

  db.createSupplierPayment({ id: 'SP-OPEN', supplierId: 'S1', amount: 100, date });
  supplier = db.loadState().suppliers[0];
  assert.equal(supplier.openingPaid, 100);
  db.upsertRecord('suppliers', { ...supplier, archived: true });
  assert.equal(db.loadState().suppliers[0].archived, true);
  assert.throws(() => db.createSupplierPayment({ id: 'SP-ARCH', supplierId: 'S1', amount: 1, date }), /المورد غير موجود أو مؤرشف/);
  assert.throws(() => db.createPurchase({
    id: 'PUR-ARCH', date, supplierId: 'S1', pay: 'نقدي', total: 10, paid: 10,
    items: [{ id: 'I1', qty: 1, cost: 10 }]
  }), /المورد المحدد غير موجود أو مؤرشف/);

  state = db.loadState();
  state.purchases.push({ id: 'PUR-STATE-ARCH', supplierId: 'S1', date, total: 10, paid: 10, items: [] });
  assert.throws(() => db.saveState(state), /المورد المحدد غير موجود أو مؤرشف/);
  state = db.loadState();
  state.supplierPayments.push({ id: 'SP-STATE-ARCH', supplierId: 'S1', amount: 1, date });
  assert.throws(() => db.saveState(state), /المورد المحدد غير موجود أو مؤرشف/);

  db.upsertRecord('suppliers', { ...db.loadState().suppliers[0], archived: false });
  db.createPurchase({
    id: 'PUR-ACTIVE', date, supplierId: 'S1', pay: 'نقدي', total: 10, paid: 10,
    items: [{ id: 'I1', qty: 1, cost: 10 }]
  });

  console.log('PASS customer/supplier debt prevents archive and deletion; archived parties cannot receive new transactions through dedicated or full-state writes');
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
