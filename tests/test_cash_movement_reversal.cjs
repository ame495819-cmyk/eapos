'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const { compute } = require('../src/departments.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-cash-reversal-'));
const db = openDatabase(path.join(dir, 'test.sqlite'), 2);
const date = new Date().toISOString();
try {
  db.saveState({
    settings: { openingCash: 100 },
    categories: [{ id: 'E', name: 'كهرباء' }, { id: 'P', name: 'بويات' }],
    items: [{ id: 'I1', name: 'سلك', code: '00000001', qty: 20, cost: 5, avgCost: 5, price: 10, baseUnit: 'قطعة' }],
    sales: [{ id: 'SALE-LINK', date, customer: 'عميل', pay: 'نقدي', total: 10, paid: 10, items: [] }],
    purchases: [], suppliers: [], customers: [], salesReturns: [], purchaseReturns: [],
    supplierPayments: [], customerPayments: [], supplierCredits: [], customerCredits: [],
    cashMovements: [], cardTransactions: [], expenses: [], stockMovements: [], stocktakes: [],
    quotations: [], maintenance: [], technicians: [], auditLog: [], shifts: [], users: [], voidedSales: [{ id: 'VOID-LINK', saleId: 'VOID-LINK' }]
  });

  const baseline = db.loadState().cashMovements.reduce((sum, m) => sum + (m.direction === 'in' ? 1 : -1) * Number(m.amount), 0);
  db.createCashMovement({ id: 'CM-MANUAL-1', direction: 'in', amount: 25, description: 'توريد نقدية يدوي', deptId: 'E', date });
  const original = db.loadState().cashMovements.find(x => x.id === 'CM-MANUAL-1');
  assert(original);

  db.reverseCashMovement({ id: original.id, reversalId: 'CM-MANUAL-1-REV', date });
  let state = db.loadState();
  const reversal = state.cashMovements.find(x => x.id === 'CM-MANUAL-1-REV');
  assert.equal(reversal.direction, 'out');
  assert.equal(reversal.amount, 25);
  assert.equal(reversal.reversesId, original.id);
  assert.equal(reversal.deptId, 'E', 'reversal stays in the original department');
  const after = state.cashMovements.reduce((sum, m) => sum + (m.direction === 'in' ? 1 : -1) * Number(m.amount), 0);
  assert.equal(after, baseline, 'reversal offsets the original cash movement without deleting it');
  const department = compute(state, {}).rows.find(x => x.id === 'E');
  assert.equal(department.cashNet, 0, 'department cash view is also neutral after reversal');
  assert(state.auditLog.some(x => x.action === 'cash_movement_reversed' && x.details?.originalId === original.id));

  assert.throws(() => db.reverseCashMovement({ id: original.id, reversalId: 'CM-MANUAL-1-REV-2', date }), /تم عكس حركة الخزنة من قبل/);
  assert.throws(() => db.reverseCashMovement({ id: reversal.id, reversalId: 'CM-MANUAL-1-REV-REV', date }), /لا يمكن عكس حركة عكس/);

  db.createCashMovement({ id: 'CM-LINKED-SALE', direction: 'in', amount: 10, description: 'تحصيل فاتورة', ref: 'SALE-LINK', date });
  assert.throws(() => db.reverseCashMovement({ id: 'CM-LINKED-SALE', reversalId: 'CM-LINKED-SALE-REV', date }), /مرتبطة بمستند/);

  db.createCashMovement({ id: 'CM-VOIDED-SALE', direction: 'in', amount: 10, description: 'تحصيل فاتورة ملغاة', ref: 'VOID-LINK', date });
  assert.throws(() => db.reverseCashMovement({ id: 'CM-VOIDED-SALE', reversalId: 'CM-VOIDED-SALE-REV', date }), /مرتبطة بمستند/, 'cash movements linked to voided sales stay protected');

  db.createDepartmentTransfer({ id: 'TRANSFER-LINK', fromDeptId: 'E', toDeptId: 'P', amount: 5, date });
  const transferMovement = db.loadState().cashMovements.find(x => x.transferId === 'TRANSFER-LINK');
  assert(transferMovement);
  assert.throws(() => db.reverseCashMovement({ id: transferMovement.id, reversalId: 'TRANSFER-REV', date }), /مرتبطة بمستند/);

  console.log('PASS manual cash movements reverse append-only; linked documents and transfers cannot be reversed individually');
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
