'use strict';
// v1.4.35: recorded returns and old collections cannot be edited or deleted through a
// routine full-state save; balances, cashbox and profit stay unchanged.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { openDatabase } = require('../src/database.cjs');
const file = path.join(os.tmpdir(), `eapos-ledger-${process.pid}.sqlite`);
for (const x of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + x); } catch {} }
const db = openDatabase(file, 2);
assert.equal(db.hasState(), false, 'a fresh database has no saved application state before first-run setup');
const now = new Date().toISOString();
const empty = k => Object.fromEntries(k.map(x => [x, []]));
db.saveState({ settings: { openingCash: 100 }, ...empty(['categories','suppliers','sales','purchases','salesReturns','purchaseReturns','supplierPayments','customerPayments','supplierCredits','customerCredits','cashMovements','cashCounts','cardTransactions','stockMovements','expenses','quotations','maintenance','technicians','stocktakes','auditLog','shifts','users','voidedSales']),
  items: [{ id: 'I1', name: 'صنف', qty: 10, cost: 10, avgCost: 10, price: 50, code: '00000001', baseUnit: 'قطعة', units: [{ name: 'علبة', factor: 10, price: 500 }] }],
  suppliers: [{ id: 'SU1', name: 'مورد اختبار' }], customers: [{ id: 'CU1', name: 'عميل آجل' }] });
assert.equal(db.hasState(), true, 'saved state is detected after initialization');
db.createSale({ id: 'S1', date: now, customer: 'عميل نقدي', pay: 'نقدي', items: [{ id: 'I1', qty: 2, price: 50 }], subtotal: 100, discount: 0, total: 100, paid: 100 });
db.createSaleReturn({ id: 'SR1', saleId: 'S1', date: now, total: 50, items: [{ id: 'I1', qty: 1 }] });
db.createSale({ id: 'S2', date: now, customer: 'عميل آجل', pay: 'آجل', items: [{ id: 'I1', qty: 2, price: 50 }], subtotal: 100, discount: 0, total: 100, paid: 0 });
db.createCustomerPayment({ id: 'CP1', customer: 'عميل آجل', amount: 40, date: now });

 // The same item can be sold in different units on one invoice. Each return
 // must be limited against its own original unit/price line, not the item ID alone.
 db.adjustStock({ itemId: 'I1', qty: 100, ref: 'TEST-STOCK-1' });
 db.createSale({ id: 'S4', date: now, customer: 'عميل نقدي', pay: 'نقدي',
   items: [
     { id: 'I1', qty: 1, price: 50, unit: 'قطعة', unitFactor: 1 },
     { id: 'I1', qty: 1, price: 500, unit: 'علبة', unitFactor: 10 }
   ], subtotal: 550, discount: 0, total: 550, paid: 550 });
 db.createSaleReturn({ id: 'SR4A', saleId: 'S4', date: now, total: 50,
   items: [{ id: 'I1', qty: 1, price: 50, unit: 'قطعة', unitFactor: 1 }] });
 db.createSaleReturn({ id: 'SR4B', saleId: 'S4', date: now, total: 500,
   items: [{ id: 'I1', qty: 1, price: 500, unit: 'علبة', unitFactor: 10 }] });
 assert.throws(() => db.createSaleReturn({ id: 'SR4-AMBIG', saleId: 'S4', date: now, total: 5,
   items: [{ id: 'I1', qty: 0.1 }] }), /أكثر من سطر مطابق/, 'ambiguous item-only return must not guess between piece and carton');
 assert.throws(() => db.createSaleReturn({ id: 'SR4C', saleId: 'S4', date: now, total: 50,
   items: [{ id: 'I1', qty: 1, price: 50, unit: 'قطعة', unitFactor: 1 }] }), /كمية المرتجع تتجاوز/);

 // A stocktake must contain one physical count per item; duplicate rows would
 // otherwise create contradictory consecutive stock movements.
 assert.throws(() => db.createStocktake({ id: 'ST-DUP', date: now, quantities: [
   { itemId: 'I1', qty: 20 }, { itemId: 'I1', qty: 25 }
 ] }), /الصنف مكرر/);

