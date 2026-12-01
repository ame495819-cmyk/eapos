'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { openDatabase } = require('../src/database.cjs');

const file = path.join(os.tmpdir(), `eapos-financial-${process.pid}.sqlite`);
for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + suffix); } catch {} }
const db = openDatabase(file, 2);
const now = new Date().toISOString();
const state = {
  settings: { openingCash: 100 },
  items: [{ id: 'I1', name: 'صنف اختبار', qty: 10, cost: 10, avgCost: 10, price: 60, code: '00000001', baseUnit: 'قطعة', units: [{ name: 'علبة', factor: 2 }] }],
  categories: [], suppliers: [{ id: 'SUP1', name: 'مورد اختبار' }], customers: [],
  sales: [], purchases: [], salesReturns: [], purchaseReturns: [], supplierPayments: [], customerPayments: [],
  supplierCredits: [], customerCredits: [], cashMovements: [], cardTransactions: [], stockMovements: [],
  expenses: [], quotations: [], maintenance: [], technicians: [], stocktakes: [], auditLog: [], shifts: [], users: [], voidedSales: []
};
db.saveState(state);

// Discounted sale: line subtotal 120, actual invoice total 100.
const sale = { id: 'S1', date: now, customer: 'عميل نقدي', pay: 'نقدي', items: [{ id: 'I1', qty: 2, price: 60 }], subtotal: 120, discount: 20, discountPercent: 0, total: 100, paid: 100 };
db.createSale(sale);
const openingCashEdit = db.loadState();
openingCashEdit.settings.openingCash = 125;
assert.throws(() => db.saveState(openingCashEdit), /لا يمكن تغيير الرصيد الافتتاحي بعد تسجيل حركات مالية/);
assert.equal(db.loadState().settings.openingCash, 100, 'blocked opening cash edit must not silently change the current drawer balance');
assert.throws(() => db.saveSettings({ ...db.loadState().settings, openingCash: 130 }), /لا يمكن تغيير الرصيد الافتتاحي بعد تسجيل حركات مالية/);
const firstReturn = db.createSaleReturn({ id: 'SR1', saleId: 'S1', date: now, total: 60, items: [{ id: 'I1', qty: 1 }] });
let s = db.loadState();
assert.equal(s.salesReturns.find(x => x.id === 'SR1').total, 50, 'discount must be prorated onto return');
assert.equal(s.sales.find(x => x.id === 'S1').paid, 50, 'first refund reduces paid balance');
assert.equal(s.salesReturns.find(x => x.id === 'SR1').refundAmount, 50);
let report = db.getDetailedProfitReport({ period: 'all' });
assert.equal(report.grossSales, 100, 'gross sales must reflect invoice discount');
assert.equal(report.returnedSales, 50, 'returned sales must reflect original invoice discount');
assert.equal(report.netSales, 50);

db.createSaleReturn({ id: 'SR2', saleId: 'S1', date: now, total: 60, items: [{ id: 'I1', qty: 1 }] });
s = db.loadState();
assert.equal(s.sales.find(x => x.id === 'S1').paid, 0);
assert.equal(s.salesReturns.find(x => x.id === 'SR2').refundAmount, 50, 'second refund must not subtract the first refund twice');
assert.equal(s.cashMovements.filter(x => x.direction === 'out' && x.description === 'رد قيمة مرتجع بيع').reduce((a, x) => a + x.amount, 0), 100);
report = db.getDetailedProfitReport({ period: 'all' });
assert.equal(report.netSales, 0);
assert.equal(report.cogs, 0);

// A Visa-funded return must reverse the card settlement, never the cash drawer.
db.createSale({ id: 'S-VISA-RETURN', date: now, customer: 'عميل فيزا', pay: 'فيزا',
  items: [{ id: 'I1', qty: 1, price: 60 }], subtotal: 60, discount: 0, total: 60, paid: 60 });
const cashBeforeVisaReturn = db.loadState().cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
const cardBeforeVisaReturn = db.loadState().cardTransactions.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
db.createSaleReturn({ id: 'SR-VISA-RETURN', saleId: 'S-VISA-RETURN', date: now, total: 30,
  items: [{ id: 'I1', qty: 0.5 }] });
let visaReturnState = db.loadState();
assert.equal(visaReturnState.salesReturns.find(x=>x.id==='SR-VISA-RETURN').cashRefundAmount, 30);
assert.equal(visaReturnState.cardTransactions.filter(x=>x.returnId==='SR-VISA-RETURN'&&x.direction==='out').reduce((n,m)=>n+Number(m.amount||0),0),30,
  'Visa return creates an equal card refund');
assert.equal(visaReturnState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0),cashBeforeVisaReturn,
  'Visa return does not change the cash drawer');
assert.equal(visaReturnState.cardTransactions.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0),cardBeforeVisaReturn-30,
  'Visa balance decreases by the refunded amount');

