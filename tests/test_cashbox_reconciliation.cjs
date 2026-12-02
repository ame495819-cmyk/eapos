'use strict';
// v1.4.36: whole-drawer cashbox must equal the sum of department balances (opening included),
// and a department opening balance is frozen after cash movements exist.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const { compute, totalOpening } = require('../src/departments.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eapos-recon-'));
const db = openDatabase(path.join(dir, 't.sqlite'), 2);
const date = new Date().toISOString();
try {
  db.saveState({
    settings: { openingCash: 100, deptOpening: { A: 300, B: 200 } },
    categories: [{ id: 'A', name: 'حديد', openingCash: 300 }, { id: 'B', name: 'بويات', openingCash: 200 }],
    items: [
      { id: 'IA', name: 'سيخ', code: '00000001', cost: 6, avgCost: 6, price: 10, qty: 50, catId: 'A' },
      { id: 'IB', name: 'بوية', code: '00000002', cost: 20, avgCost: 20, price: 50, qty: 10, catId: 'B' }
    ], sales: [], salesReturns: [], purchases: [], purchaseReturns: [], expenses: [], supplierPayments: [], customerPayments: [],
    cashMovements: [], cardTransactions: [], stockMovements: [], stocktakes: [], auditLog: [], shifts: [], customers: [], suppliers: [],
    users: [], customerCredits: [], supplierCredits: [], quotations: [], maintenance: [], technicians: [], voidedSales: []
  });
  assert.equal(totalOpening(db.loadState()), 600);

  const drawer = s => totalOpening(s) + s.cashMovements.reduce((n, m) => n + (m.direction === 'in' ? 1 : -1) * Number(m.amount), 0);
  const deptSum = s => compute(s, {}).rows.reduce((n, r) => n + r.openingCash + r.cashNet, 0);
  const check = label => { const s = db.loadState(); assert.equal(Math.round(drawer(s) * 100), Math.round(deptSum(s) * 100), label); };

  check('before any movement');
  db.createSale({ id: 'S1', date, customer: 'عميل نقدي', pay: 'نقدي', items: [{ id: 'IA', qty: 5, price: 10 }, { id: 'IB', qty: 1, price: 50 }], subtotal: 100, discount: 0, total: 100, paid: 100 });
  check('after cash sale');
  db.createDepartmentTransfer({ id: 'T1', fromDeptId: 'A', toDeptId: 'B', amount: 30, date });
  check('after transfer');
  db.createExpense({ id: 'E1', desc: 'مصروف', amount: 25, date: date.slice(0, 10), deptId: 'B' });
  check('after expense');

  // Frozen department opening after movements; audited; nothing changes.
  const before = JSON.stringify(db.loadState().settings.deptOpening);
  assert.throws(() => db.updateDepartmentOpening({ deptId: 'A', amount: 999 }), /بعد تسجيل حركات/);
  assert.equal(JSON.stringify(db.loadState().settings.deptOpening), before);
  assert.equal(db.loadState().auditLog.some(x => x.action === 'department_opening_change_blocked'), true);
  // Same value is a no-op, not an error.
  db.updateDepartmentOpening({ deptId: 'A', amount: 300 });
  check('after no-op opening save');
  console.log('cashbox reconciliation tests passed');
} finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