const snap = () => { const s = db.loadState(); const r = db.getDetailedProfitReport({ period: 'all' });
  const cash = s.cashMovements.reduce((n, m) => n + (m.direction === 'in' ? 1 : -1) * Number(m.amount), 0);
  return { returns: s.salesReturns.length, ret: s.salesReturns[0].total, pays: s.customerPayments.length, pay: s.customerPayments[0].amount,
    cash, s2paid: s.sales.find(x => x.id === 'S2').paid, net: r.netSales, profit: r.netProfit ?? r.grossProfit }; };
const before = snap();
assert.equal(before.ret, 50); assert.equal(before.pay, 40);

// Editing a saved sale/purchase must resolve units from the current item master,
// not trust a client-provided conversion factor.
db.createSale({ id: 'S3', date: now, customer: 'عميل نقدي', pay: 'نقدي', items: [{ id: 'I1', qty: 1, price: 50, unit: 'قطعة', unitFactor: 1 }], subtotal: 50, discount: 0, total: 50, paid: 50 });
const savedS3 = db.loadState().sales.find(x => x.id === 'S3');
assert.throws(() => db.updateSale({ ...savedS3, items: [{ id: 'I1', qty: 1, price: 500, unit: 'علبة', unitFactor: 100 }], subtotal: 500, discount: 0, total: 500 }), /معامل تحويل/);
db.createPurchase({ id: 'P1', date: now, supplierId: 'SU1', pay: 'آجل', paid: 0, items: [{ id: 'I1', qty: 1, cost: 10, unit: 'قطعة', unitFactor: 1 }], subtotal: 10, discount: 0, total: 10 });
const savedP1 = db.loadState().purchases.find(x => x.id === 'P1');
assert.throws(() => db.updatePurchase({ ...savedP1, items: [{ id: 'I1', qty: 1, cost: 100, unit: 'علبة', unitFactor: 100 }], subtotal: 100, discount: 0, total: 100 }), /معامل تحويل/);

// A customer with an unpaid invoice cannot be removed or renamed through DB APIs.
const withoutDebtor = db.loadState();
withoutDebtor.customers = withoutDebtor.customers.filter(c => c.id !== 'CU1');
assert.throws(() => db.saveState(withoutDebtor), /لا يمكن حذف العميل.*مديوني/);
assert.throws(() => db.upsertRecord('customers', { ...db.loadState().customers.find(c => c.id === 'CU1'), name: 'اسم جديد' }), /لا يمكن تغيير اسم عميل عليه مديونية/);

// Cash counts are audit records, not editable cash movements. Routine full-state saves
// must not be able to change or remove a previously recorded count.
const cashBeforeCount = db.loadState();
const expectedCash = 100 + cashBeforeCount.cashMovements.reduce((sum, m) => sum + (m.direction === 'in' ? 1 : -1) * Number(m.amount || 0), 0);
const countState = db.createCashCount({ id: 'COUNT-1', date: now, actual: expectedCash - 15, note: 'اختبار' });
const count = countState.cashCounts.find(x => x.id === 'COUNT-1');
assert.ok(count, 'cash count is stored');
assert.equal(count.actual, expectedCash - 15);
assert.equal(count.difference, -15, 'cash count stores the variance without posting it');
const tamperedCounts = db.loadState();
tamperedCounts.cashCounts[0].actual = 1;
tamperedCounts.cashCounts = [];
db.saveState(tamperedCounts);
assert.equal(db.loadState().cashCounts.find(x => x.id === 'COUNT-1').actual, expectedCash - 15, 'cash count cannot be edited or deleted through routine save');

// A stale full-state save must not rewrite item balances/costs or erase the
// item master list. Explicit restore/import remains the separate replacement path.
const staleState = db.loadState();
staleState.items[0].qty = 500;
staleState.items[0].cost = 500;
staleState.items[0].avgCost = 450;
db.saveState(staleState);
assert.equal(db.loadState().items.find(x => x.id === 'I1').qty, 100, 'full-state save cannot rewrite stock quantity');
assert.equal(db.loadState().items.find(x => x.id === 'I1').cost, 10, 'full-state save cannot rewrite purchase cost');
const missingItemsState = db.loadState();
missingItemsState.items = [];
db.saveState(missingItemsState);
assert.ok(db.loadState().items.some(x => x.id === 'I1'), 'partial/stale full-state save cannot delete an existing item');