// Switching a paid sale between cash, card, and credit must reverse the old
// tender and add the new tender exactly once.
const cashBeforeTenderSwitch = db.loadState().cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
const cardBeforeTenderSwitch = db.loadState().cardTransactions.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
db.upsertRecord('items', { id: 'I-TENDER', name: 'صنف تبديل الدفع', qty: 10, cost: 10, avgCost: 10, price: 40, code: '00000088', baseUnit: 'قطعة' });
const tenderSale = { id: 'S-TENDER-SWITCH', date: now, customer: 'عميل طرق دفع', pay: 'نقدي', items: [{ id: 'I-TENDER', qty: 1, price: 40 }], total: 40, paid: 40 };
db.createSale(tenderSale);
let tenderState = db.loadState();
assert.equal(tenderState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeTenderSwitch + 40);
tenderSale.pay = 'فيزا'; db.updateSale(tenderSale);
tenderState = db.loadState();
assert.equal(tenderState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeTenderSwitch, 'cash-to-card switch reverses the cash receipt');
assert.equal(tenderState.cardTransactions.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cardBeforeTenderSwitch + 40, 'cash-to-card switch adds the card receipt');
tenderSale.pay = 'آجل'; tenderSale.customer = 'عميل طرق دفع'; db.updateSale(tenderSale);
tenderState = db.loadState();
assert.equal(tenderState.cardTransactions.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cardBeforeTenderSwitch, 'card-to-credit switch reverses the card receipt');
assert.equal(tenderState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeTenderSwitch, 'credit sale does not create a cash receipt');
tenderSale.pay = 'نقدي'; db.updateSale(tenderSale);
tenderState = db.loadState();
assert.equal(tenderState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeTenderSwitch + 40, 'credit-to-cash switch creates one cash receipt');

// Updating an invoice must preserve the same moving-average cost basis and unit conversion as creation.
db.upsertRecord('items', { id: 'I-EDIT', name: 'صنف اختبار تعديل الفاتورة', qty: 10, cost: 10, avgCost: 15, price: 100, code: '00000089', baseUnit: 'قطعة', units: [{ name: 'علبة', factor: 2 }] });
const s2 = { id: 'S2', date: now, customer: 'عميل نقدي', pay: 'نقدي', items: [{ id: 'I-EDIT', qty: 1, price: 100, unit: 'علبة', unitFactor: 2 }], total: 100, paid: 100 };
db.createSale(s2);
s2.items[0].price = 110;
s2.total = 110;
db.updateSale(s2);
s = db.loadState();
assert.equal(s.sales.find(x => x.id === 'S2').items[0].cost, 30, 'edited sale cost must use avgCost multiplied by unit factor');
assert.equal(s.sales.find(x => x.id === 'S2').items[0].unitFactor, 2);
assert.equal(db.getItemRecord('I-EDIT').qty, 8, 'editing sale preserves base-unit stock deduction');
const invalidSaleUpdate = JSON.parse(JSON.stringify(s.sales.find(x => x.id === 'S2'))); invalidSaleUpdate.pay = 'شيك';
assert.throws(() => db.updateSale(invalidSaleUpdate), /طريقة دفع فاتورة البيع غير صحيحة/);
const invalidDiscountUpdate = JSON.parse(JSON.stringify(s.sales.find(x => x.id === 'S2'))); invalidDiscountUpdate.discount = 9999;
assert.throws(() => db.updateSale(invalidDiscountUpdate), /لا يمكن أن يتجاوز/);

