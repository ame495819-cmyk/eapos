/* EaPOS departments: derived per-department cashbox and profit & loss.
 * Pure functions over the renderer's `db` object; nothing here writes data.
 * A department is the main category (item.catId). Cash stays in one physical
 * drawer, so department cashboxes are accounting views computed from the
 * existing cash movements by following each movement's `ref`. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EaposDepartments = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const GENERAL = '__general';
  const NONE = '__none';
  const n = v => Number(v) || 0;
  const r2 = v => Math.round((n(v) + Number.EPSILON) * 100) / 100;
  const dayKey = d => {
    if (!d) return '';
    const s = String(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const t = new Date(s);
    if (!Number.isFinite(t.getTime())) return s.slice(0, 10);
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  };

  function compute(db, opts) {
    opts = opts || {};
    const from = opts.from || '', to = opts.to || '';
    const inRange = d => { const k = dayKey(d); return !!k && (!from || k >= from) && (!to || k <= to); };
    const items = new Map((db.items || []).map(i => [String(i.id), i]));
    const deptOfItem = id => { const it = items.get(String(id)); return it && it.catId ? String(it.catId) : NONE; };
    const mainCats = (db.categories || []).filter(c => !c.parentId);
    const names = new Map(mainCats.map(c => [String(c.id), c.name]));
    names.set(NONE, 'غير مصنف');
    names.set(GENERAL, 'عام (غير موزّع)');

    const blank = id => ({ id, name: names.get(id) || id, openingCash: 0, cashIn: 0, cashOut: 0, sales: 0, returns: 0, cogs: 0, expenses: 0, missingCost: 0 });
    const D = new Map();
    const dept = id => { if (!D.has(id)) D.set(id, blank(id)); return D.get(id); };
    const departmentOpening = db.settings && db.settings.deptOpening && typeof db.settings.deptOpening === 'object' ? db.settings.deptOpening : {};
    mainCats.forEach(c => {
      const id = String(c.id);
      const configured = Object.prototype.hasOwnProperty.call(departmentOpening, id) ? departmentOpening[id] : c.openingCash;
      dept(id).openingCash = Math.max(0, n(configured));
    });
    dept(GENERAL).openingCash = Math.max(0, n(db.settings && db.settings.openingCash) || n(db.shifts && db.shifts[0] && db.shifts[0].openingCash));

    // Weight of each department inside a document (by net line value).
    const mixOf = (lines, valueOf) => {
      const m = new Map(); let tot = 0;
      for (const l of lines || []) {
        const v = Math.max(0, valueOf(l)); const d = deptOfItem(l.id);
        m.set(d, (m.get(d) || 0) + v); tot += v;
      }
      if (tot <= 0) return null;
      for (const [k, v] of m) m.set(k, v / tot);
      return m;
    };
    const saleMix = new Map(), purchaseMix = new Map();
    for (const s of db.sales || []) { const m = mixOf(s.items, l => n(l.qty) * n(l.price)); if (m) saleMix.set(String(s.id), m); }
    for (const p of db.purchases || []) { const m = mixOf(p.items, l => n(l.qty) * n(l.cost)); if (m) purchaseMix.set(String(p.id), m); }

    const split = (m, amount, key, target) => {
      if (!m) { dept(GENERAL)[key] += amount; return; }
      for (const [d, w] of m) dept(d)[key] += amount * w;
    };
    const splitAlloc = (allocs, mixMap, amount, key) => {
      const parts = (allocs || []).filter(a => mixMap.has(String(a.invoiceId)) && n(a.amount) > 0);
      const tot = parts.reduce((a, x) => a + n(x.amount), 0);
      if (!tot) { dept(GENERAL)[key] += amount; return; }
      for (const a of parts) split(mixMap.get(String(a.invoiceId)), amount * n(a.amount) / tot, key);
    };

    // ---- P&L: sales, returns, cost of goods, expenses ----
    const saleById = new Map((db.sales || []).map(s => [String(s.id), s]));
    const returnById = new Map((db.salesReturns || []).map(r => [String(r.id), r]));
    const returnMix = new Map((db.salesReturns || []).map(r => [String(r.id), mixOf(r.items, l => n(l.qty) * n(l.price))]).filter(([, mix]) => !!mix));
    const legacyReturnUse = new Set();
    const findLegacyReturn = movement => {
      const candidates = (db.salesReturns || []).filter(r => String(r.saleId) === String(movement.ref) && !legacyReturnUse.has(String(r.id)));
      const sameDay = candidates.filter(r => dayKey(r.date) === dayKey(movement.date));
      const amountMatches = sameDay.filter(r => {
        const expected = r.refundAmount == null ? n(r.total) : n(r.refundAmount);
        return expected > 0 && Math.abs(expected - n(movement.amount)) < 0.02;
      });
      const selected = amountMatches.length === 1 ? amountMatches[0] : (sameDay.length === 1 ? sameDay[0] : null);
      if (selected) legacyReturnUse.add(String(selected.id));
      return selected;
    };
    for (const s of db.sales || []) {
      if (!inRange(s.date)) continue;
      const sub = (s.items || []).reduce((a, l) => a + n(l.qty) * n(l.price), 0);
      const ratio = sub > 0 && n(s.total) >= 0 ? n(s.total) / sub : 1;
      for (const l of s.items || []) {
        const d = dept(deptOfItem(l.id));
        d.sales += n(l.qty) * n(l.price) * ratio;
        const hasCost = l.cost !== undefined && l.cost !== null;
        const it = items.get(String(l.id));
        const unitCost = hasCost ? n(l.cost) : n(it && (it.avgCost ?? it.cost)) * (n(l.unitFactor) > 0 ? n(l.unitFactor) : 1);
        if (!(unitCost > 0)) d.missingCost += 1;
        d.cogs += n(l.qty) * unitCost;
      }
    }
    for (const ret of db.salesReturns || []) {
      if (!inRange(ret.date)) continue;
      const sale = saleById.get(String(ret.saleId));
      const mix = mixOf(ret.items, l => n(l.qty) * n(l.price));
      split(mix, n(ret.total), 'returns');
      for (const l of ret.items || []) {
        const sold = sale && (sale.items || []).find(x => String(x.id) === String(l.id));
        const unitCost = sold ? n(sold.cost) : n(items.get(String(l.id))?.cost);
        dept(deptOfItem(l.id)).cogs -= n(l.qty) * unitCost;
      }
    }
    for (const e of db.expenses || []) {
      if (e.status === 'void' || e.status === 'voided' || !inRange(e.date)) continue;
      const id = e.deptId && names.has(String(e.deptId)) ? String(e.deptId) : GENERAL;
      dept(id).expenses += n(e.amount);
    }

    // ---- Cashbox: follow each cash movement to the department(s) it belongs to ----
    const expenseById = new Map((db.expenses || []).map(e => [String(e.id), e]));
    const spayById = new Map((db.supplierPayments || []).map(p => [String(p.id), p]));
    const cpayById = new Map((db.customerPayments || []).map(p => [String(p.id), p]));
    for (const m of db.cashMovements || []) {
      if (!inRange(m.date)) continue;
      const amount = n(m.amount); if (!(amount > 0)) continue;
      const key = m.direction === 'in' ? 'cashIn' : 'cashOut';
      const ref = String(m.ref || '');
      // Refunds belong to the department(s) of the returned lines, not the
      // original invoice's complete department mix. New rows carry returnId;
      // older rows are matched conservatively by sale/date/refund amount.
      if (m.returnId && returnMix.has(String(m.returnId))) { split(returnMix.get(String(m.returnId)), amount, key); continue; }
      if (m.description === 'رد قيمة مرتجع بيع') {
        const matched = findLegacyReturn(m);
        if (matched && returnMix.has(String(matched.id))) split(returnMix.get(String(matched.id)), amount, key);
        else dept(GENERAL)[key] += amount;
        continue;
      }
      if (saleById.has(ref)) { split(saleMix.get(ref), amount, key); continue; }
      if (purchaseMix.has(ref)) { split(purchaseMix.get(ref), amount, key); continue; }
      const exp = expenseById.get(ref.replace(/^REV-/, ''));
      if (exp) {
        const assigned = m.deptId !== undefined ? String(m.deptId || GENERAL) : String(exp.deptId || GENERAL);
        dept(names.has(assigned) ? assigned : GENERAL)[key] += amount;
        continue;
      }
      if (spayById.has(ref)) { splitAlloc(spayById.get(ref).allocations, purchaseMix, amount, key); continue; }
      if (cpayById.has(ref)) { splitAlloc(cpayById.get(ref).allocations, saleMix, amount, key); continue; }
      if (m.deptId && names.has(String(m.deptId))) { dept(String(m.deptId))[key] += amount; continue; }
      dept(GENERAL)[key] += amount;
    }

    const rows = [];
    for (const d of D.values()) {
      const used = d.openingCash || d.sales || d.returns || d.cogs || d.expenses || d.cashIn || d.cashOut || mainCats.some(c => String(c.id) === d.id);
      if (!used) continue;
      const netSales = d.sales - d.returns;
      rows.push({
        id: d.id, name: d.name, isGeneral: d.id === GENERAL,
        openingCash: r2(d.openingCash), cashIn: r2(d.cashIn), cashOut: r2(d.cashOut), cashNet: r2(d.cashIn - d.cashOut),
        sales: r2(d.sales), returns: r2(d.returns), netSales: r2(netSales),
        cogs: r2(d.cogs), gross: r2(netSales - d.cogs),
        expenses: r2(d.expenses), net: r2(netSales - d.cogs - d.expenses),
        missingCost: d.missingCost
      });
    }
    rows.sort((a, b) => (a.isGeneral - b.isGeneral) || (b.netSales - a.netSales));
    const sum = k => r2(rows.reduce((a, x) => a + x[k], 0));
    const opening = n(db.settings && db.settings.openingCash) || n(db.shifts && db.shifts[0] && db.shifts[0].openingCash);
    return {
      rows, openingCash: opening, totalOpeningCash: totalOpening(db),
      totals: { cashIn: sum('cashIn'), cashOut: sum('cashOut'), cashNet: sum('cashNet'), netSales: sum('netSales'), cogs: sum('cogs'), gross: sum('gross'), expenses: sum('expenses'), net: sum('net') }
    };
  }
  // Whole-drawer opening cash = general opening + every main department's opening.
  // Department openings are accounting splits of the same physical drawer, so the
  // cashbox balance and the sum of department balances must start from the same total.
  function totalOpening(db) {
    const settings = (db && db.settings) || {};
    const general = Math.max(0, n(settings.openingCash) || n(db && db.shifts && db.shifts[0] && db.shifts[0].openingCash));
    const configured = settings.deptOpening && typeof settings.deptOpening === 'object' ? settings.deptOpening : {};
    const depts = ((db && db.categories) || []).filter(c => !c.parentId).reduce((a, c) => {
      const v = Object.prototype.hasOwnProperty.call(configured, String(c.id)) ? configured[String(c.id)] : c.openingCash;
      return a + Math.max(0, n(v));
    }, 0);
    return r2(general + depts);
  }
  return { compute, totalOpening, GENERAL, NONE };
});