// Generic item edits cannot alter live stock or purchase cost. Only the
// dedicated purchase/stock-adjustment/stocktake operations may do that.
db.upsertRecord('items', { ...db.loadState().items.find(x => x.id === 'I1'), name: 'صنف معدل', qty: 999, cost: 999, avgCost: 777, price: 55 });
const protectedItem = db.loadState().items.find(x => x.id === 'I1');
assert.equal(protectedItem.qty, 100, 'generic item edit cannot change stock quantity');
assert.equal(protectedItem.cost, 10, 'generic item edit cannot change purchase cost');
assert.equal(protectedItem.avgCost, 10, 'generic item edit cannot change average purchase cost');
assert.equal(protectedItem.price, 55, 'generic item edit may still change sale price');
assert.ok(db.loadState().auditLog.some(e => e.action === 'item_master_stock_edit_blocked'), 'blocked stock/cost edits are audited');
db.upsertRecord('items', { ...protectedItem, baseUnit: 'كرتونة' });
assert.equal(db.loadState().items.find(x => x.id === 'I1').baseUnit, 'قطعة', 'unit conversion cannot be redefined after item history exists');

// Item history and non-zero stock force archive, never physical deletion.
const itemResult = db.removeOrArchiveItem('I1');
assert.equal(itemResult.action, 'archived');
assert.equal(db.loadState().items.find(x => x.id === 'I1').archived, true);

// A used unit name cannot be changed or deleted because old documents retain it.
const pieceUnit = db.loadState().measurementUnits.find(x => x.name === 'قطعة');
db.upsertRecord('measurementUnits', { ...pieceUnit, isActive: true });
const unitState = db.loadState();
unitState.measurementUnits = [{ ...pieceUnit, isActive: true }];
db.saveState(unitState);
const renamedUnitState = db.loadState();
renamedUnitState.measurementUnits[0].name = 'وحدة بديلة';
db.saveState(renamedUnitState);
assert.equal(db.loadState().measurementUnits.find(x => x.name === 'قطعة').name, 'قطعة', 'full-state save cannot rename a referenced unit');
const removedUnitState = db.loadState();
removedUnitState.measurementUnits = [];
db.saveState(removedUnitState);
assert.ok(db.loadState().measurementUnits.some(x => x.name === 'قطعة'), 'full-state save cannot delete a referenced unit');
assert.throws(() => db.upsertRecord('measurementUnits', { ...pieceUnit, name: 'وحدة جديدة' }), /لا يمكن تغيير اسم وحدة مستخدمة/);
assert.throws(() => db.deleteMeasurementUnit(pieceUnit.id), /لا يمكن حذف وحدة مستخدمة/);

// Edit old return and old collection, delete cash movements, through a full save.
const edited = db.loadState();
edited.salesReturns[0].total = 5; edited.salesReturns[0].refundAmount = 5;
edited.customerPayments[0].amount = 400;
edited.cashMovements = [];
db.saveState(edited);
assert.deepEqual(snap(), before, 'editing old returns/collections or deleting cash movements via full save must not change balances, cashbox or profit');

// Delete old return and collection entirely.
const deleted = db.loadState(); deleted.salesReturns = []; deleted.customerPayments = []; deleted.customerCredits = [];
db.saveState(deleted);
assert.deepEqual(snap(), before, 'deleting old returns/collections via full save must be blocked');
assert.ok(db.loadState().auditLog.some(e => e.action === 'ledger_overwrite_blocked'), 'blocked attempts are audited');

// Repeated save of unchanged state must not create audit noise.
const n = db.loadState().auditLog.filter(e => e.action === 'ledger_overwrite_blocked').length;
db.saveState(db.loadState());
assert.equal(db.loadState().auditLog.filter(e => e.action === 'ledger_overwrite_blocked').length, n);