// Supplier return credit is represented both by invoice net balance and a tracking row.
const p1 = { id: 'P1', supplierId: 'SUP1', date: now, pay: 'نقدي', paid: 90, total: 90, discount: 10, discountPercent: 0, items: [{ id: 'I1', qty: 5, cost: 20 }] };
db.createPurchase(p1);
assert(Math.abs(db.loadState().items.find(x => x.id === 'I1').avgCost - 12.7586) < 0.001, 'purchase discount must reduce the moving-average inventory cost using the 9.5 units remaining');
const itemBeforePurchaseReturn = db.getItemRecord('I1');
db.createPurchaseReturn({ id: 'PR1', purchaseId: 'P1', date: now, total: 20, items: [{ id: 'I1', qty: 1 }] });
assert.equal(db.loadState().purchaseReturns.find(x => x.id === 'PR1').total, 18, 'purchase return must include the original invoice discount');
const itemAfterPurchaseReturn = db.getItemRecord('I1');
assert.equal(itemAfterPurchaseReturn.qty, itemBeforePurchaseReturn.qty - 1, 'purchase return removes the returned base quantity');
assert.equal(itemAfterPurchaseReturn.avgCost, itemBeforePurchaseReturn.avgCost, 'removing stock at moving-average valuation preserves the remaining stock unit cost');
db.createPurchase({ id: 'P2', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, total: 100, items: [{ id: 'I1', qty: 5, cost: 20 }] });
db.createSupplierPayment({ id: 'SP1', supplierId: 'SUP1', amount: 50, date: now });
s = db.loadState();
const invoiceNetDue = s.purchases.filter(x => x.supplierId === 'SUP1').reduce((a, x) => a + x.total - (x.returned || 0) - (x.paid || 0), 0);
assert.equal(invoiceNetDue, 32, 'supplier balance must net return credit exactly once');
assert.equal(s.supplierCredits.filter(x => x.supplierId === 'SUP1').reduce((a, x) => a + (x.applied || 0), 0), 18, 'supplier credit should be marked applied');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const proUpdate = fs.readFileSync(path.join(__dirname, '..', 'eapos-pro-update.js'), 'utf8');
const matches = [...html.matchAll(/function supplierBalance\(sid\)\{[\s\S]*?\n\}/g)];
assert(matches.length >= 1, 'supplier balance helper exists');
const helper = matches[matches.length - 1][0];
const uiBalance = vm.runInNewContext(`${helper}; supplierBalance('SUP1')`, { db: s });
assert.equal(uiBalance.due, 32, 'supplier ledger UI must not subtract supplierCredits twice');
assert.equal(uiBalance.credit, 0, 'fully applied supplier credit must not remain available');
// A later payment may still net the invoice's negative balance, but must not
// increment the same supplier-credit tracking row a second time.
db.createSupplierPayment({ id: 'SP2', supplierId: 'SUP1', amount: 32, date: now });
s = db.loadState();
assert.equal(s.supplierCredits.find(x => x.purchaseId === 'P1').applied, 18, 'supplier credit cannot be marked applied more than its original amount');
assert.equal(s.purchases.filter(x => x.supplierId === 'SUP1').reduce((a,x)=>a+x.total-(x.returned||0)-(x.paid||0),0), 0, 'second payment settles the remaining net supplier balance without duplicating credit');
// Editing/deleting invoices with allocated payments must be blocked instead of silently orphaning ledger rows.
const p2ForGuard = db.loadState().purchases.find(x => x.id === 'P2');
assert((db.loadState().supplierPayments.find(x => x.id === 'SP1').allocations || []).some(a => a.invoiceId === 'P2'), 'supplier payment is allocated to P2');
assert.throws(() => db.updatePurchase({ ...p2ForGuard, discount: 1 }), /دفعات مورد موزعة/);
assert.throws(() => db.deletePurchase('P2'), /دفعات مورد موزعة/);
const creditSale = { id: 'S-CREDIT', date: now, customer: 'عميل تحصيل', pay: 'آجل', items: [{ id: 'I1', qty: 1, price: 25 }], total: 25, paid: 0 };
db.createSale(creditSale);
db.createCustomerPayment({ id: 'CP1', customer: 'عميل تحصيل', amount: 10, date: now });
assert(db.info().counts.customer_payment_allocations > 0, 'customer payment allocations are persisted to the indexed allocation table');
assert(db.info().counts.supplier_payment_allocations > 0, 'supplier payment allocations are persisted to the indexed allocation table');
const creditSaleForGuard = db.loadState().sales.find(x => x.id === 'S-CREDIT');
assert.throws(() => db.updateSale({ ...creditSaleForGuard, customer: 'عميل مختلف' }), /تحصيلات عميل موزعة/);
assert.throws(() => db.deleteSale('S-CREDIT'), /تحصيلات لاحقة/);
assert.throws(() => db.voidSale({ id: 'S-CREDIT', user: 'اختبار' }), /مسجل عليها تحصيلات/);
assert(db.loadState().sales.some(x => x.id === 'S-CREDIT'), 'allocated customer payment keeps its invoice intact');

