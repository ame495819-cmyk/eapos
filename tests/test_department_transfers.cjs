'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const { compute } = require('../src/departments.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-department-ledger-'));
const db = openDatabase(path.join(dir, 'test.sqlite'), 2);
const date = new Date().toISOString();
try {
  db.saveState({
    settings: {},
    categories: [{ id: 'A', name: 'حديد' }, { id: 'B', name: 'بويات' }],
    items: [
      { id: 'IA', name: 'سيخ حديد', code: '00000001', cost: 6, avgCost: 6, price: 10, qty: 20, catId: 'A' },
      { id: 'IB', name: 'جردل بوية', code: '00000002', cost: 20, avgCost: 20, price: 50, qty: 5, catId: 'B' }
    ], sales: [], salesReturns: [], purchases: [], purchaseReturns: [], expenses: [],
    supplierPayments: [], customerPayments: [], cashMovements: [], cardTransactions: [],
    stockMovements: [], stocktakes: [], auditLog: [], shifts: [], customers: [], suppliers: [],
    users: [], customerCredits: [], supplierCredits: [], quotations: [], maintenance: [], technicians: [], voidedSales: []
  });
  db.setAuditActor({ name: 'موظف اختبار' });
  db.createSale({ id: 'SALE-1', date, customer: 'عميل نقدي', pay: 'نقدي', total: 150, paid: 150, discount: 0,
    items: [{ id: 'IA', qty: 10, price: 10 }, { id: 'IB', qty: 1, price: 50 }] });
  db.createSaleReturn({ id: 'RET-1', saleId: 'SALE-1', date, total: 50, items: [{ id: 'IB', qty: 1, price: 50 }] });
  let state = db.loadState();
  const refund = state.cashMovements.find(x => x.description === 'رد قيمة مرتجع بيع');
  assert.equal(refund.returnId, 'RET-1');
  assert.equal(refund.createdBy, 'موظف اختبار');
  let report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'A').cashOut, 0);
  assert.equal(report.rows.find(x => x.id === 'B').cashOut, 50);

  const transfer = db.createDepartmentTransfer({ id: 'TRANSFER-1', fromDeptId: 'A', toDeptId: 'B', amount: 20, date });
  assert.equal(transfer.movements.length, 2);
  assert(transfer.movements.every(x => x.createdBy === 'موظف اختبار'));
  state = db.loadState();
  report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'A').cashOut, 20);
  assert.equal(report.rows.find(x => x.id === 'B').cashIn, 70);
  assert.equal(state.auditLog.some(x => x.action === 'department_cash_transfer' && x.by === 'موظف اختبار'), true);
  // v1.4.39: a department opening balance is frozen once cash movements exist.
  assert.throws(() => db.updateDepartmentOpening({ deptId: 'A', amount: 125 }), /بعد تسجيل حركات/);
  assert.equal(db.loadState().settings.deptOpening?.A ?? 0, 0);
  assert.equal(db.loadState().auditLog.some(x => x.action === 'department_opening_change_blocked'), true);

  const expenseState = db.createExpense({ id: 'EXP-1', desc: 'مصروف اختبار', amount: 30, date: date.slice(0, 10), deptId: 'A' });
  assert.equal(expenseState.cashMovements.find(x => x.ref === 'EXP-1').createdBy, 'موظف اختبار');
  db.updateExpense({ id: 'EXP-1', desc: 'مصروف اختبار', amount: 30, date: date.slice(0, 10), deptId: 'B' });
  state = db.loadState(); report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'A').cashNet, 80, 'expense reclassification reverses its cash effect in A');
  assert.equal(report.rows.find(x => x.id === 'B').cashNet, -10, 'B carries transfer in 20, refund 50, and expense 30');
  db.voidExpense('EXP-1');
  state = db.loadState(); report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'B').cashNet, 20, 'void reverses the expense in its assigned department');

  // Legacy expenses without a department keep their original general-cash attribution when reclassified.
  state = db.loadState();
  state.expenses.push({ id: 'EXP-LEGACY', desc: 'مصروف قديم', amount: 15, date: date.slice(0, 10), status: 'active' });
  state.cashMovements.push({ id: 'CASH-LEGACY', direction: 'out', amount: 15, description: 'مصروف قديم', ref: 'EXP-LEGACY', date });
  db.saveState(state);
  db.updateExpense({ id: 'EXP-LEGACY', desc: 'مصروف قديم', amount: 15, date: date.slice(0, 10), deptId: 'A' });
  state = db.loadState(); report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'A').cashNet, 65, 'legacy expense is reclassified into A exactly once');
  assert.equal(report.rows.find(x => x.id === '__general').cashNet, 0, 'legacy general movement is reversed in general');
  db.voidExpense('EXP-LEGACY');
  state = db.loadState(); report = compute(state, {});
  assert.equal(report.rows.find(x => x.id === 'A').cashNet, 80, 'legacy expense cancellation reverses the correct department');

  assert.throws(() => db.createDepartmentTransfer({ fromDeptId: 'A', toDeptId: 'A', amount: 10, date }), /قسمين مختلفين/);
  db.createCashMovement({ id: 'CASH-MANUAL', direction: 'out', amount: 5, description: 'سحب يدوي', deptId: 'A', date });
  const manual = db.loadState().cashMovements.find(x => x.id === 'CASH-MANUAL');
  assert.equal(manual.createdBy, 'موظف اختبار'); assert.equal(manual.deptId, 'A');
  const category = db.loadState().categories.find(x => x.id === 'A');
  db.upsertRecord('categories', { ...category, name: 'حديد معدل' });
  const item = db.getItemRecord('IA');
  db.upsertRecord('items', { ...item, price: 21 });
  state = db.loadState();
  assert(state.auditLog.some(x => x.action === 'category_renamed' && x.by === 'موظف اختبار'));
  assert(state.auditLog.some(x => x.action === 'item_price_updated' && x.by === 'موظف اختبار'));
  console.log('PASS department-specific return refunds, employee attribution, and atomic department transfers');
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