// Explicit, confirmed restore/import still replaces everything.
const restored = db.loadState(); restored.salesReturns = []; restored.customerPayments = [];
db.replaceState(restored);
assert.equal(db.loadState().salesReturns.length, 0); assert.equal(db.loadState().customerPayments.length, 0);

// Physical count and manual quantity adjustment change quantity/value-on-hand
// through immutable movement rows, but retain the moving-average unit cost.
db.upsertRecord('items', { id: 'I-STOCK-VALUE', name: 'صنف قيمة المخزون', qty: 10, cost: 25, avgCost: 25, price: 60, code: '00000991', baseUnit: 'قطعة' });
db.createStocktake({ id: 'ST-VALUE', date: now, quantities: [{ itemId: 'I-STOCK-VALUE', qty: 8 }] });
let stockValueItem = db.getItemRecord('I-STOCK-VALUE');
assert.equal(stockValueItem.qty, 8);
assert.equal(stockValueItem.avgCost, 25, 'stocktake preserves the average unit cost');
let stockValueMoves = db.loadState().stockMovements.filter(m => m.ref === 'ST-VALUE');
assert.equal(stockValueMoves.length, 1);
assert.deepEqual({ qty: stockValueMoves[0].qty, before: stockValueMoves[0].before, after: stockValueMoves[0].after }, { qty: -2, before: 10, after: 8 });
assert.equal(Number((stockValueItem.qty * stockValueItem.avgCost).toFixed(2)), 200, 'stock valuation follows counted quantity times moving-average cost');
db.adjustStock({ itemId: 'I-STOCK-VALUE', qty: 12, ref: 'ADJ-VALUE' });
stockValueItem = db.getItemRecord('I-STOCK-VALUE');
assert.equal(stockValueItem.qty, 12);
assert.equal(stockValueItem.avgCost, 25, 'quantity adjustment does not invent a new acquisition cost');
stockValueMoves = db.loadState().stockMovements.filter(m => m.ref === 'ADJ-VALUE');
assert.equal(stockValueMoves.length, 1);
assert.deepEqual({ qty: stockValueMoves[0].qty, before: stockValueMoves[0].before, after: stockValueMoves[0].after }, { qty: 4, before: 8, after: 12 });

// Supplier deletion follows the same debt/history safeguards as customers.
const supplierWithDebt = db.loadState();
supplierWithDebt.suppliers = supplierWithDebt.suppliers.filter(x => x.id !== 'SU1');
assert.throws(() => db.saveState(supplierWithDebt), /لا يمكن حذف المورد.*مديونية/, 'supplier with an outstanding invoice cannot be deleted');
db.createSupplierPayment({ id: 'SP-SUPPLIER-FULL', supplierId: 'SU1', amount: 10, date: now });
let supplierState = db.loadState();
assert.equal(supplierState.purchases.find(x => x.id === 'P1').paid, 10, 'supplier debt is fully settled before archive');
supplierState.suppliers.find(x => x.id === 'SU1').archived = true;
db.saveState(supplierState);
assert.equal(db.loadState().suppliers.find(x => x.id === 'SU1').archived, true, 'supplier can be archived without deleting linked history');
const removedSupplier = db.loadState();
removedSupplier.suppliers = removedSupplier.suppliers.filter(x => x.id !== 'SU1');
assert.throws(() => db.saveState(removedSupplier), /لا يمكن حذف مورد له سجلات سابقة.*أرشفته/, 'a supplier with historical invoices/payments cannot be deleted even after settlement');
assert.throws(() => db.createPurchase({ id: 'P-ARCHIVED-SUPPLIER', supplierId: 'SU1', date: now, pay: 'آجل', paid: 0, total: 10, items: [{ id: 'I1', qty: 1, cost: 10 }] }), /المورد المحدد غير موجود أو مؤرشف/);
assert.throws(() => db.createSupplierPayment({ id: 'SP-ARCHIVED-SUPPLIER', supplierId: 'SU1', amount: 1, date: now }), /المورد غير موجود أو مؤرشف/);

db.close();
console.log('PASS recorded returns, collections and cash/card movements are immutable through routine saves');