// An overpayment becomes a customer advance, then is consumed against a later
// credit sale without inventing another cash receipt or leaving the advance open.
db.createSale({ id: 'S-ADVANCE-1', date: now, customer: 'عميل رصيد مقدم', pay: 'آجل', items: [{ id: 'I1', qty: 1, price: 20 }], total: 20, paid: 0 });
db.createCustomerPayment({ id: 'CP-ADVANCE', customer: 'عميل رصيد مقدم', amount: 30, date: now });
let advanceState = db.loadState();
let advance = advanceState.customerCredits.find(x => x.sourcePaymentId === 'CP-ADVANCE');
assert.equal(advance.amount, 10, 'overpayment creates only the unapplied advance');
const cashBeforeAdvanceUse = advanceState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
const laterCreditSale = { id: 'S-ADVANCE-2', date: now, customer: 'عميل رصيد مقدم', pay: 'آجل', items: [{ id: 'I1', qty: 1, price: 15 }], total: 15, paid: 0 };
const advanceSaleResult = db.createSale(laterCreditSale);
assert.equal(advanceSaleResult.sale.paid, 10, 'new credit sale consumes the available customer advance');
assert.equal(advanceSaleResult.sale.creditApplied, 10);
assert.equal(advanceSaleResult.creditUpdates[0].applied, 10);
assert.throws(() => db.updateSale({ ...advanceSaleResult.sale, total: 12 }), /استخدمت رصيدًا مقدمًا/);
assert.throws(() => db.deleteSale('S-ADVANCE-2'), /استخدمت رصيدًا مقدمًا/);
assert.throws(() => db.voidSale({ id: 'S-ADVANCE-2', user: 'اختبار' }), /استخدمت رصيدًا مقدمًا/);
advanceState = db.loadState();
assert.equal(advanceState.customerCredits.find(x => x.id === advance.id).applied, 10, 'advance record persists its applied amount');
assert.equal(advanceState.sales.find(x => x.id === 'S-ADVANCE-2').total - advanceState.sales.find(x => x.id === 'S-ADVANCE-2').paid, 5, 'only the remaining invoice amount stays due');
assert.equal(advanceState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeAdvanceUse, 'applying an advance to a later invoice creates no second cash movement');
const cashBeforeAdvanceReturn = advanceState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
db.createSaleReturn({ id: 'SR-ADVANCE-RESTORE', saleId: 'S-ADVANCE-2', date: now, total: 10, items: [{ id: 'I1', qty: 2/3 }] });
advanceState = db.loadState();
const returnedAdvance = advanceState.customerCredits.find(x => x.id === advance.id);
const advanceReturn = advanceState.salesReturns.find(x => x.id === 'SR-ADVANCE-RESTORE');
assert.equal(advanceReturn.creditRestored, 5, 'return restores the advance-funded portion to the customer credit');
assert.equal(advanceReturn.cashRefundAmount, 0, 'advance-funded return is not recorded as a cash refund');
assert.equal(returnedAdvance.applied, 5, 'only the non-returned advance application remains applied');
assert.equal(advanceState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeAdvanceReturn, 'returning advance-funded goods does not reduce the cashbox');
// Mixed funding: return first restores the advance portion, then refunds only
// the later cash collection through the cashbox.
db.createSale({ id: 'S-ADVANCE-MIXED', date: now, customer: 'عميل رصيد مقدم', pay: 'آجل', items: [{ id: 'I1', qty: 1, price: 20 }], total: 20, paid: 0 });
db.createCustomerPayment({ id: 'CP-ADVANCE-MIXED', customer: 'عميل رصيد مقدم', amount: 10, date: now });
const cashBeforeMixedReturn = db.loadState().cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
db.createSaleReturn({ id: 'SR-ADVANCE-MIXED', saleId: 'S-ADVANCE-MIXED', date: now, total: 20, items: [{ id: 'I1', qty: 1 }] });
advanceState = db.loadState();
const mixedReturn = advanceState.salesReturns.find(x => x.id === 'SR-ADVANCE-MIXED');
assert.equal(mixedReturn.refundAmount, 15, 'mixed sale return refunds only the amount actually paid');
assert.equal(mixedReturn.creditRestored, 5, 'mixed sale return restores the advance-funded part');
assert.equal(mixedReturn.cashRefundAmount, 10, 'mixed sale return refunds the later cash collection only');
assert.equal(advanceState.cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeMixedReturn - 10, 'mixed return cashbox outflow equals cash-funded refund only');
const creditBalanceHelper = [...html.matchAll(/function customerDueByName\(name\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
assert(creditBalanceHelper.includes('Number(x.amount||0)-Number(x.applied||0)'), 'customer balance helper subtracts only the remaining unused advance');
const customerDueFixture = {
  sales: [{ customer: 'عميل اختبار', total: 100, returned: 0, paid: 20 }],
  customers: [{ name: 'عميل اختبار', openingBalance: 50, openingPaid: 10 }],
  customerCredits: [{ customer: 'عميل اختبار', amount: 30, applied: 15 }]
};
const customerDueResult = vm.runInNewContext(`${creditBalanceHelper}; customerDueByName('عميل اختبار')`, {
  db: customerDueFixture, normSearch: value => String(value || '').trim().toLowerCase()
});
assert.equal(customerDueResult.due, 105, 'customer due nets only the unused advance after invoice and opening-balance collections');
// Deleting a purchase must never clamp stock to zero and conceal a negative inventory reversal.
db.createPurchase({ id: 'P-LOW-STOCK', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, items: [{ id: 'I1', qty: 2, cost: 10 }] });
db.adjustStock({ itemId: 'I1', qty: 1, ref: 'TEST-LOW-STOCK' });
assert.throws(() => db.deletePurchase('P-LOW-STOCK'), /المخزون الحالي لا يكفي/);
assert(db.loadState().purchases.some(x => x.id === 'P-LOW-STOCK'), 'failed purchase deletion must roll back and preserve invoice');
assert(!/function activeShift\(|function openShift\(|function closeShift\(|function reopenLastShift\(/.test(html), 'shift UI and lifecycle functions must be removed');
assert(!/eapos:shift-(open|close|reopen)/.test(fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8')), 'shift IPC handlers must be removed');
assert(!/openShift:|closeShift:|reopenShift:/.test(fs.readFileSync(path.join(__dirname, '..', 'preload.cjs'), 'utf8')), 'shift preload APIs must be removed');

// Cash drawer is continuous: opening balance + cash movements; card is separate.
const cashIn = s.cashMovements.filter(x => x.direction === 'in').reduce((a, x) => a + Number(x.amount || 0), 0);
const cashOut = s.cashMovements.filter(x => x.direction === 'out').reduce((a, x) => a + Number(x.amount || 0), 0);
assert.equal(Number((s.settings.openingCash + cashIn - cashOut).toFixed(2)), 78, 'cash balance includes supplier payments and remains continuous after tender reversals');

// Purchase edits must reverse and re-apply the moving-average contribution,
// but only while the item has no later stock movements.
db.upsertRecord('items', { id: 'I-AVG-EDIT', name: 'صنف متوسط التكلفة', qty: 10, cost: 10, avgCost: 10, price: 50, code: '00000077', baseUnit: 'قطعة' });
const avgPurchase = { id: 'P-AVG-EDIT', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, items: [{ id: 'I-AVG-EDIT', qty: 5, cost: 20 }] };
avgPurchase.total = 100;
db.createPurchase(avgPurchase);
let avgItem = db.getItemRecord('I-AVG-EDIT');
assert.equal(avgItem.qty, 15);
assert.equal(avgItem.avgCost, 13.3333);
let avgPurchaseEdit = db.loadState().purchases.find(x => x.id === 'P-AVG-EDIT');
avgPurchaseEdit.items[0].cost = 30;
avgPurchaseEdit.total = 150;
db.updatePurchase(avgPurchaseEdit);
avgItem = db.getItemRecord('I-AVG-EDIT');
assert.equal(avgItem.qty, 15, 'purchase edit keeps stock quantity when quantity is unchanged');
assert(Math.abs(avgItem.avgCost - 16.6667) < 0.001, 'purchase edit recalculates moving average after reversing original purchase cost');
assert.equal(db.loadState().stockMovements.filter(x => x.ref === 'P-AVG-EDIT' && x.itemId === 'I-AVG-EDIT').length, 1, 'purchase edit updates the original stock movement instead of appending a misleading second movement');
const laterSale = { id: 'S-AFTER-AVG-EDIT', date: now, customer: 'عميل اختبار', pay: 'نقدي', items: [{ id: 'I-AVG-EDIT', qty: 1, price: 50 }], total: 50, paid: 50 };
db.createSale(laterSale);
avgPurchaseEdit = db.loadState().purchases.find(x => x.id === 'P-AVG-EDIT');
avgPurchaseEdit.items[0].cost = 40;
avgPurchaseEdit.total = 200;
assert.throws(() => db.updatePurchase(avgPurchaseEdit), /حركات مخزون لاحقة/);
assert(Math.abs(db.getItemRecord('I-AVG-EDIT').avgCost - 16.6667) < 0.001, 'blocked historical edit leaves average cost unchanged');
assert.equal(db.loadState().purchases.find(x => x.id === 'P-AVG-EDIT').items[0].cost, 30, 'blocked historical edit preserves original invoice');

// Deleting a purchase also reverses its average-cost contribution only when history is safe.
db.upsertRecord('items', { id: 'I-AVG-DELETE', name: 'صنف حذف متوسط التكلفة', qty: 10, cost: 10, avgCost: 10, price: 50, code: '00000078', baseUnit: 'قطعة' });
db.createPurchase({ id: 'P-AVG-DELETE', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, items: [{ id: 'I-AVG-DELETE', qty: 5, cost: 20 }], total: 100 });
assert(Math.abs(db.getItemRecord('I-AVG-DELETE').avgCost - 13.3333) < 0.001);
db.deletePurchase('P-AVG-DELETE');
assert.equal(db.getItemRecord('I-AVG-DELETE').qty, 10);
assert(Math.abs(db.getItemRecord('I-AVG-DELETE').avgCost - 10) < 0.001, 'purchase deletion restores pre-purchase average cost within stored precision');
db.createPurchase({ id: 'P-AVG-DELETE-GUARD', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, items: [{ id: 'I-AVG-DELETE', qty: 5, cost: 20 }], total: 100 });
db.createSale({ id: 'S-AVG-DELETE-GUARD', date: now, customer: 'عميل اختبار', pay: 'نقدي', items: [{ id: 'I-AVG-DELETE', qty: 1, price: 50 }], total: 50, paid: 50 });
assert.throws(() => db.deletePurchase('P-AVG-DELETE-GUARD'), /حركات مخزون لاحقة/);
assert(db.loadState().purchases.some(x => x.id === 'P-AVG-DELETE-GUARD'), 'purchase with later stock movement remains intact');

// A payment added by editing a previously credit purchase must remain visible and prevent destructive invoice deletion.
db.upsertRecord('items', { id: 'I-PAY-EDIT', name: 'صنف دفعة تعديل', qty: 0, cost: 0, avgCost: 0, price: 50, code: '00000079', baseUnit: 'قطعة' });
db.createPurchase({ id: 'P-PAY-EDIT', supplierId: 'SUP1', date: now, pay: 'آجل', paid: 0, items: [{ id: 'I-PAY-EDIT', qty: 2, cost: 10 }], total: 20 });
let payEditInvoice = db.loadState().purchases.find(x => x.id === 'P-PAY-EDIT');
payEditInvoice.pay = 'نقدي';
payEditInvoice.paid = 10;
db.updatePurchase(payEditInvoice);
assert(db.loadState().cashMovements.some(x => x.ref === 'P-PAY-EDIT' && x.direction === 'out' && x.amount === 10), 'purchase edit records the additional supplier cash payment');
assert.throws(() => db.deletePurchase('P-PAY-EDIT'), /تم دفع جزء منها أو كلها/);
payEditInvoice = db.loadState().purchases.find(x => x.id === 'P-PAY-EDIT');
assert.throws(() => db.updatePurchase({ ...payEditInvoice, supplierId: 'SUP-NOT-THIS' }), /لا يمكن تغيير المورد/);

// Expense edits and voids must preserve cash totals and exclude voided expenses from profit.
const expenseStartCash = db.loadState().cashMovements.reduce((sum, m) => sum + (m.direction === 'in' ? 1 : -1) * Number(m.amount || 0), 0);
db.createExpense({ id: 'EXP-FLOW', desc: 'مصروف اختبار', amount: 30, date: now });
let expenseState = db.loadState();
assert.equal(expenseState.cashMovements.filter(m => m.ref === 'EXP-FLOW' && m.direction === 'out').reduce((n,m)=>n+m.amount,0), 30);
db.updateExpense({ ...expenseState.expenses.find(x => x.id === 'EXP-FLOW'), desc: 'مصروف معدل', amount: 45, date: new Date(Date.now()+86400000).toISOString().slice(0,10) });
expenseState = db.loadState();
const expenseNetAfterEdit = expenseState.cashMovements.filter(m => m.ref === 'EXP-FLOW').reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
assert.equal(expenseNetAfterEdit, -45, 'expense edit must leave exactly the revised cash outflow');
db.voidExpense('EXP-FLOW');
expenseState = db.loadState();
const expenseNetAfterVoid = expenseState.cashMovements.filter(m => m.ref === 'EXP-FLOW' || m.ref === 'REV-EXP-FLOW').reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
assert.equal(expenseNetAfterVoid, 0, 'voiding an edited expense must reverse its complete net cash effect');
assert.equal(expenseState.expenses.find(x => x.id === 'EXP-FLOW').status, 'void');
const reverseCountAfterVoid = expenseState.cashMovements.filter(m => m.ref === 'REV-EXP-FLOW').length;
assert.throws(() => db.voidExpense('EXP-FLOW'), /المصروف غير موجود أو ملغي/, 'an expense cannot be voided twice');
assert.equal(db.loadState().cashMovements.filter(m => m.ref === 'REV-EXP-FLOW').length, reverseCountAfterVoid, 'repeat cancellation cannot create a second cash reversal');
assert.equal(db.getDetailedProfitReport({ period: 'all' }).totalExpenses, 0, 'voided expense must not reduce net profit');

// Card transactions must never change the cash drawer; cash and card balances are separate.
const cashBeforeCard = db.loadState().cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
db.createCardTransaction({ id: 'CARD-FLOW', direction: 'in', amount: 125, description: 'تحصيل فيزا اختباري', date: now });
assert.equal(db.loadState().cashMovements.reduce((n,m)=>n+(m.direction==='in'?1:-1)*Number(m.amount||0),0), cashBeforeCard, 'card transaction must not alter cash movements');
assert.equal(db.loadState().cardTransactions.filter(x=>x.id==='CARD-FLOW').reduce((n,m)=>n+(m.direction==='in'?1:-1)*m.amount,0), 125);

// Customer statement must include dated payment allocations and unapplied customer credit.
const statementMatch = [...html.matchAll(/function showCustomerStatement\(name\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
const openingEventsMatch = html.match(/function customerOpeningEvents\(events,name\)\{[\s\S]*?\n\}/)?.[0] || '';
assert(openingEventsMatch, 'customer opening-balance statement helper exists');
assert(statementMatch.includes("allocations.filter") && statementMatch.includes("رصيد مقدم من تحصيل") && statementMatch.includes('debit:active'), 'customer statement must show invoice allocations and debit the applied portion of customer advances');
const normalizer = html.match(/function normalizeDatabase\(value=\{\}\)\{[^\n]*\}/)?.[0] || '';
assert(normalizer, 'database normalizer exists');
const normalizedOpeningCash = vm.runInNewContext(`${normalizer}; normalizeDatabase({ settings: { openingCash: 0 }, shifts: [{ openingCash: 900 }] }).settings.openingCash`, { ARRAY_KEYS: [], DEFAULT_SETTINGS: { openingCash: 0 } });
assert.equal(normalizedOpeningCash, 0, 'legacy shift opening must not override an explicit zero continuous cashbox balance');
assert(!/shifts\?\.\[0\]\?\.openingCash/.test(proUpdate), 'pro cashbox renderer must not fall back to a legacy shift opening balance');
let renderedStatement = '';
const statementFixture = {
  sales: [{ id: 'ST-SALE', customer: 'عميل كشف', date: '2026-11-01', total: 100, paid: 60, pay: 'آجل' }],
  salesReturns: [{ id: 'ST-RET', saleId: 'ST-SALE', date: '2026-11-04', total: 10, refundAmount: 0 }],
  customerPayments: [{ id: 'ST-PAY', customer: 'عميل كشف', date: '2026-11-03', amount: 60, allocations: [{ invoiceId: 'ST-SALE', amount: 40 }], creditAmount: 20 }],
  customerCredits: [{ id: 'ST-CREDIT', customer: 'عميل كشف', date: '2026-11-03', amount: 20 }]
};
const statementContext = { db: statementFixture, normSearch: x => String(x||'').toLowerCase(), money: x => String(Number(x||0).toFixed(2)), escapeHtml: x => String(x), modal: (_title, body) => { renderedStatement = body; }, customerDueByName: () => ({ due: 10 }) };
vm.runInNewContext(`${openingEventsMatch}; ${statementMatch}; showCustomerStatement('عميل كشف')`, statementContext);
assert(renderedStatement.includes('رصيد الكشف: <b>10.00</b>'), 'customer statement must reconcile invoice, allocated payment, return, and advance credit without double counting');
let advanceStatement = '';
const advanceStatementFixture = {
  sales: [
    { id: 'AS-OLD', customer: 'عميل مقدم كشف', date: '2026-11-01', total: 20, paid: 20, pay: 'آجل' },
    { id: 'AS-NEW', customer: 'عميل مقدم كشف', date: '2026-11-05', total: 15, paid: 5, returned: 10, pay: 'آجل' }
  ],
  salesReturns: [{ id: 'AS-RET', saleId: 'AS-NEW', date: '2026-11-06', total: 10, refundAmount: 5, cashRefundAmount: 0, creditRestored: 5 }],
  customerPayments: [{ id: 'AS-PAY', customer: 'عميل مقدم كشف', date: '2026-11-02', amount: 30, allocations: [{ invoiceId: 'AS-OLD', amount: 20 }], creditAmount: 10 }],
  customerCredits: [{ id: 'AS-CREDIT', customer: 'عميل مقدم كشف', date: '2026-11-02', amount: 10, applied: 5, applications: [{ saleId: 'AS-NEW', amount: 10, restored: 5, date: '2026-11-05' }] }]
};
const advanceStatementContext = { db: advanceStatementFixture, normSearch: x => String(x||'').toLowerCase(), money: x => String(Number(x||0).toFixed(2)), escapeHtml: x => String(x), modal: (_title, body) => { advanceStatement = body; }, customerDueByName: () => ({ due: 0 }) };
vm.runInNewContext(`${openingEventsMatch}; ${statementMatch}; showCustomerStatement('عميل مقدم كشف')`, advanceStatementContext);
assert(advanceStatement.includes('رصيد الكشف: <b>-5.00</b>'), 'customer statement preserves the remaining advance after a partial return without inventing a cash refund');
let openingStatement = '';
const openingStatementFixture = {
  sales: [], salesReturns: [],
  customers: [{ id: 'OC1', name: 'عميل رصيد افتتاحي', openingBalance: 100, openingPaid: 30 }],
  customerPayments: [{ id: 'OP1', customer: 'عميل رصيد افتتاحي', date: '2026-11-10', amount: 30, allocations: [{ invoiceId: 'OPENING', amount: 30 }] }],
  customerCredits: []
};
const openingStatementContext = { db: openingStatementFixture, normSearch: x => String(x||'').toLowerCase(), money: x => String(Number(x||0).toFixed(2)), escapeHtml: x => String(x), modal: (_title, body) => { openingStatement = body; }, customerDueByName: () => ({ due: 70 }) };
vm.runInNewContext(`${statementMatch}; customerOpeningEvents = ${[...html.matchAll(/function customerOpeningEvents\(events,name\)\{[\s\S]*?\n\}/g)].at(-1)?.[0]}; showCustomerStatement('عميل رصيد افتتاحي')`, openingStatementContext);
assert(openingStatement.includes('رصيد سابق (قبل استخدام البرنامج)'), 'customer statement includes opening balance');
assert(openingStatement.includes('تحصيل من الرصيد السابق'), 'customer statement identifies payment allocated to opening balance');
assert(openingStatement.includes('رصيد الكشف: <b>70.00</b>'), 'customer opening balance statement reconciles to the remaining opening debt');

const inventoryMatch = [...html.matchAll(/function inventoryValuation\(\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
assert(inventoryMatch.includes('avgCost??x.cost'), 'inventory valuation uses moving-average cost, not the last purchase price');
const inventoryFixture = { items: [{ id: 'AVG', qty: 8, cost: 30, avgCost: 20, price: 50, archived: false }] };
const inventoryResult = vm.runInNewContext(`${inventoryMatch}; inventoryValuation()`, { db: inventoryFixture, _n: x => Number(x)||0, $: () => null });
assert.equal(inventoryResult.cost, 160, 'inventory purchase value uses 8 units at 20 moving-average cost, not 30 last purchase cost');
const groupMatch = [...html.matchAll(/function _invGroup\(list\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
assert(groupMatch.includes('avgCost??x.cost'), 'category inventory valuation also uses moving-average cost');
const supplierStatementMatch = [...html.matchAll(/function showSupplierStatement\(sid\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
const supplierOpeningMatch = [...html.matchAll(/function supplierOpeningEvents\(events,sid,s\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
let supplierStatementHtml = '';
const supplierStatementFixture = {
  suppliers: [{ id: 'OS1', name: 'مورد رصيد افتتاحي', openingBalance: 50, openingPaid: 10 }],
  purchases: [
    { id: 'OLD-P', supplierId: 'OS1', date: '2026-10-01', total: 100, paid: 0 },
    { id: 'NEW-P', supplierId: 'OS1', date: '2026-11-05', total: 200, paid: 0 }
  ],
  purchaseReturns: [],
  supplierPayments: [
    { id: 'OLD-SP', supplierId: 'OS1', date: '2026-10-15', amount: 30, allocations: [{ invoiceId: 'OLD-P', amount: 30 }], initial: false },
    { id: 'OPEN-SP', supplierId: 'OS1', date: '2026-11-10', amount: 10, allocations: [{ invoiceId: 'OPENING', amount: 10 }], initial: false }
  ]
};
const supplierStatementElements = {
  supplierLedgerFrom: { value: '2026-11-01' },
  supplierLedgerTo: { value: '2026-11-30' },
  supplierStatementTitle: { textContent: '' },
  supplierStatementRows: { innerHTML: '' },
  supplierStatement: { style: {} }
};
const supplierStatementContext = {
  db: supplierStatementFixture,
  $: id => supplierStatementElements[id],
  money: x => String(Number(x||0).toFixed(2)),
  escapeHtml: x => String(x)
};
vm.runInNewContext(`${supplierOpeningMatch}; ${supplierStatementMatch}; showSupplierStatement('OS1')`, supplierStatementContext);
supplierStatementHtml = supplierStatementElements.supplierStatementRows.innerHTML;
assert(supplierStatementHtml.includes('رصيد مرحل من قبل الفترة'), 'supplier statement shows a brought-forward balance when a date range is selected');
assert(supplierStatementHtml.includes('120.00'), 'supplier brought-forward balance includes opening debt, opening collections, earlier invoices, and earlier payments');
assert(supplierStatementHtml.includes('تحصيل من الرصيد السابق'), 'supplier statement identifies collections allocated to opening balance');
const supplierBalanceMatch = [...html.matchAll(/function supplierBalance\(sid\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
const supplierBalanceFixture = {
  suppliers: [{ id: 'SB1', openingBalance: 50, openingPaid: 10 }],
  purchases: [
    { id: 'SBP1', supplierId: 'SB1', total: 100, returned: 10, paid: 20 },
    { id: 'SBP2', supplierId: 'SB1', total: 30, returned: 0, paid: 0 }
  ],
  purchaseReturns: [
    { id: 'SBR1', supplierId: 'SB1', purchaseId: 'SBP1', total: 10 },
    { id: 'SBR2', supplierId: 'SB1', purchaseId: 'SBP2', total: 40 }
  ],
  supplierCredits: [{ id: 'SC1', supplierId: 'SB1', amount: 15, applied: 5 }]
};
const supplierBalanceResult = vm.runInNewContext(`${supplierBalanceMatch}; supplierBalance('SB1')`, { db: supplierBalanceFixture });
assert.equal(supplierBalanceResult.due, 100, 'supplier balance includes unpaid opening balance and invoice debt after returns and available credits');
assert.equal(supplierBalanceResult.credit, 10, 'supplier balance exposes unused supplier return credit separately');
const metricsMatch = [...html.matchAll(/function salesMetricsFor\(sales,returns\)\{[\s\S]*?\n\}/g)].at(-1)?.[0] || '';
const metricsFixture = {
  items: [{ id: 'DISC', name: 'صنف خصم', avgCost: 40, cost: 55 }],
  sales: [{ id: 'DISC-SALE', total: 90, items: [{ id: 'DISC', name: 'صنف خصم', qty: 1, price: 100, cost: 40 }] }]
};
const metrics = vm.runInNewContext(`${metricsMatch}; salesMetricsFor(db.sales,[{ saleId: 'DISC-SALE', items: [{ id: 'DISC', name: 'صنف خصم', qty: 0.5, price: 100, cost: 40 }] }])`, { db: metricsFixture });
assert.equal(metrics.revenue, 45, 'home dashboard nets sale returns using the original invoice discount ratio');
assert.equal(metrics.returnedRevenue, 45, 'home dashboard return value reflects the discounted invoice amount');
assert.equal(metrics.cost, 20, 'home dashboard nets the returned cost at the historical sold cost');
assert.equal(metrics.profit, 25, 'home dashboard gross profit reconciles after a discounted partial return');

console.log('PASS financial calculations, opening-balance statements, average-cost inventory valuation, and historical movement guards');
db.close();
for (const suffix of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + suffix); } catch {} }
