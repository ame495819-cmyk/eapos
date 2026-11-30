const assert = require('node:assert');
const { compute, GENERAL } = require('../src/departments.js');
const db = {
  categories: [{ id: 'E', name: 'كهرباء' }, { id: 'P', name: 'بويات' }, { id: 'E2', name: 'أسلاك', parentId: 'E' }],
  items: [{ id: 'w', catId: 'E', subId: 'E2', cost: 6 }, { id: 'b', catId: 'P', cost: 40 }],
  sales: [{ id: 'S1', date: '2026-11-30T10:00:00', total: 135, discount: 15,
    items: [{ id: 'w', qty: 10, price: 10, cost: 6 }, { id: 'b', qty: 1, price: 50, cost: 40 }] }],
  salesReturns: [{ id: 'R1', saleId: 'S1', date: '2026-11-30T12:00:00', total: 45, items: [{ id: 'b', qty: 1, price: 50 }] }],
  purchases: [{ id: 'P1', date: '2026-11-29T10:00:00', total: 200, items: [{ id: 'b', qty: 5, cost: 40 }] }],
  supplierPayments: [],
  expenses: [{ id: 'X1', date: '2026-11-30', amount: 30, deptId: 'E' }, { id: 'X2', date: '2026-11-30', amount: 100 }],
  cashMovements: [
    { direction: 'in', amount: 135, ref: 'S1', date: '2026-11-30T10:00:00' },
    { direction: 'out', amount: 45, ref: 'S1', date: '2026-11-30T12:00:00', description: 'رد قيمة مرتجع بيع' },
    { direction: 'out', amount: 200, ref: 'P1', date: '2026-11-29T10:00:00' },
    { direction: 'out', amount: 30, ref: 'X1', date: '2026-11-30T11:00:00' },
    { direction: 'out', amount: 100, ref: 'X2', date: '2026-11-30T11:00:00' }
  ]
};
db.settings = { openingCash: 100, deptOpening: { E: 500, P: 0 } };
const r = compute(db, {});
const E = r.rows.find(x => x.id === 'E'), P = r.rows.find(x => x.id === 'P'), G = r.rows.find(x => x.id === GENERAL);
// discount ratio 135/150 = 0.9 -> electricity 90, paint 45
assert.strictEqual(E.openingCash, 500); assert.strictEqual(P.openingCash, 0); assert.strictEqual(G.openingCash, 100);
assert.strictEqual(E.sales, 90); assert.strictEqual(P.sales, 45);
assert.strictEqual(P.returns, 45); assert.strictEqual(P.netSales, 0);
assert.strictEqual(E.cogs, 60); assert.strictEqual(P.cogs, 0);   // paint cost reversed on return
assert.strictEqual(E.net, 90 - 60 - 30);
assert.strictEqual(G.expenses, 100);
// Cash refund follows the returned paint line, not the original invoice's full mix.
assert.strictEqual(E.cashIn, 90); assert.strictEqual(P.cashIn, 45);
assert.strictEqual(P.cashOut, 200 + 45); assert.strictEqual(E.cashOut, 30);
assert.strictEqual(G.cashOut, 100);
assert.strictEqual(r.totals.cashNet, 135 - 45 - 200 - 130);
// Explicit department assignment is honored for manual cash movements and transfers.
const assigned = compute({ categories: [{ id: 'A', name: 'أ' }, { id: 'B', name: 'ب' }], items: [], sales: [], purchases: [], salesReturns: [], expenses: [], cashMovements: [
  { direction: 'out', amount: 25, deptId: 'A', date: '2026-11-30' },
  { direction: 'in', amount: 25, deptId: 'B', transferId: 'T1', date: '2026-11-30' }
] }, {});
assert.strictEqual(assigned.rows.find(x => x.id === 'A').cashOut, 25);
assert.strictEqual(assigned.rows.find(x => x.id === 'B').cashIn, 25);
// date filter
assert.strictEqual(compute(db, { from: '2026-11-30' }).rows.find(x => x.id === 'P').cashOut, 45);
const openingOnly = compute({ categories: [{ id: 'A', name: 'قسم تجريبي', openingCash: 900 }], settings: { deptOpening: { A: 250 } } }, {});
assert.strictEqual(openingOnly.rows.find(x => x.id === 'A').openingCash, 250);
console.log('departments tests passed');
