'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
let Database;
if (process.env.EAPOS_USE_NODE_SQLITE === '1') {
  const { DatabaseSync } = require('node:sqlite');
  Database = class DatabaseTestAdapter extends DatabaseSync {
    pragma(statement, options = {}) {
      const rows = this.prepare(`PRAGMA ${statement}`).all();
      if (options.simple) return rows.length ? Object.values(rows[0])[0] : undefined;
      return rows;
    }
    transaction(fn) {
      return (...args) => { this.exec('BEGIN IMMEDIATE'); try { const result = fn(...args); this.exec('COMMIT'); return result; } catch (error) { try { this.exec('ROLLBACK'); } catch {} throw error; } };
    }
  };
} else {
  Database = require('better-sqlite3');
}

// Operational records are stored in dedicated SQLite tables. The JSON payload
// column preserves compatibility with the existing renderer while indexed
// columns and line tables make the data queryable and migratable.
const COLLECTIONS = {
  items: 'items', categories: 'categories', measurementUnits: 'measurement_units', sales: 'sales', purchases: 'purchases', quotations: 'quotations',
  salesReturns: 'sales_returns', purchaseReturns: 'purchase_returns',
  suppliers: 'suppliers', customers: 'customers', maintenance: 'maintenance',
  technicians: 'technicians', expenses: 'expenses', stocktakes: 'stocktakes',
  supplierPayments: 'supplier_payments', customerPayments: 'customer_payments',
  cashMovements: 'cash_movements', cashCounts: 'cash_counts', stockMovements: 'stock_movements',
  cardTransactions: 'card_transactions', auditLog: 'audit_log', shifts: 'shifts', users: 'users',
  customerCredits: 'customer_credits', supplierCredits: 'supplier_credits',
  voidedSales: 'voided_sales'
};
const PROTECTED_LEDGERS = new Set(['salesReturns','purchaseReturns','customerPayments','supplierPayments','cashMovements','cashCounts','cardTransactions','customerCredits','supplierCredits']);
const LINE_TABLES = {
  sales: 'sale_lines', purchases: 'purchase_lines',
  salesReturns: 'sales_return_lines', purchaseReturns: 'purchase_return_lines'
};
const LINE_PARENT = {
  sales: 'sale_id', purchases: 'purchase_id',
  salesReturns: 'return_id', purchaseReturns: 'return_id'
};
const nowIso = () => new Date().toISOString();
const calculateDiscount = (subtotal, discountValue, percentValue, label) => {
  const fixed = Number(discountValue ?? 0), percent = Number(percentValue ?? 0);
  if (!Number.isFinite(fixed) || fixed < 0 || !Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error(`قيمة الخصم في ${label} غير صحيحة`);
  }
  const amount = fixed > 0 ? fixed : Number((subtotal * percent / 100).toFixed(2));
  if (amount > subtotal + 0.001) throw new Error(`الخصم في ${label} لا يمكن أن يتجاوز إجمالي الفاتورة`);
  return { amount: Math.min(subtotal, amount), percent };
};
const localDateKey = date => {
  const d = date || new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};
// Expenses entered for today must affect the currently open shift at their
// actual entry time; historical expenses retain a stable local-noon timestamp.
const expenseCashMovementDate = date => {
  const dStr = String(date || '').slice(0, 10);
  const now = new Date();
  const utcToday = now.toISOString().slice(0, 10);
  const localToday = localDateKey(now);
  return (dStr === localToday || dStr === utcToday)
    ? nowIso()
    : new Date(`${dStr}T12:00:00`).toISOString();
};

const hashPassword = password => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
};
const verifyPassword = (password, stored) => {
  const value = String(stored || '');
  if (value.startsWith('scrypt$')) {
    const [, salt, expectedHex] = value.split('$');
    if (!salt || !expectedHex) return false;
    const actual = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }
  // Backward compatibility for existing SHA-256 accounts; successful login upgrades the hash.
  const legacy = crypto.createHash('sha256').update(String(password)).digest('hex');
  const a = Buffer.from(legacy, 'hex'), b = Buffer.from(value, 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
};

function openDatabase(filename, backupLimit = 2) {
  const sql = new Database(filename);
  sql.pragma('journal_mode = WAL');
  sql.pragma('foreign_keys = ON');
  sql.pragma('busy_timeout = 5000');
  sql.pragma('synchronous = FULL');

  sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL,
      updated_at TEXT NOT NULL, checksum TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auto_backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL,
      payload TEXT NOT NULL, checksum TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  `);

  const collectionSql = Object.values(COLLECTIONS).map(table => `
    CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY,
      business_date TEXT,
      party_id TEXT,
      total REAL,
      paid REAL,
      status TEXT,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_${table}_date ON ${table}(business_date);
    CREATE INDEX IF NOT EXISTS idx_${table}_party ON ${table}(party_id);
  `).join('\n');
  sql.exec(collectionSql);
  // Held (parked) invoices are a cashier convenience only: a saved cart with no
  // stock, cash, customer-balance or profit effect until it is finished as a real sale.
  sql.exec(`CREATE TABLE IF NOT EXISTS held_sales (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
  )`);
  sql.exec(`
    CREATE TABLE IF NOT EXISTS sale_lines (
      id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, line_no INTEGER NOT NULL,
      item_id TEXT, item_name TEXT, qty REAL, unit_price REAL, unit_cost REAL, payload TEXT NOT NULL,
      FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sale_lines_item ON sale_lines(item_id);
    CREATE TABLE IF NOT EXISTS purchase_lines (
      id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL, line_no INTEGER NOT NULL,
      item_id TEXT, item_name TEXT, qty REAL, unit_cost REAL, payload TEXT NOT NULL,
      FOREIGN KEY(purchase_id) REFERENCES purchases(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_purchase_lines_item ON purchase_lines(item_id);
    CREATE TABLE IF NOT EXISTS sales_return_lines (
      id TEXT PRIMARY KEY, return_id TEXT NOT NULL, line_no INTEGER NOT NULL,
      item_id TEXT, item_name TEXT, qty REAL, unit_price REAL, payload TEXT NOT NULL,
      FOREIGN KEY(return_id) REFERENCES sales_returns(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS purchase_return_lines (
      id TEXT PRIMARY KEY, return_id TEXT NOT NULL, line_no INTEGER NOT NULL,
      item_id TEXT, item_name TEXT, qty REAL, unit_cost REAL, payload TEXT NOT NULL,
      FOREIGN KEY(return_id) REFERENCES purchase_returns(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS maintenance_parts (
      id TEXT PRIMARY KEY, maintenance_id TEXT NOT NULL, item_id TEXT,
      item_name TEXT, qty REAL, unit_cost REAL, unit_price REAL, payload TEXT NOT NULL,
      FOREIGN KEY(maintenance_id) REFERENCES maintenance(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_maintenance_parts_item ON maintenance_parts(item_id);
    CREATE TABLE IF NOT EXISTS supplier_payment_allocations (
      id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
      amount REAL NOT NULL, FOREIGN KEY(payment_id) REFERENCES supplier_payments(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS customer_payment_allocations (
      id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, invoice_id TEXT NOT NULL,
      amount REAL NOT NULL, FOREIGN KEY(payment_id) REFERENCES customer_payments(id) ON DELETE CASCADE
    );
  `);

  // Performance indexes. Purely additive: they only speed up the
  // lookups used by delete/edit flows (cash/stock movements by ref, returns by
  // invoice, FK child lookups for ON DELETE CASCADE). Safe to drop at any time.
  sql.exec(`
    CREATE INDEX IF NOT EXISTS idx_sale_lines_sale ON sale_lines(sale_id);
    CREATE INDEX IF NOT EXISTS idx_purchase_lines_purchase ON purchase_lines(purchase_id);
    CREATE INDEX IF NOT EXISTS idx_sales_return_lines_return ON sales_return_lines(return_id);
    CREATE INDEX IF NOT EXISTS idx_purchase_return_lines_return ON purchase_return_lines(return_id);
    CREATE INDEX IF NOT EXISTS idx_maintenance_parts_maint ON maintenance_parts(maintenance_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_alloc_payment ON supplier_payment_allocations(payment_id);
    CREATE INDEX IF NOT EXISTS idx_customer_alloc_payment ON customer_payment_allocations(payment_id);
    CREATE INDEX IF NOT EXISTS idx_x_cash_movements_ref ON cash_movements(json_extract(payload, '$.ref'));
    CREATE INDEX IF NOT EXISTS idx_x_stock_movements_ref ON stock_movements(json_extract(payload, '$.ref'));
    CREATE INDEX IF NOT EXISTS idx_x_card_transactions_ref ON card_transactions(json_extract(payload, '$.ref'));
    CREATE INDEX IF NOT EXISTS idx_x_sales_returns_sale ON sales_returns(json_extract(payload, '$.saleId'));
    CREATE INDEX IF NOT EXISTS idx_x_purchase_returns_purchase ON purchase_returns(json_extract(payload, '$.purchaseId'));
    CREATE INDEX IF NOT EXISTS idx_x_supplier_credits_purchase ON supplier_credits(json_extract(payload, '$.purchaseId'));
    CREATE INDEX IF NOT EXISTS idx_x_supplier_payments_alloc0 ON supplier_payments(json_extract(payload, '$.allocations[0].invoiceId'));
    CREATE INDEX IF NOT EXISTS idx_x_supplier_payments_ref ON supplier_payments(json_extract(payload, '$.ref'));
    CREATE INDEX IF NOT EXISTS idx_x_sales_maint ON sales(json_extract(payload, '$.maintId'));
  `);

  const checksum = value => crypto.createHash('sha256').update(value).digest('hex');
  const encode = value => JSON.stringify(value);
  const decode = (payload, sum) => {
    if (sum && checksum(payload) !== sum) throw new Error('فشل التحقق من سلامة بيانات النسخة');
    return JSON.parse(payload);
  };
  const insertStatements = {};
  for (const [key, table] of Object.entries(COLLECTIONS)) {
    insertStatements[key] = sql.prepare(`INSERT INTO ${table}
      (id,business_date,party_id,total,paid,status,payload) VALUES (@id,@date,@party,@total,@paid,@status,@payload)`);
  }
  const lineStatements = {};
  for (const [key, table] of Object.entries(LINE_TABLES)) {
    const parent = LINE_PARENT[key];
    lineStatements[key] = sql.prepare(`INSERT INTO ${table}
      (id,${parent},line_no,item_id,item_name,qty,${key === 'purchases' || key === 'purchaseReturns' ? 'unit_cost' : 'unit_price'}${key === 'sales' ? ',unit_cost' : ''},payload)
      VALUES (@id,@parent,@lineNo,@itemId,@itemName,@qty,@unitValue${key === 'sales' ? ',@unitCost' : ''},@payload)`);
  }

  const getId = (record, index, key) => String(record?.id ?? `${key}-${index + 1}`);
  const recordDate = r => r?.date || r?.createdAt || r?.openedAt || r?.at || null;
  const partyId = (key, r) => key === 'sales' ? (r.customerId || r.customer || null)
    : key === 'purchases' ? (r.supplierId || null)
    : key === 'salesReturns' ? (r.customerId || r.customer || null)
    : key === 'purchaseReturns' || key === 'supplierPayments' || key === 'supplierCredits' ? (r.supplierId || null)
    : key === 'customerPayments' || key === 'customerCredits' ? (r.customerId || r.customer || null) : null;
  const lineId = (parentId, index, line) => String(line?.id ? `${parentId}:${line.id}:${index}` : `${parentId}:L${index + 1}`);

  const writeCollection = (key, records) => {
    const table = COLLECTIONS[key];
    sql.prepare(`DELETE FROM ${table}`).run();
    if (LINE_TABLES[key]) sql.prepare(`DELETE FROM ${LINE_TABLES[key]}`).run();
    records.forEach((record, index) => {
      const id = getId(record, index, key);
      insertStatements[key].run({
        id, date: recordDate(record), party: partyId(key, record),
        total: Number.isFinite(Number(record?.total)) ? Number(record.total) : null,
        paid: Number.isFinite(Number(record?.paid)) ? Number(record.paid) : null,
        status: record?.status == null ? null : String(record.status), payload: encode(record)
      });
      if (LINE_TABLES[key] && Array.isArray(record?.items)) {
        record.items.forEach((line, lineNo) => {
          const isPurchase = key === 'purchases' || key === 'purchaseReturns';
          lineStatements[key].run({
            id: lineId(id, lineNo, line), parent: id, lineNo,
            itemId: line?.id == null ? null : String(line.id), itemName: line?.name || null,
            qty: Number.isFinite(Number(line?.qty)) ? Number(line.qty) : null,
            unitValue: Number.isFinite(Number(isPurchase ? line?.cost : line?.price)) ? Number(isPurchase ? line.cost : line.price) : null,
            ...(key === 'sales' ? { unitCost: Number.isFinite(Number(line?.cost)) ? Number(line.cost) : null } : {}),
            payload: encode(line)
          });
        });
      }
      if (key === 'maintenance' && Array.isArray(record?.parts)) {
        const partInsert = sql.prepare(`INSERT INTO maintenance_parts
          (id,maintenance_id,item_id,item_name,qty,unit_cost,unit_price,payload)
          VALUES (@id,@parent,@itemId,@itemName,@qty,@cost,@price,@payload)`);
        record.parts.forEach((part, partNo) => partInsert.run({
          id: `${id}:${part?.lid || `PART-${partNo + 1}`}`, parent: id,
          itemId: part?.itemId == null ? null : String(part.itemId), itemName: part?.name || null,
          qty: Number.isFinite(Number(part?.qty)) ? Number(part.qty) : null,
          cost: Number.isFinite(Number(part?.cost)) ? Number(part.cost) : null,
          price: Number.isFinite(Number(part?.price)) ? Number(part.price) : null,
          payload: encode(part)
        }));
      }
      if ((key === 'supplierPayments' || key === 'customerPayments') && Array.isArray(record?.allocations)) {
        const table = key === 'supplierPayments' ? 'supplier_payment_allocations' : 'customer_payment_allocations';
        const allocationInsert = sql.prepare(`INSERT INTO ${table}(id,payment_id,invoice_id,amount) VALUES(?,?,?,?)`);
        record.allocations.forEach((allocation, allocationNo) => allocationInsert.run(
          `${id}:A${allocationNo + 1}`, id, String(allocation.invoiceId), Number(allocation.amount) || 0
        ));
      }
    });
  };

  const collectionHashes = {};
  const slimEnvelope = state => {
    const out = {};
    for (const key of Object.keys(state)) if (!(key in COLLECTIONS) || key === 'users') out[key] = state[key];
    return out;
  };
  // Financial ledgers are append-only through dedicated transaction methods. A routine
  // full-state save (stale screen state, legacy fallback code) may add new records but
  // must never rewrite or delete recorded returns, collections, payments or cash/card
  // movements, because that would silently change balances, the cashbox and profit.
  const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
    : (v && typeof v === 'object') ? `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v ?? null);
  const mergeProtectedLedger = (key, incoming) => {
    const table = COLLECTIONS[key];
    const existing = new Map(sql.prepare(`SELECT id,payload FROM ${table}`).all().map(r => [String(r.id), JSON.parse(r.payload)]));
    let changed = 0, deleted = 0, added = 0;
    const seen = new Set();
    incoming.forEach((record, index) => {
      if (!record || typeof record !== 'object') return;
      const id = String(getId(record, index, key));
      seen.add(id);
      if (!existing.has(id)) {
        if (key === 'purchases' || key === 'supplierPayments') {
          const supplier = readOne('suppliers', record.supplierId);
          if (!supplier || supplier.archived) throw new Error('المورد المحدد غير موجود أو مؤرشف');
        }
        if (['sales','customerPayments','customerCredits','heldSales'].includes(key)) {
          const customer = findCustomerRecord(record.customer);
          if (customer?.archived) throw new Error('العميل مؤرشف؛ أعد تفعيله قبل تسجيل حركة جديدة');
        }
        insertOperationalRecord(key, record); added++;
      } else if (canonical(existing.get(id)) !== canonical(record)) changed++;
    });
    for (const id of existing.keys()) if (!seen.has(id)) deleted++;
    return { changed, deleted, added };
  };
  const saveStateTx = sql.transaction((state, options = {}) => {
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('صيغة بيانات البرنامج غير صحيحة');
    const hadSavedState = !!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get();
    const blockedLedgerChanges = {};
    const blockedItemEdits = [];
    for (const key of Object.keys(COLLECTIONS)) {
      if (!options.replace && PROTECTED_LEDGERS.has(key)) {
        if (!Array.isArray(state[key])) continue;
        const result = mergeProtectedLedger(key, state[key]);
        if (result.changed || result.deleted) blockedLedgerChanges[key] = { changed: result.changed, deleted: result.deleted };
        delete collectionHashes[key];
        continue;
      }
      // Voided invoices are append-only: only voidSale() creates them. A save must
      // never delete them (stale or partial state), it may only add missing ones.
      if (key === 'voidedSales') {
        const has = sql.prepare('SELECT 1 AS ok FROM voided_sales WHERE id=?');
        for (const rec of Array.isArray(state[key]) ? state[key] : []) {
          if (rec && rec.id && !has.get(String(rec.id))) insertOperationalRecord('voidedSales', rec);
        }
        continue;
      }
      // The units dictionary must never be wiped by a state object that does not carry it.
      if (key === 'measurementUnits' && !Array.isArray(state[key])) continue;
      let records = Array.isArray(state[key]) ? state[key] : [];
      // Full-state writes may add operational invoices, but they must obey the
      // same archived-party guard as the dedicated createSale/createPurchase APIs.
      if (!options.replace && key === 'sales') {
        const existing = new Set(sql.prepare('SELECT id FROM sales').all().map(row => String(row.id)));
        for (const record of records) {
          if (!record?.id || existing.has(String(record.id)) || !record.customer) continue;
          if (findCustomerRecord(record.customer)?.archived) {
            throw new Error('العميل مؤرشف؛ أعد تفعيله قبل تسجيل فاتورة بيع جديدة');
          }
        }
      }
      if (!options.replace && key === 'purchases') {
        const existing = new Set(sql.prepare('SELECT id FROM purchases').all().map(row => String(row.id)));
        for (const record of records) {
          if (!record?.id || existing.has(String(record.id))) continue;
          const supplier = readOne('suppliers', record.supplierId);
          if (!supplier || supplier.archived) throw new Error('المورد المحدد غير موجود أو مؤرشف');
        }
      }
      if (!options.replace && (key === 'customers' || key === 'suppliers')) {
        const existing = new Map(sql.prepare(`SELECT id,payload FROM ${COLLECTIONS[key]}`).all()
          .map(row => [String(row.id), JSON.parse(row.payload)]));
        for (const record of records) {
          if (!record?.archived) continue;
          const previous = existing.get(String(record.id));
          if (previous?.archived) continue;
          const candidate = { ...record, openingPaid: Number(previous?.openingPaid || 0) };
          const due = partyOutstandingBalance(key, candidate);
          if (due > 0.009) throw new Error(key === 'customers'
            ? 'لا يمكن أرشفة العميل قبل سداد كامل المديونية: ' + String(record.name || '')
            : 'لا يمكن أرشفة المورد قبل تسوية كامل المديونية: ' + String(record.name || record.id));
        }
      }
      if (!options.replace && key === 'quotations') {
        const existing = new Map(sql.prepare('SELECT id,payload FROM quotations').all()
          .map(row => [String(row.id), JSON.parse(row.payload)]));
        for (const record of records) {
          if (!record?.customer) continue;
          const previous = existing.get(String(record.id));
          const changedCustomer = !previous || normName(previous.customer) !== normName(record.customer);
          const incomingCustomer = (state.customers || []).find(x => normName(x.name) === normName(record.customer));
          if (changedCustomer && (incomingCustomer?.archived || findCustomerRecord(record.customer)?.archived)) {
            throw new Error('العميل مؤرشف؛ أعد تفعيله قبل إنشاء عرض سعر جديد');
          }
        }
      }
      if (!options.replace && key === 'items') {
        const existingRows = sql.prepare('SELECT id,payload FROM items').all();
        if (existingRows.length || hadSavedState) {
          const incoming = new Map(records.filter(x => x && x.id).map(x => [String(x.id), x]));
          records = existingRows.map(row => {
            const current = JSON.parse(row.payload), next = incoming.get(String(row.id));
            if (!next) { blockedItemEdits.push({ itemId: String(row.id), removed: true }); return current; }
            const qtyChanged = Number(current.qty || 0) !== Number(next.qty || 0);
            const costChanged = Number(current.cost || 0) !== Number(next.cost ?? current.cost ?? 0)
              || Number(current.avgCost || 0) !== Number(next.avgCost ?? current.avgCost ?? 0);
            if (qtyChanged || costChanged) blockedItemEdits.push({ itemId: String(row.id), qtyChanged, costChanged });
            const merged = { ...current, ...next, qty: current.qty, cost: current.cost, avgCost: current.avgCost };
            const oldUnits = canonical({ baseUnit: current.baseUnit || '', units: current.units || [] });
            const nextUnits = canonical({ baseUnit: merged.baseUnit || '', units: merged.units || [] });
            if (oldUnits !== nextUnits) {
              const itemId = String(row.id);
              const hasHistory = [
                'SELECT 1 FROM sale_lines WHERE item_id=? LIMIT 1',
                'SELECT 1 FROM purchase_lines WHERE item_id=? LIMIT 1',
                'SELECT 1 FROM sales_return_lines WHERE item_id=? LIMIT 1',
                'SELECT 1 FROM purchase_return_lines WHERE item_id=? LIMIT 1',
                'SELECT 1 FROM maintenance_parts WHERE item_id=? LIMIT 1',
                "SELECT 1 FROM stock_movements WHERE json_extract(payload, '$.itemId')=? LIMIT 1",
                "SELECT 1 FROM voided_sales, json_each(voided_sales.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1",
                "SELECT 1 FROM quotations, json_each(quotations.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1",
                "SELECT 1 FROM held_sales, json_each(held_sales.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1"
              ].some(query => sql.prepare(query).get(itemId));
              if (hasHistory || Number(current.qty || 0) !== 0) {
                merged.baseUnit = current.baseUnit;
                merged.units = current.units;
                blockedItemEdits.push({ itemId, unitConversionChanged: true });
              }
            }
            return merged;
          });
        }
      }
      if (!options.replace && key === 'measurementUnits') {
        const existingRows = sql.prepare('SELECT id,payload FROM measurement_units').all();
        if (existingRows.length) {
          const incoming = new Map(records.filter(x => x && x.id).map(x => [String(x.id), x]));
          const keep = new Map();
          for (const row of existingRows) {
            const current = JSON.parse(row.payload), next = incoming.get(String(row.id));
            const name = String(current.name || '').trim().toLowerCase();
            const referenced = !!(sql.prepare(`SELECT 1 FROM items
              WHERE lower(trim(coalesce(json_extract(payload, '$.baseUnit'), ''))) = ?
                 OR EXISTS (SELECT 1 FROM json_each(items.payload, '$.units') u
                            WHERE lower(trim(coalesce(json_extract(u.value, '$.name'), ''))) = ?)
              LIMIT 1`).get(name, name)
              || Object.values(LINE_TABLES).some(table => sql.prepare(`SELECT 1 FROM ${table}
                WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
                   OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ? LIMIT 1`).get(name, name))
              || sql.prepare(`SELECT 1 FROM maintenance_parts WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
                OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ? LIMIT 1`).get(name, name)
              || ['quotations', 'held_sales', 'voided_sales'].some(table => sql.prepare(`SELECT 1 FROM ${table}, json_each(${table}.payload, '$.items') j
                WHERE lower(trim(coalesce(json_extract(j.value, '$.unit'), ''))) = ?
                   OR lower(trim(coalesce(json_extract(j.value, '$.unitName'), ''))) = ? LIMIT 1`).get(name, name)));
            if (referenced && (!next || String(next.name || '').trim().toLowerCase() !== name)) {
              keep.set(String(row.id), { ...current, ...(next || {}), name: current.name });
            }
          }
          records = records.filter(x => x && !keep.has(String(x.id)));
          records.push(...keep.values());
        }
      }
      if (key === 'customers' && !options.replace) {
        const keep = new Set(records.filter(Boolean).map(x => String(x.id)));
        const previous = sql.prepare('SELECT id,payload FROM customers').all();
        for (const row of previous) {
          if (keep.has(String(row.id))) continue;
          const customer = JSON.parse(row.payload), name = String(customer.name || '');
          const sales = sql.prepare("SELECT payload FROM sales WHERE json_extract(payload, '$.customer') = ?").all(name).map(x => JSON.parse(x.payload));
          const invoiceDue = sales.reduce((sum, sale) => {
            const net = Math.max(0, Number(sale.total || 0) - Number(sale.returned || 0));
            return sum + Math.max(0, net - Math.min(net, Math.max(0, Number(sale.paid || 0))));
          }, 0);
          const openingDue = Math.max(0, Number(customer.openingBalance || 0) - Number(customer.openingPaid || 0));
          const customerCredits = sql.prepare("SELECT payload FROM customer_credits WHERE json_extract(payload, '$.customer') = ?").all(name).map(x => JSON.parse(x.payload));
          const availableCredit = customerCredits.reduce((sum, credit) => sum + Math.max(0, Number(credit.amount || 0) - Number(credit.applied || 0)), 0);
          if (Math.max(0, invoiceDue + openingDue - availableCredit) > 0.009) {
            throw new Error('لا يمكن حذف العميل من قاعدة البيانات قبل سداد كامل مديونيته: ' + name);
          }
          const hasLinkedHistory = sales.length > 0 ||
            sql.prepare("SELECT 1 FROM customer_payments WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(name) ||
            sql.prepare("SELECT 1 FROM customer_credits WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(name) ||
            sql.prepare("SELECT 1 FROM maintenance WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(name) ||
            sql.prepare("SELECT 1 FROM quotations WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(name) ||
            Number(customer.openingBalance || 0) !== 0;
          if (hasLinkedHistory) {
            throw new Error('لا يمكن حذف عميل له سجلات سابقة؛ قم بأرشفته بدلًا من حذفه: ' + name);
          }
        }
      }
      if (key === 'suppliers' && !options.replace) {
        const keep = new Set(records.filter(Boolean).map(x => String(x.id)));
        const previous = sql.prepare('SELECT id,payload FROM suppliers').all();
        for (const row of previous) {
          if (keep.has(String(row.id))) continue;
          const supplier = JSON.parse(row.payload), supplierId = String(row.id);
          const purchases = sql.prepare("SELECT payload FROM purchases WHERE json_extract(payload, '$.supplierId') = ?").all(supplierId).map(x => JSON.parse(x.payload));
          const invoiceDue = purchases.reduce((sum, purchase) => {
            const net = Math.max(0, Number(purchase.total || 0) - Number(purchase.returned || 0));
            return sum + Math.max(0, net - Math.min(net, Math.max(0, Number(purchase.paid || 0))));
          }, 0);
          const openingDue = Math.max(0, Number(supplier.openingBalance || 0) - Number(supplier.openingPaid || 0));
          const credits = sql.prepare("SELECT payload FROM supplier_credits WHERE json_extract(payload, '$.supplierId') = ?").all(supplierId).map(x => JSON.parse(x.payload));
          const availableCredit = credits.reduce((sum, credit) => sum + Math.max(0, Number(credit.amount || 0) - Number(credit.applied || 0)), 0);
          if (Math.max(0, invoiceDue + openingDue - availableCredit) > 0.009) {
            throw new Error('لا يمكن حذف المورد من قاعدة البيانات قبل تسوية كامل المديونية: ' + String(supplier.name || supplierId));
          }
          const hasLinkedHistory = purchases.length > 0 ||
            sql.prepare("SELECT 1 FROM purchase_returns WHERE json_extract(payload, '$.supplierId') = ? LIMIT 1").get(supplierId) ||
            sql.prepare("SELECT 1 FROM supplier_payments WHERE json_extract(payload, '$.supplierId') = ? LIMIT 1").get(supplierId) ||
            credits.length > 0 ||
            Number(supplier.openingBalance || 0) !== 0;
          if (hasLinkedHistory) {
            throw new Error('لا يمكن حذف مورد له سجلات سابقة؛ قم بأرشفته بدلًا من حذفه: ' + String(supplier.name || supplierId));
          }
        }
      }
      const h = checksum(encode(records));
      if (collectionHashes[key] !== h) {
        writeCollection(key, records);
        collectionHashes[key] = h;
      }
    }
    if (Object.keys(blockedLedgerChanges).length) {
      const entry = { id: `LOG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, at: nowIso(), action: 'ledger_overwrite_blocked', details: blockedLedgerChanges };
      if (auditActor) entry.by = auditActor;
      insertOperationalRecord('auditLog', entry);
    }
    if (blockedItemEdits.length) {
      const entry = { id: `LOG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, at: nowIso(), action: 'item_master_edit_blocked', details: blockedItemEdits };
      if (auditActor) entry.by = auditActor;
      insertOperationalRecord('auditLog', entry);
    }
    const settings = state.settings && typeof state.settings === 'object' ? state.settings : {};
    if (!options.replace) assertOpeningCashChangeAllowed(settings);
    sql.prepare(`INSERT INTO app_settings(id,payload,updated_at) VALUES(1,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at`).run(encode(settings), nowIso());
    // The app_state row is only a small bootstrap envelope (settings, users and any
    // non-collection keys). Operational collections live in their own tables and
    // are never duplicated here, so a save no longer serialises the whole database.
    const payload = encode(slimEnvelope(state)), at = nowIso(), sum = checksum(payload);
    sql.prepare(`INSERT INTO app_state(id,payload,updated_at,checksum) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,checksum=excluded.checksum`).run(payload, at, sum);
    // In-memory databases (tests) have no file backups, so keep one bootstrap recovery
    // point there. File-backed databases get verified file copies from createBackup().
    if (inMemory && !sql.prepare('SELECT 1 FROM auto_backups LIMIT 1').get()) {
      sql.prepare('INSERT INTO auto_backups(created_at,payload,checksum) VALUES(?,?,?)').run(at, encode(state), checksum(encode(state)));
    }
    return { saved: true, updatedAt: at };
  });

  const loadStateFrom = h => {
    const row = h.prepare('SELECT payload,checksum FROM app_state WHERE id=1').get();
    if (!row) return null;
    const state = decode(row.payload, row.checksum);
    // The dedicated settings row is authoritative so changing shop details does
    // not require rewriting the full app_state snapshot or operational tables.
    const settingsRow = h.prepare('SELECT payload FROM app_settings WHERE id=1').get();
    if (settingsRow) state.settings = JSON.parse(settingsRow.payload);
    // Operational tables are authoritative. The snapshot is retained for legacy
    // compatibility and backups, while collection reads come from SQL rows.
    for (const [key, table] of Object.entries(COLLECTIONS)) {
      state[key] = h.prepare(`SELECT payload FROM ${table} ORDER BY rowid`).all().map(r => JSON.parse(r.payload));
    }
    return state;
  };
  const loadState = () => loadStateFrom(sql);
  // ---- File-based recovery points ---------------------------------
  // VACUUM INTO writes a consistent, compact copy of the live database without
  // serialising the whole state to one JSON string. Each copy is verified
  // (quick_check + row counts) before it replaces the temp name, and only then
  // are older copies rotated. Legacy JSON rows in auto_backups stay restorable.
  const FILE_ID_MIN = 1e12;               // file-backup ids are epoch ms; legacy row ids are small
  const inMemory = !filename || filename === ':memory:' || String(filename).startsWith('file::memory');
  const backupDir = inMemory ? null : path.join(path.dirname(path.resolve(filename)), 'auto-backups');
  const quoteSql = v => String(v).replace(/'/g, "''");
  const listBackupFiles = () => {
    if (!backupDir || !fs.existsSync(backupDir)) return [];
    return fs.readdirSync(backupDir)
      .map(name => { const m = /^eapos-(\d{13})(?:-[A-Za-z0-9_-]*)?\.sqlite$/.exec(name); return m ? { id: Number(m[1]), name, full: path.join(backupDir, name) } : null; })
      .filter(Boolean).sort((a, b) => b.id - a.id);
  };
  const operationalTables = () => [...Object.values(COLLECTIONS), ...Object.values(LINE_TABLES), 'maintenance_parts', 'supplier_payment_allocations', 'customer_payment_allocations'];
  const verifyBackupFile = file => {
    const bk = new Database(file);
    try {
      if (bk.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('فشل فحص سلامة النسخة الاحتياطية');
      for (const table of operationalTables()) {
        const a = sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
        const b = bk.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
        if (a !== b) throw new Error(`فشل فحص النسخة الاحتياطية: عدد السجلات في ${table} غير مطابق`);
      }
      if (!bk.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('فشل فحص النسخة الاحتياطية: لا توجد حالة محفوظة');
    } finally { try { bk.close(); } catch {} }
  };
  const verifyBackupFileIntegrity = file => {
    const bk = new Database(file);
    try {
      if (bk.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('فشل فحص سلامة النسخة الاحتياطية');
      if (!bk.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('فشل فحص النسخة الاحتياطية: لا توجد حالة محفوظة');
    } finally { try { bk.close(); } catch {} }
  };
  const removeDbFiles = file => { for (const suffix of ['', '-wal', '-shm', '-journal']) { try { fs.unlinkSync(file + suffix); } catch {} } };
  let lastBackupId = 0;
  const createBackup = (reason, protectId = null) => {
    if (!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('لا توجد بيانات لإنشاء نسخة احتياطية');
    if (!backupDir) throw new Error('النسخ الاحتياطي بالملفات غير متاح لقاعدة بيانات في الذاكرة');
    fs.mkdirSync(backupDir, { recursive: true });
    lastBackupId = Math.max(Date.now(), lastBackupId + 1);
    const tag = String(reason || 'scheduled').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
    const finalPath = path.join(backupDir, `eapos-${lastBackupId}${tag ? '-' + tag : ''}.sqlite`);
    const tmpPath = `${finalPath}.tmp`;
    removeDbFiles(tmpPath);
    try {
      sql.exec(`VACUUM INTO '${quoteSql(tmpPath)}'`);
      verifyBackupFile(tmpPath);
      removeDbFiles(tmpPath + '-wal'); removeDbFiles(tmpPath + '-shm');
      fs.renameSync(tmpPath, finalPath);
    } catch (error) {
      removeDbFiles(tmpPath);
      throw error;
    }
    // Legacy JSON recovery rows are redundant after a verified SQLite file
    // backup exists. Remove them only after the new file has passed verification.
    try {
      // Deleted legacy snapshots release pages for SQLite to reuse. Avoid a
      // full VACUUM here: compacting a large live database after every backup
      // can block resets and scheduled backups for many seconds.
      sql.exec('DELETE FROM auto_backups');
    } catch (error) { console.warn('Legacy backup cleanup skipped:', error.message); }
    // Keep the newest two verified local recovery points across all reasons
    // (scheduled, reset, restore, exit). A restore source may be protected for
    // the duration of that operation even if it is older than the newest two.
    const rotating = listBackupFiles();
    const verifiedCopies = [];
    for (const candidate of rotating) {
      try { verifyBackupFileIntegrity(candidate.full); verifiedCopies.push(candidate); }
      catch { /* Never retain a damaged recovery point over a healthy one. */ }
    }
    const keep = new Set();
    if (protectId != null && verifiedCopies.some(x => x.id === protectId)) keep.add(protectId);
    for (const candidate of verifiedCopies) {
      if (keep.size >= backupLimit) break;
      keep.add(candidate.id);
    }
    for (const old of rotating) if (!keep.has(old.id)) removeDbFiles(old.full);
    return { created: true, createdAt: new Date(lastBackupId).toISOString(), reason: String(reason || 'scheduled'), file: finalPath };
  };
  const assertOpeningCashChangeAllowed = settings => {
    if (Object.prototype.hasOwnProperty.call(settings || {}, 'openingCash')) {
      const next = Number(settings.openingCash);
      if (!Number.isFinite(next) || next < 0) throw new Error('الرصيد الافتتاحي للخزنة يجب أن يكون رقمًا صحيحًا غير سالب');
      const currentRow = sql.prepare('SELECT payload FROM app_settings WHERE id=1').get();
      if (currentRow) {
        const current = JSON.parse(currentRow.payload);
        if (Object.prototype.hasOwnProperty.call(current, 'openingCash') &&
            Math.abs(Number(current.openingCash || 0) - next) > 0.009 &&
            sql.prepare('SELECT 1 AS ok FROM cash_movements LIMIT 1').get()) {
          throw new Error('لا يمكن تغيير الرصيد الافتتاحي بعد تسجيل حركات مالية؛ سجّل تسوية من حركة الخزنة بدلًا من تعديل الرصيد السابق');
        }
      }
    }
  };
  const saveState = state => saveStateTx(state);
  // Explicit, user-confirmed full replacement (backup restore / data import).
  const replaceState = state => saveStateTx(state, { replace: true });
  // Legacy fallback paths decode the app_state envelope and used to write it back as a
  // full state. The envelope is now slim (no operational collections), and saving a
  // slim envelope through saveStateTx would treat the missing collections as empty and
  // wipe the tables. Only write back an old-style envelope that still carries every collection.
  const saveLegacyEnvelope = st => {
    if (Object.keys(COLLECTIONS).every(key => Array.isArray(st?.[key]))) saveStateTx(st, { replace: true });
  };
  // Settings-only persistence: never rewrite operational tables or create a
  // recovery snapshot just because the shop name/printer/language changed.
  const saveSettings = settings => sql.transaction(() => {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('صيغة الإعدادات غير صحيحة');
    const clean = { ...settings };
    assertOpeningCashChangeAllowed(clean);
    sql.prepare(`INSERT INTO app_settings(id,payload,updated_at) VALUES(1,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at`).run(encode(clean), nowIso());
    return { saved: true, settings: clean };
  })();
  // Operational transactions are committed to their dedicated tables only.
  // Never serialize the entire database or rotate recovery backups after each
  // purchase, return, payment, expense, maintenance or stock operation. The
  // app_state row is a legacy/bootstrap envelope; loadState replaces its
  // operational collections with the authoritative SQL tables. Full verified
  // recovery points are created by createBackup() on startup/hourly/manual/exit.
  const storeSnapshot = () => ({ saved: true, snapshotDeferred: true });
  const insertOperationalRecord = (key, record) => {
    if (key === 'cashMovements' && auditActor && !record.createdBy) record.createdBy = auditActor;
    const table = COLLECTIONS[key], id = String(record.id);
    insertStatements[key].run({ id, date: recordDate(record), party: partyId(key, record),
      total: Number.isFinite(Number(record.total)) ? Number(record.total) : null,
      paid: Number.isFinite(Number(record.paid)) ? Number(record.paid) : null,
      status: record.status == null ? null : String(record.status), payload: encode(record) });
    if (LINE_TABLES[key] && Array.isArray(record.items)) {
      const isPurchase = key === 'purchases' || key === 'purchaseReturns';
      record.items.forEach((line, lineNo) => lineStatements[key].run({
        id: lineId(id, lineNo, line), parent: id, lineNo,
        itemId: line?.id == null ? null : String(line.id), itemName: line?.name || null,
        qty: Number.isFinite(Number(line?.qty)) ? Number(line.qty) : null,
        unitValue: Number.isFinite(Number(isPurchase ? line?.cost : line?.price)) ? Number(isPurchase ? line.cost : line.price) : null,
        ...(key === 'sales' ? { unitCost: Number.isFinite(Number(line?.cost)) ? Number(line.cost) : null } : {}),
        payload: encode(line)
      }));
    }
    if ((key === 'supplierPayments' || key === 'customerPayments') && Array.isArray(record.allocations)) {
      const allocationTable = key === 'supplierPayments' ? 'supplier_payment_allocations' : 'customer_payment_allocations';
      sql.prepare(`DELETE FROM ${allocationTable} WHERE payment_id=?`).run(id);
      const addAllocation = sql.prepare(`INSERT INTO ${allocationTable}(id,payment_id,invoice_id,amount) VALUES(?,?,?,?)`);
      record.allocations.forEach((allocation, allocationNo) => addAllocation.run(
        `${id}:A${allocationNo + 1}`, id, String(allocation.invoiceId), Number(allocation.amount) || 0
      ));
    }
  };
  const assertOpenWorkday = (movementDate = null) => {
    // Shift management is disabled. Operations run continuously without an open shift or shift-date restrictions.
    return null;
  };
  const writeOnePayload = (key, record) => {
    const table = COLLECTIONS[key];
    sql.prepare(`UPDATE ${table} SET business_date=?,party_id=?,total=?,paid=?,status=?,payload=? WHERE id=?`)
      .run(recordDate(record), partyId(key, record), Number.isFinite(Number(record.total)) ? Number(record.total) : null,
        Number.isFinite(Number(record.paid)) ? Number(record.paid) : null, record.status == null ? null : String(record.status), encode(record), String(record.id));
  };
  let auditActor = null;
  const setAuditActor = user => { auditActor = user ? String(user.name || user.username || '') || null : null; };
  const addAudit = (state, action, details) => {
    const entry = { id: `LOG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, at: nowIso(), action, details };
    if (auditActor) entry.by = auditActor;
    state.auditLog ||= []; state.auditLog.push(entry); if (state.auditLog.length > 5000) state.auditLog = state.auditLog.slice(-5000);
    insertOperationalRecord('auditLog', entry);
    // Keep the most recent 5,000 audit events in the operational table too.
    sql.prepare('DELETE FROM audit_log WHERE rowid NOT IN (SELECT rowid FROM audit_log ORDER BY rowid DESC LIMIT 5000)').run();
    return entry;
  };
  // Fast-path sale commit: touch only the sold items and newly-created rows.
  // Do not hydrate the whole database or write a full-state snapshot/backup per sale.
  // Shop-level policy: may a sale take an item's stock below zero? Default is
  // false (strict). When enabled, the sale is allowed and the stock goes negative
  // until the purchase invoice is entered.
  const allowNegativeStock = () => {
    try {
      const row = sql.prepare('SELECT payload FROM app_settings WHERE id=1').get();
      return !!(row && JSON.parse(row.payload || '{}').allowNegativeStock === true);
    } catch (_) { return false; }
  };
  // Resolve every transaction unit against the item's saved unit definition.
  // A renderer-supplied conversion factor is never authoritative.
  const resolveItemUnit = (item, line) => {
    const baseName = String(item.baseUnit || 'قطعة').trim();
    const requestedName = String(line.unit || baseName).trim();
    const units = [{ name: baseName, factor: 1 }, ...(Array.isArray(item.units) ? item.units : [])
      .filter(unit => unit && String(unit.name || '').trim())
      .map(unit => ({ name: String(unit.name).trim(), factor: Number(unit.factor) }))];
    const selected = units.find(unit => unit.name.toLowerCase() === requestedName.toLowerCase());
    if (!selected || !Number.isFinite(selected.factor) || selected.factor <= 0) {
      throw new Error(`وحدة القياس غير معرفة للصنف: ${item.name} — ${requestedName}`);
    }
    if (line.unitFactor !== undefined && line.unitFactor !== null && line.unitFactor !== '') {
      const supplied = Number(line.unitFactor);
      if (!Number.isFinite(supplied) || supplied <= 0 || Math.abs(supplied - selected.factor) > 1e-9) {
        throw new Error(`معامل تحويل وحدة القياس غير مطابق لتعريف الصنف: ${item.name} — ${requestedName}`);
      }
    }
    return { name: selected.name, factor: selected.factor };
  };

  const createSale = sale => sql.transaction(() => {
    assertOpenWorkday(sale?.date);
    if (!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('قاعدة البيانات غير مهيأة');
    if (!sale || !sale.id || !Array.isArray(sale.items) || !sale.items.length) throw new Error('بيانات فاتورة البيع غير مكتملة');
    if (sql.prepare('SELECT 1 AS ok FROM sales WHERE id=?').get(String(sale.id))) throw new Error('رقم الفاتورة مستخدم بالفعل');
    if (sql.prepare('SELECT 1 AS ok FROM voided_sales WHERE id=?').get(String(sale.id))) throw new Error('رقم الفاتورة مستخدم بالفعل في فاتورة ملغاة');
    if (sale.customer && findCustomerRecord(sale.customer)?.archived) throw new Error('العميل مؤرشف؛ أعد تفعيله قبل تسجيل فاتورة بيع جديدة');

    if (sale.pay === 'آجل') {
      const cust = String(sale.customer || '').trim();
      if (!cust || cust === 'عميل نقدي' || cust === 'نقدي') {
        throw new Error('يجب تحديد اسم العميل عند البيع الآجل؛ لا يمكن تسجيل مبيعات آجلة لعميل نقدي مجهول');
      }
    }

    const subtotal = sale.items.reduce((sum,line) => sum + Number(line.qty) * Number(line.price), 0);
    if (!Number.isFinite(subtotal) || subtotal <= 0) throw new Error('إجمالي الفاتورة غير مطابق لتفاصيل الأصناف');
    const discountData = calculateDiscount(subtotal, sale.discount, sale.discountPercent, 'فاتورة البيع');
    const calcDiscount = discountData.amount;
    const discountPercent = discountData.percent;
    const expectedTotal = Number((subtotal - calcDiscount).toFixed(2));
    if (Math.abs(expectedTotal - Number(sale.total)) > 0.01) throw new Error('إجمالي الفاتورة غير مطابق لتفاصيل الأصناف');
    sale.subtotal = Number(subtotal.toFixed(2));
    sale.discount = calcDiscount;
    sale.discountPercent = discountPercent;
    sale.total = expectedTotal;

    if (!['نقدي','فيزا','آجل'].includes(sale.pay) || !Number.isFinite(Number(sale.paid)) || Number(sale.paid)<0 || Number(sale.paid)>Number(sale.total)) throw new Error('طريقة الدفع أو المبلغ المدفوع غير صحيح');
    if ((sale.pay==='آجل' && Number(sale.paid)!==0) || (sale.pay!=='آجل' && Math.abs(Number(sale.paid)-Number(sale.total))>0.01)) throw new Error('البيع الآجل لا يسجل نقدية، والبيع النقدي/الفيزا يجب أن يطابق كامل المبلغ');

    const quantities = new Map();
    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    for (const line of sale.items) {
      const qty=Number(line.qty), price=Number(line.price);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) throw new Error('كميات الأصناف المباعة يجب أن تكون أرقاماً أكبر من صفر');
      const row=getItem.get(String(line.id));
      const item=row ? JSON.parse(row.payload) : null;
      if(!item||item.archived)throw new Error(`الصنف غير متاح للبيع: ${line.name||line.id}`);
      const resolvedUnit = resolveItemUnit(item, line);
      const factor = resolvedUnit.factor;
      const baseQty = qty * factor;
      line.unit = resolvedUnit.name;
      line.unitFactor = factor;
      line.name=item.name; line.cost=(Number(item.avgCost ?? item.cost)||0)*factor;
      const existing = quantities.get(String(line.id));
      if (existing) {
        existing.baseQty += baseQty;
      } else {
        quantities.set(String(line.id), { baseQty, item });
      }
    }
    const negativeOk = allowNegativeStock();
    for (const [itemId,entry] of quantities) {
      if (!negativeOk && Number(entry.item.qty)<entry.baseQty) throw new Error(`الكمية غير كافية للصنف: ${entry.item.name}`);
    }

    const updatedItems=[], stockMovements=[];
    for (const [itemId,entry] of quantities) {
      const item=entry.item, before=Number(item.qty)||0;
      item.qty=before-entry.baseQty;
      writeOnePayload('items',item);
      updatedItems.push(item);
      const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,
        kind:'بيع',qty:-entry.baseQty,before,after:item.qty,ref:sale.id,date:sale.date||nowIso()};
      insertOperationalRecord('stockMovements',movement); stockMovements.push(movement);
    }
    // Apply any unused customer advance to a new credit invoice. This is an
    // accounting allocation only: it must never create a cash/card movement.
    const creditUpdates=[];
    if (sale.pay === 'آجل' && sale.customer && !['عميل نقدي','نقدي'].includes(String(sale.customer).trim())) {
      let creditRemaining=Number(sale.total)||0, creditApplied=0;
      const credits=readParty('customerCredits',sale.customer).sort((a,b)=>String(a.date||'').localeCompare(String(b.date||'')));
      for (const credit of credits) {
        if (creditRemaining<=0.009) break;
        const available=Math.max(0,Number(credit.amount||0)-Number(credit.applied||0));
        const take=Math.min(available,creditRemaining);
        if (take<=0.009) continue;
        credit.applied=Number((Number(credit.applied||0)+take).toFixed(2));
        credit.applications=Array.isArray(credit.applications)?credit.applications:[];
        credit.applications.push({saleId:String(sale.id),amount:Number(take.toFixed(2)),date:sale.date||nowIso()});
        writeOnePayload('customerCredits',credit);
        creditUpdates.push(credit);
        creditApplied+=take; creditRemaining-=take;
      }
      sale.creditApplied=Number(creditApplied.toFixed(2));
      sale.paid=Number(creditApplied.toFixed(2));
    }
    insertOperationalRecord('sales',sale);

    let cashMovement=null, cardTransaction=null;
    if (Number(sale.paid)>0 && sale.pay==='نقدي') {
      cashMovement={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'in',amount:Number(sale.paid),description:'تحصيل نقدي فاتورة بيع',ref:sale.id,date:sale.date||nowIso()};
      insertOperationalRecord('cashMovements',cashMovement);
    } else if (Number(sale.paid)>0 && sale.pay==='فيزا') {
      cardTransaction={id:`CARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'in',amount:Number(sale.paid),description:'تحصيل فيزا فاتورة بيع',ref:sale.id,date:sale.date||nowIso()};
      insertOperationalRecord('cardTransactions',cardTransaction);
    }
    const auditEntry={id:`LOG-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,at:nowIso(),...(auditActor?{by:auditActor}:{}),action:'sale_created',details:{saleId:sale.id,total:sale.total,discount:sale.discount||0}};
    insertOperationalRecord('auditLog',auditEntry);
    sql.prepare('DELETE FROM audit_log WHERE rowid NOT IN (SELECT rowid FROM audit_log ORDER BY rowid DESC LIMIT 5000)').run();

    return { sale, updatedItems, stockMovements, cashMovement, cardTransaction, creditUpdates, auditEntry };
  })();
  // Purchase and supplier-return transactions operate on the supplier's invoices
  // and the exact stock items involved. They return deltas, never a full state.
  const readOne = (key, id) => {
    const row = sql.prepare(`SELECT payload FROM ${COLLECTIONS[key]} WHERE id=?`).get(String(id));
    return row ? JSON.parse(row.payload) : null;
  };
  const normName = v => String(v ?? "")
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىي]/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase()
    .trim();
  const readParty = (key, party) => {
    const target = normName(party);
    const rows = sql.prepare(`SELECT party_id, payload FROM ${COLLECTIONS[key]} ORDER BY business_date,rowid`).all();
    return rows.filter(r => normName(r.party_id) === target).map(r => JSON.parse(r.payload));
  };
  const ensureInitialized = () => { if (!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('قاعدة البيانات غير مهيأة'); };

  // Opening balances: debts that existed before the shop started using EaPOS.
  // They live on the customer/supplier record (openingBalance / openingPaid) so
  // they never appear as sales, purchases, revenue or profit. Only the payment
  // operations below may change openingPaid.
  const openingRemaining = rec => Math.max(0, Number(rec?.openingBalance || 0) - Number(rec?.openingPaid || 0));
  const findCustomerRecord = name => {
    const target = normName(name);
    for (const r of sql.prepare('SELECT payload FROM customers').all()) {
      const rec = JSON.parse(r.payload);
      if (normName(rec.name) === target) return rec;
    }
    return null;
  };
  const partyOutstandingBalance = (key, record) => {
    if (key === 'customers') {
      const sales = readParty('sales', record?.name || '');
      const invoiceDue = sales.reduce((sum, sale) => {
        const net = Math.max(0, Number(sale.total || 0) - Number(sale.returned || 0));
        return sum + Math.max(0, net - Math.min(net, Math.max(0, Number(sale.paid || 0))));
      }, 0);
      const credits = readParty('customerCredits', record?.name || '').reduce((sum, credit) =>
        sum + Math.max(0, Number(credit.amount || 0) - Number(credit.applied || 0)), 0);
      return Math.max(0, invoiceDue + openingRemaining(record) - credits);
    }
    if (key === 'suppliers') {
      const purchases = readParty('purchases', record?.id || '');
      const returns = readParty('purchaseReturns', record?.id || '');
      const returnedByInvoice = new Map();
      returns.forEach(ret => returnedByInvoice.set(String(ret.purchaseId),
        (returnedByInvoice.get(String(ret.purchaseId)) || 0) + Number(ret.total || 0)));
      const invoiceDue = purchases.reduce((sum, purchase) => sum + Math.max(0,
        Number(purchase.total || 0) - Math.max(Number(purchase.returned || 0), returnedByInvoice.get(String(purchase.id)) || 0)
          - Number(purchase.paid || 0)), 0);
      const credits = readParty('supplierCredits', record?.id || '').reduce((sum, credit) =>
        sum + Math.max(0, Number(credit.amount || 0) - Number(credit.applied || 0)), 0);
      return Math.max(0, openingRemaining(record) + invoiceDue - credits);
    }
    return 0;
  };
  const createPurchase = purchase => sql.transaction(() => {
    assertOpenWorkday(purchase?.date);
    ensureInitialized();
    if (!purchase || !purchase.id || !purchase.supplierId || !Array.isArray(purchase.items) || !purchase.items.length) throw new Error('بيانات فاتورة الشراء غير مكتملة');
    if (readOne('purchases', purchase.id)) throw new Error('رقم فاتورة الشراء مستخدم بالفعل');
    const purchaseSupplier = readOne('suppliers', purchase.supplierId);
    if (!purchaseSupplier || purchaseSupplier.archived) throw new Error('المورد المحدد غير موجود أو مؤرشف');
    const lineTotal = purchase.items.reduce((sum,line) => sum + Number(line.qty) * Number(line.cost), 0);
    if (!Number.isFinite(lineTotal) || lineTotal <= 0) throw new Error('إجمالي الشراء غير مطابق لتفاصيل الأصناف');
    const discountData = calculateDiscount(lineTotal, purchase.discount, purchase.discountPercent, 'فاتورة الشراء');
    const calcDiscount = discountData.amount;
    const discountPercent = discountData.percent;
    const expectedTotal = Number((lineTotal - calcDiscount).toFixed(2));
    const purchaseCostRatio = lineTotal > 0 ? expectedTotal / lineTotal : 1;
    if (Math.abs(expectedTotal - Number(purchase.total)) > 0.01) throw new Error('إجمالي الشراء غير مطابق لتفاصيل الأصناف');
    purchase.subtotal = Number(lineTotal.toFixed(2));
    purchase.discount = calcDiscount;
    purchase.discountPercent = discountPercent;
    purchase.total = expectedTotal;
    const pay = purchase.pay || 'نقدي';
    if (!['نقدي','آجل'].includes(pay)) throw new Error('طريقة دفع فاتورة الشراء غير صحيحة');
    const paid = Number(purchase.paid !== undefined ? purchase.paid : (pay === 'آجل' ? 0 : expectedTotal));
    if (!Number.isFinite(paid) || paid < 0 || paid > expectedTotal) throw new Error('قيمة المدفوع غير صحيحة');
    const updatedItems=[], stockMovements=[];
    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    const seen = new Set();
    for (const line of purchase.items) {
      const qty=Number(line.qty), cost=Number(line.cost), row=getItem.get(String(line.id));
      const item=row?JSON.parse(row.payload):null;
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(cost) || cost < 0) throw new Error('كميات أو تكاليف الأصناف المشتراة يجب أن تكون أرقاماً أكبر من صفر');
      if (!item || item.archived) throw new Error(`الصنف غير متاح للشراء: ${line.name||line.id}`);
      if (seen.has(String(line.id))) throw new Error('الصنف مكرر داخل الفاتورة؛ اجمع الكمية في سطر واحد');
      seen.add(String(line.id));
      const resolvedUnit = resolveItemUnit(item, line), factor = resolvedUnit.factor;
      line.name=item.name; line.unit=resolvedUnit.name; line.unitFactor=factor;
      const baseQty=qty*factor, baseCost=(cost/factor)*purchaseCostRatio;
      const before=Number(item.qty)||0;
      const currentCost = Number(item.avgCost ?? item.cost) || 0;
      const newCost = before > 0 && currentCost > 0
        ? Number(((before * currentCost + baseQty * baseCost) / (before + baseQty)).toFixed(4))
        : baseCost;
      // Keep the item-card purchase price unchanged; avgCost is an internal
      // moving-cost basis used only for COGS and stock valuation.
      item.avgCost = newCost;
      item.qty = before + baseQty;
      writeOnePayload('items',item);
      updatedItems.push(item);
      const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'شراء',qty:baseQty,before,after:item.qty,ref:purchase.id,date:purchase.date||nowIso()};
      insertOperationalRecord('stockMovements',movement); stockMovements.push(movement);
    }
    const date=purchase.date||nowIso();
    purchase.pay=pay; purchase.paid=paid; purchase.initialPaid=paid; purchase.returned=Number(purchase.returned||0); purchase.date=date;
    insertOperationalRecord('purchases',purchase);
    let supplierPayment=null, cashMovement=null;
    if(paid>0){
      supplierPayment={id:`SPAY-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,supplierId:purchase.supplierId,amount:paid,date,note:'مدفوع عند تسجيل الفاتورة',initial:true,allocations:[{invoiceId:purchase.id,amount:paid}]};
      insertOperationalRecord('supplierPayments',supplierPayment);
      cashMovement={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'out',amount:paid,description:'دفعة نقدية عند شراء بضاعة',ref:purchase.id,date};
      insertOperationalRecord('cashMovements',cashMovement);
    }
    const auditEntry=addAudit({auditLog:[]},'purchase_created',{purchaseId:purchase.id,total:purchase.total,paid});
    return {purchase,updatedItems,stockMovements,supplierPayment,cashMovement,auditEntry};
  })();
  const createPurchaseReturn = ret => sql.transaction(() => {
    assertOpenWorkday(ret?.date);
    ensureInitialized();
    const purchase=readOne('purchases',ret?.purchaseId); if(!purchase)throw new Error('فاتورة الشراء الأصلية غير موجودة');
    if(!ret.id||readOne('purchaseReturns',ret.id))throw new Error('رقم المرتجع غير صالح أو مستخدم');
    if(!Array.isArray(ret.items)||!ret.items.length)throw new Error('بيانات مرتجع الشراء غير مكتملة');
    const sourceLines=new Map((purchase.items||[]).map(line=>[String(line.id),line])), quantities=new Map();
    for(const line of ret.items){const qty=Number(line.qty);if(!sourceLines.has(String(line.id)))throw new Error('الصنف غير موجود في فاتورة الشراء الأصلية');if(!Number.isFinite(qty)||qty<=0)throw new Error('كميات المرتجع يجب أن تكون أرقاماً أكبر من صفر');quantities.set(String(line.id),(quantities.get(String(line.id))||0)+qty);}
    ret.items=ret.items.map(line=>{const source=sourceLines.get(String(line.id));return {...line,name:source.name,cost:Number(source.cost),unit:source.unit||'قطعة',unitFactor:Number(source.unitFactor)>0?Number(source.unitFactor):1};});
    const total=ret.items.reduce((sum,line)=>sum+Number(line.qty)*Number(line.cost),0);
    let discountRatio = 1;
    if (Number(purchase.subtotal) > 0 && Number(purchase.discount) > 0) {
      discountRatio = Number(purchase.total) / Number(purchase.subtotal);
    }
    const effectiveTotal = Number((total * discountRatio).toFixed(2));
    const suppliedReturnTotal = Number(ret.total) || 0;
    if (suppliedReturnTotal > 0 && (!Number.isFinite(effectiveTotal) || Math.abs(effectiveTotal - suppliedReturnTotal) > 0.05) && Math.abs(total - suppliedReturnTotal) > 0.01) {
      throw new Error('قيمة المرتجع غير مطابقة لسعر الصنف في الفاتورة الأصلية');
    }
    // The database is authoritative for purchase cost; the renderer may not
    // receive historical cost fields for non-manager accounts.
    ret.total = effectiveTotal;
    if (!(ret.total > 0)) throw new Error('قيمة مرتجع الشراء غير صحيحة');
    const supplierReturns=readParty('purchaseReturns',purchase.supplierId).filter(x=>String(x.purchaseId)===String(purchase.id));
    const updatedItems=[],stockMovements=[];
    for(const [itemId,qty] of quantities){
      const purchased=sourceLines.get(itemId),already=supplierReturns.flatMap(x=>x.items||[]).filter(x=>String(x.id)===itemId).reduce((n,x)=>n+Number(x.qty||0),0);
      if(!purchased||already+qty>Number(purchased.qty))throw new Error(`كمية المرتجع تتجاوز المتاح للصنف: ${purchased?.name||itemId}`);
      const factor=Number(purchased?.unitFactor)>0?Number(purchased.unitFactor):1,baseQty=qty*factor;
      const row=sql.prepare('SELECT payload FROM items WHERE id=?').get(itemId),item=row?JSON.parse(row.payload):null;
      if(!item||Number(item.qty)+1e-9<baseQty)throw new Error(`المخزون لا يكفي لمرتجع الصنف: ${purchased?.name||itemId}`);
      const before=Number(item.qty)||0;item.qty=before-baseQty;writeOnePayload('items',item);updatedItems.push(item);
      const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'مرتجع شراء',qty:-baseQty,before,after:item.qty,ref:ret.id,date:ret.date||nowIso()};
      insertOperationalRecord('stockMovements',movement);stockMovements.push(movement);
    }
    const previousCredit=Math.max(0,Number(purchase.paid||0)+Number(purchase.returned||0)-Number(purchase.total||0));
    purchase.returned=Number(purchase.returned||0)+ret.total;writeOnePayload('purchases',purchase);
    ret.supplierId=purchase.supplierId;ret.date=ret.date||nowIso();insertOperationalRecord('purchaseReturns',ret);
    const nextCredit=Math.max(0,Number(purchase.paid||0)+Number(purchase.returned||0)-Number(purchase.total||0));
    const creditDelta=Number((nextCredit-previousCredit).toFixed(2));let supplierCredit=null;
    if(creditDelta>0){supplierCredit={id:`SC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,supplierId:purchase.supplierId,amount:creditDelta,applied:0,sourceReturnId:ret.id,purchaseId:purchase.id,date:ret.date};insertOperationalRecord('supplierCredits',supplierCredit);}
    const auditEntry=addAudit({auditLog:[]},'purchase_return',{purchaseId:purchase.id,returnId:ret.id,total:ret.total,supplierCredit:creditDelta});
    return {purchase,returnRecord:ret,updatedItems,stockMovements,supplierCredit,auditEntry};
  })();

  const deletePurchase = purchaseId => sql.transaction(() => {
    ensureInitialized();
    const pid = String(purchaseId);
    let row = sql.prepare("SELECT payload FROM purchases WHERE id=?").get(pid);
    let purchase;
    if (!row) {
      const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
      if (stateRow) {
        const st = decode(stateRow.payload, stateRow.checksum);
        const idx = (st.purchases || []).findIndex(x => String(x.id) === pid);
        if (idx >= 0) {
          purchase = st.purchases[idx];
          if (Number(purchase.paid || 0) > 0.009) throw new Error('لا يمكن حذف فاتورة شراء تم دفع جزء منها أو كلها؛ سجّل استرداد أو تسوية مالية أولاً حتى لا تختفي حركة النقدية');
          if ((st.purchaseReturns || []).some(r => String(r.purchaseId) === pid)) throw new Error('لا يمكن حذف فاتورة شراء مرتبطة بمرتجع؛ راجع المرتجع أولاً');
          if ((st.supplierPayments || []).some(sp => (sp.allocations || []).some(a => String(a.invoiceId) === pid && Number(a.amount) > 0))) throw new Error('لا يمكن حذف فاتورة عليها دفعات مورد موزعة؛ سوِّ الدفعات أولاً');
          if ((st.supplierCredits || []).some(c => String(c.purchaseId) === pid && Number(c.amount) > 0)) throw new Error('لا يمكن حذف فاتورة مرتبطة برصيد دائن للمورد');
          st.purchases.splice(idx, 1);
          const updatedItems = [];
          const legacySubtotal = Number(purchase.subtotal) > 0 ? Number(purchase.subtotal) : (purchase.items || []).reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.cost || 0), 0);
          const legacyCostRatio = legacySubtotal > 0 ? Number(purchase.total || legacySubtotal) / legacySubtotal : 1;
          for (const line of purchase.items || []) {
            const irow = sql.prepare('SELECT payload FROM items WHERE id=?').get(String(line.id));
            if (irow) {
              const item = JSON.parse(irow.payload);
              const factor = Number(line.unitFactor)>0?Number(line.unitFactor):1;
              const qty = (Number(line.qty) || 0) * factor;
              const before = Number(item.qty) || 0;
              if (before + 1e-9 < qty) throw new Error(`لا يمكن حذف فاتورة الشراء؛ المخزون الحالي لا يكفي لعكس كمية الصنف: ${item.name}`);
              const sourceMoveIndex = (st.stockMovements || []).reduce((last, m, i) => String(m.ref) === pid && String(m.itemId) === String(item.id) ? i : last, -1);
              if (sourceMoveIndex < 0) throw new Error(`لا يمكن حذف الفاتورة بأمان؛ حركة الشراء الأصلية غير موجودة للصنف: ${item.name}`);
              if ((st.stockMovements || []).slice(sourceMoveIndex + 1).some(m => String(m.itemId) === String(item.id) && String(m.ref) !== pid)) throw new Error(`لا يمكن حذف الفاتورة لأن للصنف حركات مخزون لاحقة: ${item.name}`);
              const currentAvg = Number(item.avgCost ?? item.cost) || 0;
              const priorQty = before - qty;
              const priorValue = currentAvg * before - qty * (Number(line.cost || 0) / factor) * legacyCostRatio;
              if (priorQty > 1e-9 && priorValue < -0.01) throw new Error(`تعذر عكس متوسط تكلفة الصنف بأمان: ${item.name}`);
              item.qty = Number(Math.max(0, priorQty).toFixed(4));
              item.avgCost = priorQty > 1e-9 ? Number((Math.max(0, priorValue) / priorQty).toFixed(4)) : Number(item.cost || 0);
              writeOnePayload('items', item);
              updatedItems.push(item);
              const stIt = (st.items || []).find(a => String(a.id) === String(item.id));
              if (stIt) { stIt.qty = item.qty; stIt.avgCost = item.avgCost; }
            }
          }
          sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(pid);
          sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(pid);
          sql.prepare("DELETE FROM supplier_payments WHERE json_extract(payload, '$.allocations[0].invoiceId') = ?").run(pid);
          if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== pid);
          if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== pid);
          if (st.supplierPayments) {
            st.supplierPayments = st.supplierPayments.filter(sp => !(sp.allocations?.[0]?.invoiceId === pid));
          }
          saveLegacyEnvelope(st);
          addAudit({ auditLog: [] }, 'purchase_deleted', { purchaseId: pid, total: purchase.total, supplierId: purchase.supplierId });
          return { success: true, purchaseId: pid, updatedItems, stockMovements: [], cashMovement: null };
        }
      }
      throw new Error('فاتورة الشراء غير موجودة؛ لم يتم حذف أي حركات أو دفعات مرتبطة بها');
    }
    purchase = JSON.parse(row.payload);

    const retRow = sql.prepare("SELECT 1 AS ok FROM purchase_returns WHERE json_extract(payload, '$.purchaseId') = ? LIMIT 1").get(pid);
    if (retRow) throw new Error('لا يمكن حذف فاتورة شراء مرتبطة بمرتجع؛ راجع المرتجع أولاً');
    const allocatedPayment = sql.prepare("SELECT 1 AS ok FROM supplier_payments, json_each(supplier_payments.payload, '$.allocations') AS a WHERE json_extract(a.value, '$.invoiceId') = ? LIMIT 1").get(pid);
    if (allocatedPayment) throw new Error('لا يمكن حذف فاتورة عليها دفعات مورد موزعة؛ سوِّ الدفعات أولاً');
    if (Number(purchase.paid || 0) > 0.009) throw new Error('لا يمكن حذف فاتورة شراء تم دفع جزء منها أو كلها؛ سجّل استرداد أو تسوية مالية أولاً حتى لا تختفي حركة النقدية');
    const supplierCredit = sql.prepare("SELECT 1 AS ok FROM supplier_credits WHERE json_extract(payload, '$.purchaseId') = ? LIMIT 1").get(pid);
    if (supplierCredit) throw new Error('لا يمكن حذف فاتورة مرتبطة برصيد دائن للمورد');

    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    const updatedItems = [];
    const purchaseSubtotal = Number(purchase.subtotal) > 0 ? Number(purchase.subtotal) : (purchase.items || []).reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.cost || 0), 0);
    const purchaseCostRatio = purchaseSubtotal > 0 ? Number(purchase.total || purchaseSubtotal) / purchaseSubtotal : 1;
    const sourceMovements = sql.prepare("SELECT rowid, payload FROM stock_movements WHERE json_extract(payload, '$.ref')=?").all(pid);
    const sourceByItem = new Map();
    for (const movement of sourceMovements) {
      const data = JSON.parse(movement.payload);
      if (data.itemId != null) {
        const key = String(data.itemId);
        if (!sourceByItem.has(key)) sourceByItem.set(key, []);
        sourceByItem.get(key).push(movement);
      }
    }
    const laterMovement = sql.prepare("SELECT 1 AS ok FROM stock_movements WHERE json_extract(payload, '$.itemId')=? AND rowid>? AND json_extract(payload, '$.ref')<>? LIMIT 1");
    for (const line of purchase.items || []) {
      const itemId = String(line.id), irow = getItem.get(itemId);
      const item = irow ? JSON.parse(irow.payload) : null;
      if (!item) continue;
      const factor = Number(line.unitFactor)>0?Number(line.unitFactor):1;
      const qty = (Number(line.qty) || 0) * factor;
      const before = Number(item.qty) || 0;
      if (before + 1e-9 < qty) throw new Error(`لا يمكن حذف فاتورة الشراء؛ المخزون الحالي لا يكفي لعكس كمية الصنف: ${item.name}`);
      const moves = sourceByItem.get(itemId) || [];
      if (!moves.length) throw new Error(`لا يمكن حذف الفاتورة بأمان؛ حركة الشراء الأصلية غير موجودة للصنف: ${item.name}`);
      const latestRowid = moves.reduce((max, m) => Math.max(max, m.rowid), 0);
      if (laterMovement.get(itemId, latestRowid, pid)) throw new Error(`لا يمكن حذف الفاتورة لأن للصنف حركات مخزون لاحقة؛ لا يمكن إعادة بناء متوسط التكلفة بأمان: ${item.name}`);
      const currentAvg = Number(item.avgCost ?? item.cost) || 0;
      const priorQty = before - qty;
      const priorValue = currentAvg * before - qty * (Number(line.cost || 0) / factor) * purchaseCostRatio;
      if (priorQty > 1e-9 && priorValue < -0.01) throw new Error(`تعذر عكس متوسط تكلفة الصنف بأمان: ${item.name}`);
      item.qty = Number(Math.max(0, priorQty).toFixed(4));
      item.avgCost = priorQty > 1e-9 ? Number((Math.max(0, priorValue) / priorQty).toFixed(4)) : Number(item.cost || 0);
      writeOnePayload('items', item);
      updatedItems.push(item);
    }

    sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(pid);
    sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(pid);
    sql.prepare("DELETE FROM supplier_payments WHERE json_extract(payload, '$.allocations[0].invoiceId') = ?").run(pid);
    sql.prepare("DELETE FROM supplier_payments WHERE json_extract(payload, '$.ref') = ?").run(pid);
    sql.prepare("DELETE FROM supplier_credits WHERE json_extract(payload, '$.purchaseId') = ?").run(pid);
    if (LINE_TABLES.purchases) sql.prepare(`DELETE FROM ${LINE_TABLES.purchases} WHERE purchase_id=?`).run(pid);
    sql.prepare("DELETE FROM purchases WHERE id=?").run(pid);

    const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
    if (stateRow) {
      try {
        const st = decode(stateRow.payload, stateRow.checksum);
        st.purchases = (st.purchases || []).filter(x => String(x.id) !== pid);
        if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== pid);
        if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== pid);
        if (st.supplierPayments) {
          st.supplierPayments = st.supplierPayments.filter(sp => !(sp.allocations?.[0]?.invoiceId === pid || String(sp.ref) === pid));
        }
        if (st.purchaseReturns) {
          st.purchaseReturns = st.purchaseReturns.filter(r => String(r.purchaseId) !== pid);
        }
        for (const upItem of updatedItems) {
          const sit = (st.items || []).find(a => String(a.id) === String(upItem.id));
          if (sit) sit.qty = upItem.qty;
        }
        const payload = encode(st), at = nowIso(), sum = checksum(payload);
        sql.prepare(`UPDATE app_state SET payload=?, updated_at=?, checksum=? WHERE id=1`).run(payload, at, sum);
      } catch (e) {}
    }
    addAudit({ auditLog: [] }, 'purchase_deleted', { purchaseId: pid, total: purchase.total, supplierId: purchase.supplierId });
    return { success: true, purchaseId: pid, updatedItems, stockMovements: [], cashMovement: null };
  })();

  const updatePurchase = purchase => sql.transaction(() => {
    ensureInitialized();
    if (!purchase || !purchase.id) throw new Error('بيانات فاتورة الشراء غير مكتملة');
    const pid = String(purchase.id);
    const row = sql.prepare("SELECT payload FROM purchases WHERE id=?").get(pid);
    if (!row) throw new Error('فاتورة الشراء غير موجودة');
    const oldPurchase = JSON.parse(row.payload);
    if (String(purchase.supplierId || oldPurchase.supplierId) !== String(oldPurchase.supplierId)) throw new Error('لا يمكن تغيير المورد في فاتورة محفوظة؛ أنشئ فاتورة صحيحة أو سوِّ حساب المورد أولاً');
    const allocatedPayment = sql.prepare("SELECT 1 AS ok FROM supplier_payments, json_each(supplier_payments.payload, '$.allocations') AS a WHERE json_extract(a.value, '$.invoiceId') = ? LIMIT 1").get(pid);
    if (allocatedPayment) throw new Error('لا يمكن تعديل فاتورة عليها دفعات مورد موزعة؛ راجع الدفعات أولاً');

    const retRow = sql.prepare("SELECT 1 AS ok FROM purchase_returns WHERE json_extract(payload, '$.purchaseId') = ? LIMIT 1").get(pid);
    if (retRow) throw new Error('لا يمكن تعديل فاتورة شراء مرتبط بها مرتجع مشتريات');

    const lineTotal = (purchase.items || []).reduce((sum, line) => sum + Number(line.qty) * Number(line.cost), 0);
    if (!Number.isFinite(lineTotal) || lineTotal <= 0) throw new Error('إجمالي الفاتورة غير صحيح');
    const discountData = calculateDiscount(lineTotal, purchase.discount, purchase.discountPercent, 'فاتورة الشراء');
    const calcDiscount = discountData.amount;
    const discountPercent = discountData.percent;
    const expectedTotal = Number((lineTotal - calcDiscount).toFixed(2));
    purchase.subtotal = Number(lineTotal.toFixed(2));
    purchase.discount = calcDiscount;
    purchase.discountPercent = discountPercent;
    purchase.total = expectedTotal;

    const pay = purchase.pay || oldPurchase.pay || 'نقدي';
    if (!['نقدي','آجل'].includes(pay)) throw new Error('طريقة دفع فاتورة الشراء غير صحيحة');
    let paid = Number(purchase.paid !== undefined ? purchase.paid : (pay === 'آجل' ? 0 : purchase.total));
    if (!Number.isFinite(paid) || paid < 0 || paid > expectedTotal) throw new Error('قيمة المدفوع غير صحيحة');
    purchase.paid = paid;

    const oldQtyMap = new Map(), oldValueMap = new Map(), newQtyMap = new Map(), newValueMap = new Map();
    const oldSubtotal = Number(oldPurchase.subtotal) > 0
      ? Number(oldPurchase.subtotal)
      : (oldPurchase.items || []).reduce((sum, l) => sum + Number(l.qty || 0) * Number(l.cost || 0), 0);
    const oldCostRatio = oldSubtotal > 0 ? Number(oldPurchase.total || oldSubtotal) / oldSubtotal : 1;
    const newCostRatio = lineTotal > 0 ? expectedTotal / lineTotal : 1;
    for (const l of oldPurchase.items || []) {
      const id = String(l.id), factor = Number(l.unitFactor) > 0 ? Number(l.unitFactor) : 1;
      const qty = Number(l.qty || 0) * factor, value = qty * (Number(l.cost || 0) / factor) * oldCostRatio;
      oldQtyMap.set(id, (oldQtyMap.get(id) || 0) + qty);
      oldValueMap.set(id, (oldValueMap.get(id) || 0) + value);
    }
    for (const l of purchase.items || []) {
      const id = String(l.id), irow = sql.prepare('SELECT payload FROM items WHERE id=?').get(id);
      const item = irow ? JSON.parse(irow.payload) : null;
      if (!item || item.archived) throw new Error(`الصنف غير متاح للشراء: ${l.name || id}`);
      const resolvedUnit = resolveItemUnit(item, l), factor = resolvedUnit.factor;
      const qty = Number(l.qty || 0) * factor, value = qty * (Number(l.cost || 0) / factor) * newCostRatio;
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(Number(l.cost)) || Number(l.cost) < 0 || !Number.isFinite(value) || value < 0) throw new Error('كميات أو تكاليف الأصناف المشتراة غير صحيحة');
      l.name = item.name; l.unit = resolvedUnit.name; l.unitFactor = factor;
      newQtyMap.set(id, (newQtyMap.get(id) || 0) + qty);
      newValueMap.set(id, (newValueMap.get(id) || 0) + value);
    }

    const allItemIds = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    const purchaseMovementRows = sql.prepare("SELECT rowid, payload FROM stock_movements WHERE json_extract(payload, '$.ref')=?").all(pid);
    const movementByItem = new Map();
    for (const m of purchaseMovementRows) {
      const data = JSON.parse(m.payload);
      if (data.itemId != null) {
        const key = String(data.itemId);
        if (!movementByItem.has(key)) movementByItem.set(key, []);
        movementByItem.get(key).push(m);
      }
    }
    // A moving average can only be reversed safely while no later stock event
    // has consumed or changed this item's cost basis. Refuse ambiguous history.
    const laterMovement = sql.prepare("SELECT 1 AS ok FROM stock_movements WHERE json_extract(payload, '$.itemId')=? AND rowid>? AND json_extract(payload, '$.ref')<>? LIMIT 1");
    for (const itemId of allItemIds) {
      const oldQty = oldQtyMap.get(itemId) || 0;
      const sourceMovements = movementByItem.get(itemId) || [];
      const sourceMovement = sourceMovements[0] || null;
      const latestSourceRowid = sourceMovements.reduce((max, m) => Math.max(max, m.rowid), 0);
      if (oldQty > 0 && !sourceMovement) throw new Error('لا يمكن تعديل فاتورة شراء قديمة بأمان؛ حركة الشراء الأصلية غير موجودة للصنف. استخدم تسوية مخزون موثقة بدلاً من تعديل الفاتورة');
      if (sourceMovement && laterMovement.get(itemId, latestSourceRowid, pid)) throw new Error('لا يمكن تعديل فاتورة الشراء لأن الصنف له حركات مخزون لاحقة؛ تعديلها قد يغيّر متوسط التكلفة التاريخي. اعكس الحركة أو سوِّ المخزون أولاً');
      if (!sourceMovement && oldQty === 0 && sql.prepare("SELECT 1 AS ok FROM stock_movements WHERE json_extract(payload, '$.itemId')=? LIMIT 1").get(itemId)) throw new Error('لا يمكن إضافة صنف إلى فاتورة قديمة وله حركات مخزون؛ لا يمكن تحديد متوسط تكلفته التاريخي بأمان');
    }

    for (const itemId of allItemIds) {
      const oldQty = oldQtyMap.get(itemId) || 0;
      const newQty = newQtyMap.get(itemId) || 0;
      const delta = newQty - oldQty;
      if (delta < 0) {
        const irow = getItem.get(itemId);
        const item = irow ? JSON.parse(irow.payload) : null;
        if (item && (Number(item.qty) || 0) + delta < 0) {
          throw new Error(`الرصيد المتاح لا يكفي لإنقاص كمية الصنف: ${item.name}`);
        }
      }
    }

    const updatedItems = [], stockMovements = [];
    for (const itemId of allItemIds) {
      const oldQty = oldQtyMap.get(itemId) || 0;
      const newQty = newQtyMap.get(itemId) || 0;
      const irow = getItem.get(itemId);
      const item = irow ? JSON.parse(irow.payload) : null;
      if (!item) throw new Error(`الصنف غير موجود أثناء تعديل فاتورة الشراء: ${itemId}`);
      const before = Number(item.qty) || 0;
      const currentAvg = Number(item.avgCost ?? item.cost) || 0;
      const priorQty = before - oldQty;
      if (priorQty < -1e-9) throw new Error(`رصيد الصنف أقل من كمية الفاتورة الأصلية: ${item.name}`);
      const priorValue = currentAvg * before - (oldValueMap.get(itemId) || 0);
      if (priorQty <= 1e-9 && Math.abs(priorValue) > 0.05) throw new Error(`تعذر عكس متوسط تكلفة الصنف بأمان: ${item.name}`);
      const priorAvg = priorQty > 1e-9 ? priorValue / priorQty : 0;
      if (priorAvg < -0.01 || !Number.isFinite(priorAvg)) throw new Error(`متوسط تكلفة سابق غير صالح للصنف: ${item.name}`);
      const afterQty = priorQty + newQty;
      const afterValue = priorQty * Math.max(0, priorAvg) + (newValueMap.get(itemId) || 0);
      item.qty = Number(afterQty.toFixed(4));
      if (afterQty > 1e-9) item.avgCost = Number((afterValue / afterQty).toFixed(4));
      else item.avgCost = Number(item.cost || 0);
      writeOnePayload('items', item);
      updatedItems.push(item);

      const existingMovements = movementByItem.get(itemId) || [];
      const existingMovement = existingMovements[0] || null;
      for (const duplicate of existingMovements.slice(1)) sql.prepare('DELETE FROM stock_movements WHERE rowid=?').run(duplicate.rowid);
      if (newQty <= 1e-9) {
        if (existingMovement) sql.prepare('DELETE FROM stock_movements WHERE rowid=?').run(existingMovement.rowid);
      } else {
        const movement = existingMovement
          ? { ...JSON.parse(existingMovement.payload), itemName: item.name, kind: 'شراء', qty: newQty, before: priorQty, after: afterQty, ref: pid }
          : { id: `SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, itemId: item.id, itemName: item.name, kind: 'شراء', qty: newQty, before: priorQty, after: afterQty, ref: pid, date: purchase.date || oldPurchase.date || nowIso() };
        if (existingMovement) sql.prepare('UPDATE stock_movements SET payload=?, business_date=? WHERE rowid=?').run(encode(movement), movement.date || nowIso(), existingMovement.rowid);
        else insertOperationalRecord('stockMovements', movement);
        stockMovements.push(movement);
      }
    }

    let cashMovement = null;
    const oldPaid = Number(oldPurchase.paid || 0);
    const newPaid = Number(purchase.paid || 0);
    const paidDelta = newPaid - oldPaid;
    if (paidDelta > 0.009) {
      cashMovement = {
        id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        direction: 'out',
        amount: Number(paidDelta.toFixed(2)),
        description: `فرق نقدي لتعديل فاتورة شراء ${pid}`,
        ref: pid,
        date: nowIso()
      };
      insertOperationalRecord('cashMovements', cashMovement);
    } else if (paidDelta < -0.009) {
      cashMovement = {
        id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        direction: 'in',
        amount: Number(Math.abs(paidDelta).toFixed(2)),
        description: `استرداد نقدي لتعديل فاتورة شراء ${pid}`,
        ref: pid,
        date: nowIso()
      };
      insertOperationalRecord('cashMovements', cashMovement);
    }

    sql.prepare("DELETE FROM purchase_lines WHERE purchase_id=?").run(pid);
    if (Array.isArray(purchase.items)) {
      purchase.items.forEach((line, lineNo) => lineStatements.purchases.run({
        id: lineId(pid, lineNo, line),
        parent: pid,
        lineNo,
        itemId: line?.id == null ? null : String(line.id),
        itemName: line?.name || null,
        qty: Number.isFinite(Number(line?.qty)) ? Number(line.qty) : null,
        unitValue: Number.isFinite(Number(line?.cost)) ? Number(line.cost) : null,
        payload: encode(line)
      }));
    }

    writeOnePayload('purchases', purchase);
    addAudit({ auditLog: [] }, 'purchase_updated', { purchaseId: pid, total: purchase.total, paid: purchase.paid });
    return { purchase, updatedItems, stockMovements, cashMovement };
  })();

  const createSupplierPayment = payment => sql.transaction(() => {
    assertOpenWorkday(payment?.date);
    ensureInitialized();
    const amount=Number(payment?.amount);
    if(!payment?.id||readOne('supplierPayments',payment.id))throw new Error('رقم الدفعة غير صالح أو مستخدم');
    const paymentSupplier = readOne('suppliers', payment.supplierId);
    if(!paymentSupplier || paymentSupplier.archived)throw new Error('المورد غير موجود أو مؤرشف');
    if(!Number.isFinite(amount)||amount<=0)throw new Error('قيمة الدفعة يجب أن تكون أكبر من صفر');
    let invoices=readParty('purchases',payment.supplierId).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    if(payment.invoiceId)invoices=invoices.filter(x=>String(x.id)===String(payment.invoiceId));
    const balances=invoices.map(invoice=>({invoice,raw:Number(invoice.total||0)-Number(invoice.returned||0)-Number(invoice.paid||0)}));
    let creditPool=balances.reduce((sum,x)=>sum+Math.max(0,-x.raw),0);const creditPoolInitial=creditPool;
    const creditAvailable=readParty('supplierCredits',payment.supplierId).reduce((sum,c)=>sum+Math.max(0,Number(c.amount||0)-Number(c.applied||0)),0);
    let remaining=amount;const allocations=[],updatedPurchases=[];let updatedSupplier=null;
    if(!payment.invoiceId){const sup=readOne('suppliers',payment.supplierId),open=openingRemaining(sup),take=Math.min(open,remaining);if(take>0.0001){sup.openingPaid=Number((Number(sup.openingPaid||0)+take).toFixed(2));writeOnePayload('suppliers',sup);updatedSupplier=sup;allocations.push({invoiceId:'OPENING',amount:take});remaining-=take;}}
    for(const row of balances){if(remaining<=0)break;let due=Math.max(0,row.raw);const creditUse=Math.min(due,creditPool);due-=creditUse;creditPool-=creditUse;const take=Math.min(due,remaining);if(take>0){row.invoice.paid=Number(row.invoice.paid||0)+take;writeOnePayload('purchases',row.invoice);updatedPurchases.push(row.invoice);allocations.push({invoiceId:row.invoice.id,amount:take});remaining-=take;}}
    if(remaining>0.009)throw new Error('قيمة الدفعة أكبر من إجمالي المديونية المستحقة للمورد بعد خصم أرصدة المرتجعات');
    payment.allocations=allocations;payment.creditApplied=Number(Math.min(creditAvailable,Math.max(0,creditPoolInitial-creditPool)).toFixed(2));payment.date=payment.date||nowIso();
    let creditToMark=payment.creditApplied;const updatedCredits=[];
    for(const credit of readParty('supplierCredits',payment.supplierId)){if(creditToMark<=0)break;const available=Math.max(0,Number(credit.amount||0)-Number(credit.applied||0)),take=Math.min(available,creditToMark);if(take>0){credit.applied=Number((Number(credit.applied||0)+take).toFixed(2));writeOnePayload('supplierCredits',credit);updatedCredits.push(credit);creditToMark-=take;}}
    insertOperationalRecord('supplierPayments',payment);
    const cashMovement={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'out',amount,description:'دفعة للمورد',ref:payment.id,date:payment.date};insertOperationalRecord('cashMovements',cashMovement);
    const auditEntry=addAudit({auditLog:[]},'supplier_payment',{supplierId:payment.supplierId,paymentId:payment.id,amount,allocations,creditApplied:payment.creditApplied||0});
    return {supplierPayment:payment,updatedPurchases,updatedSupplier,updatedCredits,cashMovement,auditEntry};
  })();

  const createSaleReturn = ret => sql.transaction(() => {
    assertOpenWorkday(ret?.date);
    const state = loadState(); if (!state) throw new Error('قاعدة البيانات غير مهيأة');
    const sale = state.sales.find(x => x.id === ret?.saleId); if (!sale) throw new Error('الفاتورة الأصلية غير موجودة');
    if (!ret.id || state.salesReturns.some(x => x.id === ret.id)) throw new Error('رقم المرتجع غير صالح أو مستخدم');
    if (!Array.isArray(ret.items) || !ret.items.length || !(Number(ret.total) > 0)) throw new Error('بيانات المرتجع غير مكتملة');
    // Match each return row to the exact sold unit/price line. Older callers
    // may omit unit, factor, or price when the item appears only once; infer
    // omitted fields only when that still identifies one unambiguous source.
    const baseUnitByItem = new Map((state.items || []).map(item => [String(item.id), String(item.baseUnit || 'قطعة')]));
    const sourceUnit = line => String(line.unit || baseUnitByItem.get(String(line.id)) || 'قطعة');
    const sourceKey = line => [String(line.id), sourceUnit(line),
      String(Number(line.unitFactor) > 0 ? Number(line.unitFactor) : 1),
      String(Number(line.price) || 0)].join('|');
    const sourceLines = new Map();
    const sourceByItem = new Map();
    for (const line of sale.items || []) {
      const key = sourceKey(line), existing = sourceLines.get(key);
      if (existing) existing.qty += Number(line.qty) || 0;
      else sourceLines.set(key, { ...line, unit: sourceUnit(line), key, qty: Number(line.qty) || 0 });
      const itemKey = String(line.id);
      if (!sourceByItem.has(itemKey)) sourceByItem.set(itemKey, new Set());
      sourceByItem.get(itemKey).add(key);
    }
    const resolveSourceKey = line => {
      let candidates = [...(sourceByItem.get(String(line.id)) || [])].map(key => sourceLines.get(key));
      if (line.unit !== undefined && line.unit !== null && String(line.unit).trim()) {
        const unit = String(line.unit).trim().toLowerCase();
        candidates = candidates.filter(source => String(source.unit || 'قطعة').trim().toLowerCase() === unit);
      }
      if (line.unitFactor !== undefined && line.unitFactor !== null && line.unitFactor !== '') {
        const factor = Number(line.unitFactor);
        candidates = candidates.filter(source => Math.abs((Number(source.unitFactor) > 0 ? Number(source.unitFactor) : 1) - factor) <= 1e-9);
      }
      if (line.price !== undefined && line.price !== null && line.price !== '') {
        const price = Number(line.price);
        candidates = candidates.filter(source => Number.isFinite(price) && Math.abs((Number(source.price) || 0) - price) <= 1e-9);
      }
      if (candidates.length === 1) return candidates[0].key;
      if (!candidates.length) throw new Error('الصنف أو وحدة القياس أو السعر غير موجود في الفاتورة الأصلية');
      throw new Error('يوجد أكثر من سطر مطابق للصنف في الفاتورة الأصلية؛ حدد الوحدة ومعامل التحويل والسعر');
    };
    const returnedBySource = new Map();
    for (const previous of state.salesReturns.filter(r => String(r.saleId) === String(sale.id))) {
      for (const line of previous.items || []) {
        const key = resolveSourceKey(line);
        returnedBySource.set(key, (returnedBySource.get(key) || 0) + Number(line.qty || 0));
      }
    }
    const returnQuantities = new Map();
    for (const line of ret.items) {
      const key = resolveSourceKey(line), source = sourceLines.get(key), qty = Number(line.qty);
      if (!Number.isFinite(qty) || qty <= 0) throw new Error('كميات المرتجع يجب أن تكون أرقاماً أكبر من صفر');
      if ((returnedBySource.get(key) || 0) + qty > source.qty + 1e-9) {
        throw new Error(`كمية المرتجع تتجاوز المتبقي من سطر الفاتورة: ${source.name || line.id}`);
      }
      returnedBySource.set(key, (returnedBySource.get(key) || 0) + qty);
      const factor = Number(source.unitFactor) > 0 ? Number(source.unitFactor) : 1;
      const baseQty = qty * factor;
      returnQuantities.set(String(source.id), (returnQuantities.get(String(source.id)) || 0) + baseQty);
      Object.assign(line, { name: source.name, price: Number(source.price), cost: Number(source.cost) || 0,
        unit: source.unit || 'قطعة', unitFactor: factor });
    }
    const returnTotal = ret.items.reduce((sum, line) => sum + Number(line.qty) * Number(line.price), 0);
    let discountRatio = 1;
    if (Number(sale.subtotal) > 0 && Number(sale.discount) > 0) {
      discountRatio = Number(sale.total) / Number(sale.subtotal);
    }
    const effectiveReturnTotal = Number((returnTotal * discountRatio).toFixed(2));
    if (!Number.isFinite(effectiveReturnTotal) || Math.abs(effectiveReturnTotal - Number(ret.total)) > 0.05) {
      if (Math.abs(returnTotal - Number(ret.total)) > 0.01) {
        throw new Error('قيمة المرتجع غير مطابقة لسعر الصنف في الفاتورة الأصلية');
      }
    }
    ret.total = Number(effectiveReturnTotal.toFixed(2));
    if (!(ret.total > 0)) throw new Error('قيمة المرتجع غير صحيحة');
    for (const [itemId, baseQty] of returnQuantities) {
      const item = state.items.find(x => String(x.id) === itemId);
      if (!item) throw new Error(`الصنف غير موجود بالمخزون: ${itemId}`);
      const before = Number(item.qty) || 0; item.qty = before + baseQty; writeOnePayload('items', item);
      const movement = { id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, itemId:item.id, itemName:item.name,
        kind:'مرتجع بيع', qty:baseQty, before, after:item.qty, ref:ret.id, date:ret.date || nowIso() };
      state.stockMovements ||= []; state.stockMovements.push(movement); insertOperationalRecord('stockMovements', movement);
    }
    const netInvoiceAfter = Math.max(0, Number(sale.total || 0) - (Number(sale.returned || 0) + Number(ret.total)));
    // sale.paid is reduced when every refund is committed. Subtracting historical
    // refund movements again double-counts earlier refunds on repeated returns.
    const netPaidSoFar = Number(sale.paid || 0);
    const eligibleRefund = Math.max(0, netPaidSoFar - netInvoiceAfter);
    const refund = Math.min(Number(ret.total), eligibleRefund);
    sale.returned = Number(sale.returned||0) + Number(ret.total);
    ret.refundAmount = Number(refund.toFixed(2));
    // If the invoice was funded by a customer advance, restore that portion
    // to the same advance record before issuing any cash/card refund.
    let creditToRestore=refund;
    const updatedCustomerCredits=[];
    for (const credit of readParty('customerCredits',sale.customer)) {
      if (creditToRestore<=0.009) break;
      for (const application of (credit.applications||[]).filter(a=>String(a.saleId)===String(sale.id))) {
        const active=Math.max(0,Number(application.amount||0)-Number(application.restored||0));
        const take=Math.min(active,creditToRestore);
        if (take>0) {
          application.restored=Number((Number(application.restored||0)+take).toFixed(2));
          credit.applied=Number(Math.max(0,Number(credit.applied||0)-take).toFixed(2));
          creditToRestore-=take;
        }
      }
      if ((credit.applications||[]).some(a=>String(a.saleId)===String(sale.id))) {
        writeOnePayload('customerCredits',credit); updatedCustomerCredits.push(credit);
      }
    }
    ret.creditRestored=Number((refund-creditToRestore).toFixed(2));
    ret.cashRefundAmount=Number(creditToRestore.toFixed(2));
    if (refund > 0) sale.paid = Number((Number(sale.paid || 0) - refund).toFixed(2));
    writeOnePayload('sales', sale);
    state.salesReturns.push(ret); insertOperationalRecord('salesReturns', ret);
    const cashRefund=Number(ret.cashRefundAmount||0);
    if (cashRefund > 0 && sale.pay === 'فيزا') {
      const movement={id:`CARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'out',amount:cashRefund,description:'رد فيزا مرتجع بيع',ref:sale.id,returnId:ret.id,date:ret.date||nowIso()};
      state.cardTransactions.push(movement); insertOperationalRecord('cardTransactions', movement);
    } else if (cashRefund > 0) {
      const movement={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'out',amount:cashRefund,description:'رد قيمة مرتجع بيع',ref:sale.id,returnId:ret.id,date:ret.date||nowIso()};
      state.cashMovements.push(movement); insertOperationalRecord('cashMovements', movement);
    }
    addAudit(state, 'sale_return', { saleId:sale.id, returnId:ret.id, total:ret.total, refund });
    storeSnapshot(state);
    return state;
  })();

  const deleteSale = saleId => sql.transaction(() => {
    ensureInitialized();
    const sid = String(saleId);
    let row = sql.prepare("SELECT payload FROM sales WHERE id=?").get(sid);
    let sale;
    if (!row) {
      const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
      if (stateRow) {
        const st = decode(stateRow.payload, stateRow.checksum);
        const idx = (st.sales || []).findIndex(x => String(x.id) === sid);
        if (idx >= 0) {
          sale = st.sales[idx];
          st.sales.splice(idx, 1);
          const updatedItems = [];
          for (const line of sale.items || []) {
            if (!line.id || String(line.id).startsWith('SRV-')) continue;
            const irow = sql.prepare('SELECT payload FROM items WHERE id=?').get(String(line.id));
            if (irow) {
              const it = JSON.parse(irow.payload);
              const factor = Number(line.unitFactor) > 0 ? Number(line.unitFactor) : 1;
              const qty = (Number(line.qty) || 0) * factor;
              it.qty = (Number(it.qty) || 0) + qty;
              writeOnePayload('items', it);
              updatedItems.push(it);
              const stIt = (st.items || []).find(a => String(a.id) === String(it.id));
              if (stIt) stIt.qty = it.qty;
            }
          }
          sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
          sql.prepare("DELETE FROM card_transactions WHERE json_extract(payload, '$.ref') = ?").run(sid);
          sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
          if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== sid);
          if (st.cardTransactions) st.cardTransactions = st.cardTransactions.filter(c => String(c.ref) !== sid);
          if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== sid);
          saveLegacyEnvelope(st);
          addAudit({ auditLog: [] }, 'sale_deleted', { saleId: sid, total: sale.total, customer: sale.customer });
          return { success: true, saleId: sid, updatedItems, stockMovements: [], cashMovement: null, cardTransaction: null };
        }
      }
      sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
      sql.prepare("DELETE FROM card_transactions WHERE json_extract(payload, '$.ref') = ?").run(sid);
      sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
      if (stateRow) {
        try {
          const st = decode(stateRow.payload, stateRow.checksum);
          if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== sid);
          if (st.cardTransactions) st.cardTransactions = st.cardTransactions.filter(c => String(c.ref) !== sid);
          if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== sid);
          saveLegacyEnvelope(st);
        } catch (e) {}
      }
      return { success: true, saleId: sid, updatedItems: [], stockMovements: [], cashMovement: null, cardTransaction: null };
    }
    sale = JSON.parse(row.payload);

    const retRow = sql.prepare("SELECT 1 AS ok FROM sales_returns WHERE json_extract(payload, '$.saleId') = ? LIMIT 1").get(sid);
    if (retRow) throw new Error('لا يمكن حذف فاتورة بيع مرتبط بها مرتجع مبيعات. احذف المرتجع أولاً');

    const custPayRow = sql.prepare("SELECT 1 AS ok FROM customer_payments, json_each(customer_payments.payload, '$.allocations') AS a WHERE json_extract(a.value, '$.invoiceId')=? LIMIT 1").get(sid);
    if (custPayRow) throw new Error('لا يمكن حذف فاتورة بيع مسجل عليها تحصيلات لاحقة. احذف التحصيلات أولاً');
    const advanceUseRow = sql.prepare("SELECT 1 AS ok FROM customer_credits, json_each(customer_credits.payload, '$.applications') AS a WHERE json_extract(a.value, '$.saleId')=? LIMIT 1").get(sid);
    if (advanceUseRow) throw new Error('لا يمكن حذف فاتورة استخدمت رصيدًا مقدمًا للعميل؛ عالج الرصيد أو المرتجع أولاً');

    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    const updatedItems = [];
    for (const line of sale.items || []) {
      const irow = getItem.get(String(line.id));
      const item = irow ? JSON.parse(irow.payload) : null;
      if (!item) continue;
      const factor = Number(line.unitFactor) > 0 ? Number(line.unitFactor) : 1;
      const qty = (Number(line.qty) || 0) * factor;
      const before = Number(item.qty) || 0;
      item.qty = before + qty;
      writeOnePayload('items', item);
      updatedItems.push(item);
    }

    sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
    sql.prepare("DELETE FROM card_transactions WHERE json_extract(payload, '$.ref') = ?").run(sid);
    sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(sid);
    if (LINE_TABLES.sales) sql.prepare(`DELETE FROM ${LINE_TABLES.sales} WHERE sale_id=?`).run(sid);
    sql.prepare("DELETE FROM sales WHERE id=?").run(sid);

    const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
    if (stateRow) {
      try {
        const st = decode(stateRow.payload, stateRow.checksum);
        st.sales = (st.sales || []).filter(x => String(x.id) !== sid);
        if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== sid);
        if (st.cardTransactions) st.cardTransactions = st.cardTransactions.filter(c => String(c.ref) !== sid);
        if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== sid);
        const payload = encode(st), at = nowIso(), sum = checksum(payload);
        sql.prepare(`UPDATE app_state SET payload=?, updated_at=?, checksum=? WHERE id=1`).run(payload, at, sum);
      } catch (e) {}
    }
    addAudit({ auditLog: [] }, 'sale_deleted', { saleId: sid, total: sale.total, customer: sale.customer });
    return { success: true, saleId: sid, updatedItems, stockMovements: [], cashMovement: null, cardTransaction: null };
  })();

  // Void (cancel) a sale instead of deleting it. The invoice number is kept in
  // voided_sales with a full snapshot, the reason and who cancelled it, so the
  // number is never reused and the trail is preserved. The sale leaves `sales`
  // and `sale_lines`, so every report/balance that reads sales ignores it with
  // no extra filtering. Stock is restored; cash/card/stock movements linked to
  // the invoice are removed from the live ledgers and kept inside the snapshot.
  const voidSale = params => sql.transaction(() => {
    ensureInitialized();
    const sid = String(params?.id ?? params?.saleId ?? '');
    const by = String(params?.user || '').trim();
    if (!sid) throw new Error('رقم الفاتورة مطلوب');
    const row = sql.prepare('SELECT payload FROM sales WHERE id=?').get(sid);
    if (!row) throw new Error('فاتورة البيع غير موجودة أو ملغاة بالفعل');
    const sale = JSON.parse(row.payload);
    if (sale.maintId) throw new Error('هذه فاتورة صيانة؛ عدّلها من شاشة الصيانة');
    const saleDay = new Date(sale.date);
    if (!Number.isFinite(saleDay.getTime()) || localDateKey(saleDay) !== localDateKey(new Date()))
      throw new Error('لا يمكن إلغاء فاتورة من يوم سابق. استخدم المرتجع.');
    if (sql.prepare("SELECT 1 AS ok FROM sales_returns WHERE json_extract(payload, '$.saleId') = ? LIMIT 1").get(sid))
      throw new Error('لا يمكن إلغاء فاتورة مرتبط بها مرتجع مبيعات');
    if (sql.prepare("SELECT 1 AS ok FROM customer_payments, json_each(customer_payments.payload, '$.allocations') AS a WHERE json_extract(a.value, '$.invoiceId')=? LIMIT 1").get(sid))
      throw new Error('لا يمكن إلغاء فاتورة مسجل عليها تحصيلات');
    if (sql.prepare("SELECT 1 AS ok FROM customer_credits, json_each(customer_credits.payload, '$.applications') AS a WHERE json_extract(a.value, '$.saleId')=? LIMIT 1").get(sid))
      throw new Error('لا يمكن إلغاء فاتورة استخدمت رصيدًا مقدمًا للعميل');

    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    const updatedItems = [];
    for (const line of sale.items || []) {
      if (!line.id || String(line.id).startsWith('SRV-')) continue;
      const irow = getItem.get(String(line.id));
      if (!irow) continue;
      const item = JSON.parse(irow.payload);
      const factor = Number(line.unitFactor) > 0 ? Number(line.unitFactor) : 1;
      item.qty = (Number(item.qty) || 0) + (Number(line.qty) || 0) * factor;
      writeOnePayload('items', item);
      updatedItems.push(item);
    }
    const grab = table => sql.prepare(`SELECT payload FROM ${table} WHERE json_extract(payload, '$.ref') = ?`).all(sid).map(r => JSON.parse(r.payload));
    const removed = { cashMovements: grab('cash_movements'), cardTransactions: grab('card_transactions'), stockMovements: grab('stock_movements') };
    for (const t of ['cash_movements', 'card_transactions', 'stock_movements'])
      sql.prepare(`DELETE FROM ${t} WHERE json_extract(payload, '$.ref') = ?`).run(sid);
    if (LINE_TABLES.sales) sql.prepare(`DELETE FROM ${LINE_TABLES.sales} WHERE sale_id=?`).run(sid);
    sql.prepare('DELETE FROM sales WHERE id=?').run(sid);

    const voided = { ...sale, voidedAt: nowIso(), voidedBy: by, voidReason: String(params?.reason || '').trim(), removed };
    insertOperationalRecord('voidedSales', voided);
    addAudit({ auditLog: [] }, 'sale_voided', {
      saleId: sid, total: sale.total, customer: sale.customer, user: by,
      items: (sale.items || []).map(l => ({ id: l.id, name: l.name, qty: l.qty, price: l.price }))
    });
    return { success: true, saleId: sid, voided, updatedItems };
  })();

  // Items: never used in a sale/purchase/return/maintenance job and zero stock
  // -> really delete. Otherwise archive (keeps history); the result reports the
  // remaining stock so the UI can warn before archiving.
  const removeOrArchiveItem = id => sql.transaction(() => {
    ensureInitialized();
    const iid = String(id || '');
    const row = sql.prepare('SELECT payload FROM items WHERE id=?').get(iid);
    if (!row) throw new Error('الصنف غير موجود');
    const item = JSON.parse(row.payload);
    const used = [
      'SELECT 1 FROM sale_lines WHERE item_id=? LIMIT 1',
      'SELECT 1 FROM purchase_lines WHERE item_id=? LIMIT 1',
      'SELECT 1 FROM sales_return_lines WHERE item_id=? LIMIT 1',
      'SELECT 1 FROM purchase_return_lines WHERE item_id=? LIMIT 1',
      'SELECT 1 FROM maintenance_parts WHERE item_id=? LIMIT 1',
      "SELECT 1 FROM stock_movements WHERE json_extract(payload, '$.itemId') = ? LIMIT 1",
      "SELECT 1 FROM voided_sales, json_each(voided_sales.payload, '$.items') AS j WHERE json_extract(j.value, '$.id') = ? LIMIT 1",
      "SELECT 1 FROM quotations, json_each(quotations.payload, '$.items') AS j WHERE json_extract(j.value, '$.id') = ? LIMIT 1",
      "SELECT 1 FROM held_sales, json_each(held_sales.payload, '$.items') AS j WHERE json_extract(j.value, '$.id') = ? LIMIT 1"
    ].some(q => sql.prepare(q).get(iid));
    const qty = Number(item.qty) || 0;
    if (!used && qty === 0) {
      sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.itemId') = ?").run(iid);
      sql.prepare('DELETE FROM items WHERE id=?').run(iid);
      addAudit({ auditLog: [] }, 'item_deleted', { id: iid, name: item.name });
      return { action: 'deleted', id: iid };
    }
    item.archived = true; item.archivedAt = nowIso();
    writeOnePayload('items', item);
    addAudit({ auditLog: [] }, 'item_archived', { id: iid, name: item.name, qty });
    return { action: 'archived', id: iid, qty, used };
  })();

  const updateSale = sale => sql.transaction(() => {
    ensureInitialized();
    if (!sale || !sale.id) throw new Error('بيانات فاتورة البيع غير مكتملة');
    const sid = String(sale.id);
    const row = sql.prepare("SELECT payload FROM sales WHERE id=?").get(sid);
    if (!row) throw new Error('فاتورة البيع غير موجودة');
    const oldSale = JSON.parse(row.payload);
    if (normName(sale.customer) !== normName(oldSale.customer) && sale.customer && findCustomerRecord(sale.customer)?.archived) {
      throw new Error('العميل مؤرشف؛ أعد تفعيله قبل نقل الفاتورة إليه');
    }
    const allocatedPayment = sql.prepare("SELECT 1 AS ok FROM customer_payments, json_each(customer_payments.payload, '$.allocations') AS a WHERE json_extract(a.value, '$.invoiceId') = ? LIMIT 1").get(sid);
    if (allocatedPayment) throw new Error('لا يمكن تعديل فاتورة عليها تحصيلات عميل موزعة؛ راجع التحصيلات أولاً');
    const advanceUse = sql.prepare("SELECT 1 AS ok FROM customer_credits, json_each(customer_credits.payload, '$.applications') AS a WHERE json_extract(a.value, '$.saleId')=? LIMIT 1").get(sid);
    if (advanceUse) throw new Error('لا يمكن تعديل فاتورة استخدمت رصيدًا مقدمًا للعميل');

    const retRow = sql.prepare("SELECT 1 AS ok FROM sales_returns WHERE json_extract(payload, '$.saleId') = ? LIMIT 1").get(sid);
    if (retRow) throw new Error('لا يمكن تعديل فاتورة بيع مرتبط بها مرتجع مبيعات');

    const subtotal = (sale.items || []).reduce((sum, line) => sum + Number(line.qty) * Number(line.price), 0);
    if (!Number.isFinite(subtotal) || subtotal <= 0) throw new Error('إجمالي الفاتورة غير صحيح');
    const discountData = calculateDiscount(subtotal, sale.discount, sale.discountPercent, 'فاتورة البيع');
    const calcDiscount = discountData.amount;
    const discountPercent = discountData.percent;
    sale.subtotal = Number(subtotal.toFixed(2));
    sale.discount = calcDiscount;
    sale.discountPercent = discountPercent;
    sale.total = Number((subtotal - calcDiscount).toFixed(2));

    const pay = sale.pay || oldSale.pay || 'نقدي';
    if (!['نقدي','فيزا','آجل'].includes(pay)) throw new Error('طريقة دفع فاتورة البيع غير صحيحة');
    sale.pay = pay;
    if (pay === 'آجل') {
      sale.paid = 0;
      const cust = String(sale.customer || '').trim();
      if (!cust || cust === 'عميل نقدي' || cust === 'نقدي') {
        throw new Error('يجب تحديد اسم العميل عند البيع الآجل');
      }
    } else {
      sale.paid = sale.total;
    }

    const oldQtyMap = new Map();
    for (const l of oldSale.items || []) {
      const factor = Number(l.unitFactor) > 0 ? Number(l.unitFactor) : 1;
      oldQtyMap.set(String(l.id), (oldQtyMap.get(String(l.id)) || 0) + Number(l.qty || 0) * factor);
    }

    if (!Array.isArray(sale.items) || !sale.items.length) throw new Error('يجب أن تحتوي الفاتورة على صنف واحد على الأقل');
    const newQtyMap = new Map();
    const getItem = sql.prepare('SELECT payload FROM items WHERE id=?');
    for (const l of sale.items) {
      const qty = Number(l.qty), price = Number(l.price);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
        throw new Error('كميات وأسعار الأصناف في الفاتورة غير صحيحة');
      }
      const irow = getItem.get(String(l.id));
      const item = irow ? JSON.parse(irow.payload) : null;
      if (!item || item.archived) throw new Error(`الصنف غير متاح للبيع: ${l.name || l.id}`);
      const resolvedUnit = resolveItemUnit(item, l), factor = resolvedUnit.factor;
      l.name = item.name;
      l.unit = resolvedUnit.name;
      l.unitFactor = factor;
      // Match createSale: store the historical average cost in the selected unit.
      l.cost = (Number(item.avgCost ?? item.cost) || 0) * factor;
      const baseQty = qty * factor;
      newQtyMap.set(String(l.id), (newQtyMap.get(String(l.id)) || 0) + baseQty);
    }

    const allItemIds = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
    for (const itemId of allItemIds) {
      const oldQty = oldQtyMap.get(itemId) || 0;
      const newQty = newQtyMap.get(itemId) || 0;
      const soldDelta = newQty - oldQty;
      if (soldDelta > 0) {
        const irow = getItem.get(itemId);
        const item = irow ? JSON.parse(irow.payload) : null;
        if (!item || (!allowNegativeStock() && (Number(item.qty) || 0) < soldDelta)) {
          throw new Error(`الكمية غير كافية للصنف: ${item?.name || itemId}`);
        }
      }
    }

    const updatedItems = [], stockMovements = [];
    for (const itemId of allItemIds) {
      const oldQty = oldQtyMap.get(itemId) || 0;
      const newQty = newQtyMap.get(itemId) || 0;
      const soldDelta = newQty - oldQty;
      if (soldDelta !== 0) {
        const irow = getItem.get(itemId);
        const item = irow ? JSON.parse(irow.payload) : null;
        if (item) {
          const before = Number(item.qty) || 0;
          item.qty = before - soldDelta;
          writeOnePayload('items', item);
          updatedItems.push(item);
          const movement = {
            id: `SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
            itemId: item.id,
            itemName: item.name,
            kind: 'تعديل بيع',
            qty: -soldDelta,
            before,
            after: item.qty,
            ref: sid,
            date: nowIso()
          };
          insertOperationalRecord('stockMovements', movement);
          stockMovements.push(movement);
        }
      }
    }

    let cashMovement = null, cardTransaction = null;
    const oldPaid = Number(oldSale.paid || 0);
    const newPaid = Number(sale.paid || 0);

    if (oldSale.pay === 'نقدي' && sale.pay === 'نقدي') {
      const diff = newPaid - oldPaid;
      if (diff > 0.009) {
        cashMovement = { id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'in', amount: Number(diff.toFixed(2)), description: `فرق نقدية لتعديل بيع ${sid}`, ref: sid, date: nowIso() };
        insertOperationalRecord('cashMovements', cashMovement);
      } else if (diff < -0.009) {
        cashMovement = { id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'out', amount: Number(Math.abs(diff).toFixed(2)), description: `استرداد نقدية لتعديل بيع ${sid}`, ref: sid, date: nowIso() };
        insertOperationalRecord('cashMovements', cashMovement);
      }
    } else if (oldSale.pay === 'فيزا' && sale.pay === 'فيزا') {
      const diff = newPaid - oldPaid;
      if (diff !== 0) {
        cardTransaction = { id: `CARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: diff > 0 ? 'in' : 'out', amount: Number(Math.abs(diff).toFixed(2)), description: `تعديل بيع فيزا ${sid}`, ref: sid, date: nowIso() };
        insertOperationalRecord('cardTransactions', cardTransaction);
      }
    } else {
      if (oldPaid > 0 && oldSale.pay === 'نقدي') {
        insertOperationalRecord('cashMovements', { id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'out', amount: oldPaid, description: `إلغاء نقدية تغيير طريقة دفع بيع ${sid}`, ref: sid, date: nowIso() });
      } else if (oldPaid > 0 && oldSale.pay === 'فيزا') {
        insertOperationalRecord('cardTransactions', { id: `CARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'out', amount: oldPaid, description: `إلغاء فيزا تغيير طريقة دفع بيع ${sid}`, ref: sid, date: nowIso() });
      }
      if (newPaid > 0 && sale.pay === 'نقدي') {
        cashMovement = { id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'in', amount: newPaid, description: `تحصيل نقدية تعديل بيع ${sid}`, ref: sid, date: nowIso() };
        insertOperationalRecord('cashMovements', cashMovement);
      } else if (newPaid > 0 && sale.pay === 'فيزا') {
        cardTransaction = { id: `CARD-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'in', amount: newPaid, description: `تحصيل فيزا تعديل بيع ${sid}`, ref: sid, date: nowIso() };
        insertOperationalRecord('cardTransactions', cardTransaction);
      }
    }

    sql.prepare("DELETE FROM sale_lines WHERE sale_id=?").run(sid);
    if (Array.isArray(sale.items)) {
      sale.items.forEach((line, lineNo) => lineStatements.sales.run({
        id: lineId(sid, lineNo, line),
        parent: sid,
        lineNo,
        itemId: line?.id == null ? null : String(line.id),
        itemName: line?.name || null,
        qty: Number.isFinite(Number(line?.qty)) ? Number(line.qty) : null,
        unitValue: Number.isFinite(Number(line?.price)) ? Number(line.price) : null,
        unitCost: Number.isFinite(Number(line?.cost)) ? Number(line.cost) : null,
        payload: encode(line)
      }));
    }

    writeOnePayload('sales', sale);
    addAudit({ auditLog: [] }, 'sale_updated', { saleId: sid, total: sale.total, paid: sale.paid });
    return { sale, updatedItems, stockMovements, cashMovement, cardTransaction };
  })();

  const getDetailedProfitReport = (params = {}) => {
    ensureInitialized();
    let fromDate = params.from || '';
    let toDate = params.to || '';
    const period = params.period || 'all';
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    if (period === 'today') {
      fromDate = todayStr;
      toDate = todayStr;
    } else if (period === 'month') {
      fromDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
      toDate = todayStr;
    } else if (period === 'year') {
      fromDate = `${now.getFullYear()}-01-01`;
      toDate = todayStr;
    }

    // Narrow the rows in SQL before parsing JSON. The window is widened by one
    // day on each side (local-vs-UTC shift is at most 14h) and non-ISO dates are
    // always kept, so this is only a superset pre-filter: the exact inRange()
    // check below still decides, and results are identical to a full scan.
    const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const shiftDay = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const dateWhere = [], dateParams = [];
    if (isDay(fromDate)) { dateWhere.push('business_date >= ?'); dateParams.push(shiftDay(fromDate, -1)); }
    if (isDay(toDate)) { dateWhere.push('business_date < ?'); dateParams.push(shiftDay(toDate, 2)); }
    const dateClause = dateWhere.length
      ? ` AND (business_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' OR (${dateWhere.join(' AND ')}))`
      : '';
    const salesRows = sql.prepare(`SELECT payload FROM sales WHERE 1=1${dateClause}`).all(...dateParams).map(r => JSON.parse(r.payload));
    const returnsRows = sql.prepare(`SELECT payload FROM sales_returns WHERE 1=1${dateClause}`).all(...dateParams).map(r => JSON.parse(r.payload));
    const expensesRows = sql.prepare(`SELECT payload FROM expenses WHERE status IS NOT 'void' AND status IS NOT 'voided'${dateClause}`).all(...dateParams).map(r => JSON.parse(r.payload));

    const inRange = dateStr => {
      if (!dateStr) return false;
      let d = '';
      try {
        const parsed = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr)) ? new Date(`${dateStr}T12:00:00`) : new Date(dateStr);
        d = Number.isFinite(parsed.getTime()) ? localDateKey(parsed) : String(dateStr).slice(0, 10);
      } catch {
        d = String(dateStr).slice(0, 10);
      }
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      return true;
    };

    const filteredSales = salesRows.filter(s => inRange(s.date));
    const filteredReturns = returnsRows.filter(r => inRange(r.date));
    const filteredExpenses = expensesRows.filter(e => inRange(e.date));

    const itemRows = sql.prepare('SELECT id, payload FROM items').all();
    const itemCostMap = new Map();
    itemRows.forEach(r => {
      const it = JSON.parse(r.payload);
      itemCostMap.set(String(it.id), Number(it.avgCost ?? it.cost) || 0);
    });

    const lines = [];
    let totalRevenue = 0;
    let totalCost = 0;
    // A line whose unit cost is not > 0 has no known cost (never entered / never
    // purchased). Its profit is not a real number, so the report flags it instead
    // of silently presenting revenue-as-profit.
    let unknownCostLines = 0, unknownCostRevenue = 0;
    const unknownCostItems = new Set();
    const saleById = new Map(filteredSales.map(s => [String(s.id), s]));
    const returnSaleCache = new Map();
    const getReturnSale = saleId => {
      const key = String(saleId || '');
      if (!key) return null;
      if (saleById.has(key)) return saleById.get(key);
      if (!returnSaleCache.has(key)) {
        const row = sql.prepare('SELECT payload FROM sales WHERE id=?').get(key);
        returnSaleCache.set(key, row ? JSON.parse(row.payload) : null);
      }
      return returnSaleCache.get(key);
    };

    for (const sale of filteredSales) {
      const subtotal = (sale.items || []).reduce((sum, line) => sum + Number(line.qty || 0) * Number(line.price || 0), 0);
      const revenueRatio = subtotal > 0 ? Number(sale.total || 0) / subtotal : 1;
      for (const line of sale.items || []) {
        const qty = Number(line.qty) || 0;
        const price = Number(line.price) || 0;
        const cost = Number(line.cost !== undefined ? line.cost : (itemCostMap.get(String(line.id)) || 0));
        const lineRevenue = Number((qty * price * revenueRatio).toFixed(2));
        const lineCost = Number((qty * cost).toFixed(2));
        const profit = Number((lineRevenue - lineCost).toFixed(2));
        const costUnknown = !(cost > 0);
        if (costUnknown) { unknownCostLines += 1; unknownCostRevenue += lineRevenue; unknownCostItems.add(String(line.name || line.id || '')); }

        totalRevenue += lineRevenue;
        totalCost += lineCost;

        lines.push({
          saleId: sale.id,
          date: sale.date,
          customer: sale.customer || 'عميل نقدي',
          itemId: line.id,
          itemName: line.name || '',
          qty,
          unitPrice: price,
          lineRevenue,
          unitCost: cost,
          lineCost,
          profit,
          costUnknown
        });
      }
    }

    let returnedRevenue = 0;
    let returnedCost = 0;
    for (const ret of filteredReturns) {
      const sourceSale = getReturnSale(ret.saleId);
      const sourceSubtotal = (sourceSale?.items || []).reduce((sum, line) => sum + Number(line.qty || 0) * Number(line.price || 0), 0);
      const returnRatio = sourceSale && sourceSubtotal > 0 ? Number(sourceSale.total || 0) / sourceSubtotal : 1;
      for (const line of ret.items || []) {
        const qty = Number(line.qty) || 0;
        const price = Number(line.price) || 0;
        const cost = Number(line.cost !== undefined ? line.cost : (itemCostMap.get(String(line.id)) || 0));
        returnedRevenue += qty * price * returnRatio;
        returnedCost += qty * cost;
      }
    }

    const netSales = Number((totalRevenue - returnedRevenue).toFixed(2));
    const netCost = Number((totalCost - returnedCost).toFixed(2));
    const grossProfit = Number((netSales - netCost).toFixed(2));
    const totalExpenses = Number(filteredExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0).toFixed(2));
    const netProfit = Number((grossProfit - totalExpenses).toFixed(2));

    return {
      period,
      fromDate,
      toDate,
      lines,
      totalSalesCount: filteredSales.length,
      grossSales: totalRevenue,
      returnedSales: returnedRevenue,
      netSales,
      cogs: netCost,
      grossProfit,
      totalExpenses,
      netProfit,
      profitComplete: unknownCostLines === 0,
      unknownCostLines,
      unknownCostRevenue: Number(unknownCostRevenue.toFixed(2)),
      unknownCostItems: [...unknownCostItems].filter(Boolean).slice(0, 50)
    };
  };
  // ---- Held invoices (no accounting effect) ----
  const MAX_HELD_SALES = 50;
  const listHeldSales = () => sql.prepare('SELECT payload FROM held_sales ORDER BY created_at DESC').all().map(r => JSON.parse(r.payload));
  const saveHeldSale = held => sql.transaction(() => {
    const id = String(held?.id || '').trim();
    if (!id) throw new Error('رقم الفاتورة المعلقة مطلوب');
    if (!Array.isArray(held.items) || !held.items.length) throw new Error('لا يمكن تعليق فاتورة بدون أصناف');
    if (!sql.prepare('SELECT 1 AS ok FROM held_sales WHERE id=?').get(id) && sql.prepare('SELECT COUNT(*) AS n FROM held_sales').get().n >= MAX_HELD_SALES) {
      throw new Error('وصلت للحد الأقصى من الفواتير المعلقة (' + MAX_HELD_SALES + ')، استكمل أو ألغِ بعضها أولًا');
    }
    const items = held.items.map(line => {
      const qty = Number(line?.qty), price = Number(line?.price);
      if (!line?.id || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) throw new Error('بيانات أصناف الفاتورة المعلقة غير صحيحة');
      const factor = Number(line.unitFactor) > 0 ? Number(line.unitFactor) : 1;
      return { id: String(line.id), name: String(line.name || ''), qty, price, unit: line.unit ? String(line.unit) : undefined, unitFactor: factor };
    });
    const discountVal = Number(held.discountVal) > 0 ? Number(held.discountVal) : 0;
    const record = {
      id,
      createdAt: held.createdAt || nowIso(),
      customer: String(held.customer || '').slice(0, 120),
      note: String(held.note || '').slice(0, 200),
      discountVal,
      discountType: held.discountType === 'percent' ? 'percent' : 'amount',
      items,
      total: Number(items.reduce((sum, l) => sum + l.qty * l.price, 0).toFixed(2))
    };
    sql.prepare('INSERT INTO held_sales(id,created_at,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(id, record.createdAt, JSON.stringify(record));
    addAudit({ auditLog: [] }, 'sale_held', { id, customer: record.customer, total: record.total, lines: items.length });
    return record;
  })();
  const deleteHeldSale = (id, reason) => sql.transaction(() => {
    const key = String(id || '');
    const row = sql.prepare('SELECT payload FROM held_sales WHERE id=?').get(key);
    if (!row) return { ok: true, removed: false };
    const held = JSON.parse(row.payload);
    sql.prepare('DELETE FROM held_sales WHERE id=?').run(key);
    addAudit({ auditLog: [] }, reason === 'resumed' ? 'held_sale_resumed' : 'held_sale_cancelled', { id: key, customer: held.customer, total: held.total });
    return { ok: true, removed: true };
  })();
  const createCustomerPayment = payment => sql.transaction(() => {
    assertOpenWorkday(payment?.date);
    ensureInitialized();
    const amount=Number(payment?.amount),customer=String(payment?.customer||'').trim();
    if(!payment?.id||readOne('customerPayments',payment.id))throw new Error('رقم التحصيل غير صالح أو مستخدم');
    if(!customer)throw new Error('اسم العميل مطلوب');
    if(findCustomerRecord(customer)?.archived)throw new Error('العميل مؤرشف؛ أعد تفعيله قبل تسجيل تحصيل جديد');
    if(!Number.isFinite(amount)||amount<=0)throw new Error('قيمة التحصيل يجب أن تكون أكبر من صفر');
    let invoices=readParty('sales',customer).sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    if(payment.invoiceId)invoices=invoices.filter(x=>String(x.id)===String(payment.invoiceId));
    let remaining=amount;const allocations=[],updatedSales=[];let updatedCustomer=null;
    // The opening balance is the oldest debt: collect it first unless one specific invoice was chosen.
    if(!payment.invoiceId){const cust=findCustomerRecord(customer),open=openingRemaining(cust),take=Math.min(open,remaining);if(take>0.0001){cust.openingPaid=Number((Number(cust.openingPaid||0)+take).toFixed(2));writeOnePayload('customers',cust);updatedCustomer=cust;allocations.push({invoiceId:'OPENING',amount:take});remaining-=take;}}
    for(const invoice of invoices){if(remaining<=0.0001)break;const net=Math.max(0,Number(invoice.total||0)-Number(invoice.returned||0)),due=Math.max(0,net-Number(invoice.paid||0)),take=Math.min(due,remaining);if(take>0){invoice.paid=Number(invoice.paid||0)+take;writeOnePayload('sales',invoice);updatedSales.push(invoice);allocations.push({invoiceId:invoice.id,amount:take});remaining-=take;}}
    payment.allocations=allocations;payment.date=payment.date||nowIso();let customerCredit=null;
    if(remaining>0.009){customerCredit={id:`CC-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,customer,amount:remaining,date:payment.date,sourcePaymentId:payment.id};insertOperationalRecord('customerCredits',customerCredit);payment.creditAmount=remaining;}
    insertOperationalRecord('customerPayments',payment);
    const cashMovement={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'in',amount,description:`تحصيل من عميل: ${customer}`,ref:payment.id,date:payment.date};insertOperationalRecord('cashMovements',cashMovement);
    const auditEntry=addAudit({auditLog:[]},'customer_payment',{customer,paymentId:payment.id,amount,allocations});
    return {customerPayment:payment,updatedSales,updatedCustomer,customerCredit,cashMovement,auditEntry};
  })();

  const createExpense = expense => sql.transaction(() => {
    assertOpenWorkday(expense?.date);
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    const amount=Number(expense?.amount);
    if(!expense?.id || state.expenses.some(x=>x.id===expense.id)) throw new Error('رقم المصروف غير صالح أو مستخدم');
    if(!String(expense.desc||'').trim() || !Number.isFinite(amount) || amount<=0 || !expense.date) throw new Error('بيانات المصروف غير مكتملة');
    expense.status='active'; state.expenses.push(expense); insertOperationalRecord('expenses',expense);
    const validExpenseDept = expense.deptId ? (state.categories || []).some(c => !c.parentId && String(c.id) === String(expense.deptId)) : true;
    if (!validExpenseDept) throw new Error('قسم المصروف غير موجود أو ليس قسمًا رئيسيًا');
    const cash={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'out',amount,description:`مصروف: ${expense.desc}`,ref:expense.id,deptId:expense.deptId || '__general',date:expenseCashMovementDate(expense.date)};
    state.cashMovements ||= []; state.cashMovements.push(cash); insertOperationalRecord('cashMovements',cash);
    addAudit(state,'expense_created',{id:expense.id,amount,desc:expense.desc}); storeSnapshot(state); return state;
  })();

  const updateExpense = expense => sql.transaction(() => {
    assertOpenWorkday(expense?.date);
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    const old=state.expenses.find(x=>x.id===expense?.id); if(!old || old.status==='void') throw new Error('المصروف غير موجود أو ملغي');
    assertOpenWorkday(old.date);
    const amount=Number(expense.amount);
    if(!String(expense.desc||'').trim() || !Number.isFinite(amount) || amount<=0 || !expense.date) throw new Error('بيانات المصروف غير مكتملة');
    const previous={...old},previousAmount=Number(old.amount)||0,previousDept=String(old.deptId||'__general'),nextDept=String(expense.deptId||'__general'),previousDate=String(old.date||''),nextDate=String(expense.date||old.date||'');
    // Snapshot the original department onto legacy cash rows before changing the expense record.
    for (const movement of state.cashMovements || []) {
      if (String(movement.ref) === String(old.id) && movement.deptId === undefined) {
        movement.deptId = previousDept;
        writeOnePayload('cashMovements', movement);
      }
    }
    const validExpenseDept = !expense.deptId || (state.categories || []).some(c => !c.parentId && String(c.id) === String(expense.deptId));
    if (!validExpenseDept) throw new Error('قسم المصروف غير موجود أو ليس قسمًا رئيسيًا');
    Object.assign(old,expense); writeOnePayload('expenses',old);
    let cashAdjustment = Number((amount - previousAmount).toFixed(2));
    const addExpenseAdjustment=(direction,value,description,deptId,dateValue)=>{if(value<=0)return;const m={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction,amount:Number(value.toFixed(2)),description,ref:old.id,deptId,date:expenseCashMovementDate(dateValue)};state.cashMovements.push(m);insertOperationalRecord('cashMovements',m);};
    if(previousDept!==nextDept || previousDate!==nextDate){
      addExpenseAdjustment('in',previousAmount,`عكس المصروف قبل تعديل القسم/التاريخ: ${old.desc}`,previousDept,previousDate);
      addExpenseAdjustment('out',amount,`تسجيل المصروف بعد تعديل القسم/التاريخ: ${old.desc}`,nextDept,nextDate);
    } else {
      const delta=Number((amount-previousAmount).toFixed(2));
      if(delta!==0)addExpenseAdjustment(delta>0?'out':'in',Math.abs(delta),`تسوية تعديل مصروف: ${old.desc}`,nextDept,nextDate);
    }
    addAudit(state,'expense_edited',{id:old.id,previousAmount:previous.amount,newAmount:amount,cashAdjustment,previousDept,nextDept,previousDate,nextDate});storeSnapshot(state);return state;
  })();

  const voidExpense = id => sql.transaction(() => {
    assertOpenWorkday();
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    const expense=state.expenses.find(x=>x.id===id); if(!expense || ['void','voided'].includes(String(expense.status||'').toLowerCase())) throw new Error('المصروف غير موجود أو ملغي');
    assertOpenWorkday(expense.date);
    for (const movement of state.cashMovements || []) {
      if (String(movement.ref) === String(id) && movement.deptId === undefined) {
        movement.deptId = expense.deptId || '__general';
        writeOnePayload('cashMovements', movement);
      }
    }
    expense.status='void'; expense.voidedAt=nowIso(); writeOnePayload('expenses',expense);
    const reverseAmount=Number(expense.amount)||0;
    if(reverseAmount>0){const reverse={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'in',amount:reverseAmount,description:`عكس مصروف ملغي: ${expense.desc}`,ref:`REV-${id}`,deptId:expense.deptId||'__general',date:nowIso()};state.cashMovements.push(reverse);insertOperationalRecord('cashMovements',reverse);}
    addAudit(state,'expense_voided',{id,amount:expense.amount});storeSnapshot(state);return state;
  })();

  const createCashMovement = movement => sql.transaction(() => {
    assertOpenWorkday(movement?.date);
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    const amount=Number(movement?.amount);
    if(!movement?.id || state.cashMovements.some(x=>x.id===movement.id)) throw new Error('رقم حركة الخزنة غير صالح أو مستخدم');
    if(!['in','out'].includes(movement.direction)||!Number.isFinite(amount)||amount<=0||!String(movement.description||'').trim()) throw new Error('بيانات حركة الخزنة غير صحيحة');
    if (movement.deptId && movement.deptId !== '__general' && !(state.categories || []).some(c => !c.parentId && String(c.id) === String(movement.deptId))) throw new Error('القسم المحدد لحركة الخزنة غير موجود');
    movement.date=movement.date||nowIso(); state.cashMovements.push(movement);insertOperationalRecord('cashMovements',movement);
    addAudit(state,'cash_movement',{id:movement.id,direction:movement.direction,amount,description:movement.description});storeSnapshot(state);return state;
  })();

  const reverseCashMovement = input => sql.transaction(() => {
    const state = loadState();
    if (!state) throw new Error('قاعدة البيانات غير مهيأة');
    const original = (state.cashMovements || []).find(x => String(x.id) === String(input?.id || ''));
    if (!original) throw new Error('حركة الخزنة غير موجودة');
    if (original.reversesId) throw new Error('لا يمكن عكس حركة عكس؛ سجّل حركة جديدة إذا لزم التصحيح');
    if ((state.cashMovements || []).some(x => String(x.reversesId || '') === String(original.id))) {
      throw new Error('تم عكس حركة الخزنة من قبل');
    }
    const ref = String(original.ref || '');
    const linked = !!original.returnId || !!original.transferId ||
      (state.sales || []).some(x => String(x.id) === ref) ||
      (state.voidedSales || []).some(x => String(x.id) === ref || String(x.saleId || '') === ref) ||
      (state.purchases || []).some(x => String(x.id) === ref) ||
      (state.salesReturns || []).some(x => String(x.id) === ref) ||
      (state.purchaseReturns || []).some(x => String(x.id) === ref) ||
      (state.customerPayments || []).some(x => String(x.id) === ref) ||
      (state.supplierPayments || []).some(x => String(x.id) === ref) ||
      (state.expenses || []).some(x => String(x.id) === ref || 'REV-' + String(x.id) === ref) ||
      (state.maintenance || []).some(x => String(x.id) === ref);
    if (linked) throw new Error('هذه الحركة مرتبطة بمستند؛ عالج المستند من قسمه بدل عكس حركة الخزنة منفردة');
    const reversalId = String(input?.reversalId || '');
    if (!reversalId || (state.cashMovements || []).some(x => String(x.id) === reversalId)) {
      throw new Error('رقم حركة العكس غير صالح أو مستخدم');
    }
    const date = input?.date || nowIso();
    assertOpenWorkday(date);
    const reversal = {
      id: reversalId,
      date,
      direction: original.direction === 'in' ? 'out' : 'in',
      amount: Number(original.amount),
      description: 'عكس حركة خزنة ' + original.id + ': ' + String(original.description || ''),
      ref: original.ref || original.id,
      reversesId: original.id,
      ...(original.deptId ? { deptId: original.deptId } : {}),
      createdBy: auditActor || String(input?.createdBy || '')
    };
    state.cashMovements.push(reversal);
    insertOperationalRecord('cashMovements', reversal);
    addAudit(state, 'cash_movement_reversed', { originalId: original.id, reversalId, amount: reversal.amount });
    storeSnapshot(state);
    return state;
  })();

  const createCashCount = record => sql.transaction(() => {
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    if(!record?.id||state.cashCounts.some(x=>x.id===record.id))throw new Error('رقم جرد الخزنة غير صالح أو مستخدم');
    const actual=Number(record.actual),expected=Number(state.settings?.openingCash||0)+(state.cashMovements||[]).reduce((sum,m)=>sum+(m.direction==='in'?1:-1)*Number(m.amount||0),0);
    if(!Number.isFinite(actual)||actual<0)throw new Error('النقدية الفعلية يجب أن تكون رقمًا غير سالب');
    const entry={id:String(record.id),date:record.date||nowIso(),expected:Number(expected.toFixed(2)),actual:Number(actual.toFixed(2)),difference:Number((actual-expected).toFixed(2)),note:String(record.note||'').slice(0,500),createdBy:auditActor||String(record.createdBy||'')};
    state.cashCounts.push(entry);insertOperationalRecord('cashCounts',entry);
    addAudit(state,'cash_drawer_counted',{id:entry.id,expected:entry.expected,actual:entry.actual,difference:entry.difference});
    storeSnapshot(state);return state;
  })();

  const updateDepartmentOpeningTx = input => sql.transaction(() => {
    const deptId = String(input?.deptId || ''), amount = Number(input?.amount);
    if (!deptId || !Number.isFinite(amount) || amount < 0) throw new Error('بيانات الرصيد الافتتاحي غير صحيحة');
    const state = loadState(); if (!state) throw new Error('قاعدة البيانات غير مهيأة');
    const category = (state.categories || []).find(x => String(x.id) === deptId && !x.parentId);
    if (!category) throw new Error('القسم غير موجود أو ليس قسمًا رئيسيًا');
    const previousAmount = Number(state.settings?.deptOpening?.[deptId] ?? category.openingCash ?? 0);
    // v1.4.39: once the drawer has movements, a department's opening balance is frozen
    // (same rule as the main cashbox). A brand-new empty department may still be set.
    if (Math.abs(previousAmount - amount) > 0.009 && sql.prepare('SELECT 1 AS ok FROM cash_movements LIMIT 1').get()) {
      const hasItems = (state.items || []).some(i => String(i.catId) === deptId);
      const hasDeptMovement = (state.cashMovements || []).some(m => String(m.deptId || '') === deptId);
      if (previousAmount !== 0 || hasItems || hasDeptMovement) {
        const blocked = new Error('لا يمكن تغيير الرصيد الافتتاحي للقسم بعد تسجيل حركات مالية؛ سجّل تسوية خزنة بتاريخها بدلًا من تعديل الرصيد السابق');
        blocked.openingLocked = { deptId, previousAmount, attemptedAmount: amount };
        throw blocked;
      }
    }
    const settings = { ...(state.settings || {}), deptOpening: { ...(state.settings?.deptOpening || {}), [deptId]: Number(amount.toFixed(2)) } };
    category.openingCash = Number(amount.toFixed(2));
    writeOnePayload('categories', category);
    sql.prepare(`INSERT INTO app_settings(id,payload,updated_at) VALUES(1,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at`).run(encode(settings), nowIso());
    const auditEntry = addAudit({ auditLog: [] }, 'department_opening_updated', { deptId, previousAmount, newAmount: category.openingCash });
    return { category, settings, auditEntry };
  })();
  // The audit row for a blocked attempt is written outside the rolled-back transaction.
  const updateDepartmentOpening = input => {
    try { return updateDepartmentOpeningTx(input); }
    catch (error) {
      if (error && error.openingLocked) { try { addAudit({ auditLog: [] }, 'department_opening_change_blocked', error.openingLocked); } catch {} }
      throw error;
    }
  };

  const createDepartmentTransfer = transfer => sql.transaction(() => {
    assertOpenWorkday(transfer?.date);
    ensureInitialized();
    const fromId = String(transfer?.fromDeptId || ''), toId = String(transfer?.toDeptId || '');
    const amount = Number(transfer?.amount);
    if (!fromId || !toId || fromId === toId) throw new Error('اختر قسمين مختلفين للتحويل');
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('مبلغ التحويل يجب أن يكون أكبر من صفر');
    const getCategory = sql.prepare('SELECT payload FROM categories WHERE id=?');
    const fromRow = getCategory.get(fromId), toRow = getCategory.get(toId);
    const from = fromRow ? JSON.parse(fromRow.payload) : null, to = toRow ? JSON.parse(toRow.payload) : null;
    if (!from || from.parentId || !to || to.parentId) throw new Error('التحويل متاح بين الأقسام الرئيسية فقط');
    const transferId = String(transfer.id || `DTR-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    if (sql.prepare("SELECT 1 FROM cash_movements WHERE json_extract(payload,'$.transferId')=? LIMIT 1").get(transferId)) throw new Error('رقم التحويل مستخدم بالفعل');
    const date = transfer.date || nowIso();
    const note = String(transfer.note || '').trim().slice(0, 200);
    const suffix = note ? ` — ${note}` : '';
    const common = { transferId, amount: Number(amount.toFixed(2)), date, ref: `TRANSFER-${transferId}` };
    const out = { ...common, id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'out', deptId: fromId, transferToDeptId: toId, description: `تحويل إلى ${to.name}${suffix}` };
    const incoming = { ...common, id: `CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, direction: 'in', deptId: toId, transferFromDeptId: fromId, description: `تحويل من ${from.name}${suffix}` };
    insertOperationalRecord('cashMovements', out);
    insertOperationalRecord('cashMovements', incoming);
    const auditEntry = addAudit({ auditLog: [] }, 'department_cash_transfer', { transferId, fromDeptId: fromId, toDeptId: toId, amount: common.amount, note });
    return { transferId, movements: [out, incoming], auditEntry };
  })();

  const createCardTransaction = movement => sql.transaction(() => {
    assertOpenWorkday(movement?.date);
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    const amount=Number(movement?.amount);
    if(!movement?.id || state.cardTransactions.some(x=>x.id===movement.id)) throw new Error('رقم حركة الفيزا غير صالح أو مستخدم');
    if(!['in','out'].includes(movement.direction)||!Number.isFinite(amount)||amount<=0||!String(movement.description||'').trim()) throw new Error('بيانات حركة الفيزا غير صحيحة');
    movement.date=movement.date||nowIso(); state.cardTransactions.push(movement);insertOperationalRecord('cardTransactions',movement);
    addAudit(state,'card_transaction',{id:movement.id,direction:movement.direction,amount});storeSnapshot(state);return state;
  })();

  const getItemRecord = id => {
    const row = sql.prepare('SELECT payload FROM items WHERE id=?').get(String(id));
    return row ? JSON.parse(row.payload) : null;
  };

  const upsertRecord = (key, record) => sql.transaction(() => {
    if (!['users','measurementUnits'].includes(key)) assertOpenWorkday(record?.date);
    // Financial history is append-only through dedicated transaction methods.
    // Renderer-facing generic upsert is restricted to master data and service jobs.
    const editableCollections = new Set(['items','categories','measurementUnits','suppliers','customers','technicians','maintenance','users','quotations']);
    if(!editableCollections.has(key)) throw new Error('هذا النوع من السجلات لا يقبل التعديل العام؛ استخدم العملية المخصصة');
    if(!record || !record.id) throw new Error('معرف السجل مطلوب');
    const state=loadState(); if(!state) throw new Error('قاعدة البيانات غير مهيأة');
    state[key] ||= []; const index=state[key].findIndex(x=>String(x.id)===String(record.id));
    const previous=index>=0?state[key][index]:null;
    if ((key === 'customers' || key === 'suppliers') && record.archived && !previous?.archived) {
      const candidate = { ...record, openingPaid: Number(previous?.openingPaid || 0) };
      const due = partyOutstandingBalance(key, candidate);
      if (due > 0.009) throw new Error(key === 'customers'
        ? 'لا يمكن أرشفة العميل قبل سداد كامل المديونية: ' + String(record.name || '')
        : 'لا يمكن أرشفة المورد قبل تسوية كامل المديونية: ' + String(record.name || record.id));
    }
    if (key === 'quotations' && record.customer) {
      const changedCustomer = !previous || normName(previous.customer) !== normName(record.customer);
      if (changedCustomer && findCustomerRecord(record.customer)?.archived) {
        throw new Error('العميل مؤرشف؛ أعد تفعيله قبل إنشاء عرض سعر جديد');
      }
    }
    if (key === 'customers' && previous && String(previous.name||'').trim() !== String(record.name||'').trim()) {
      const oldName=String(previous.name||'').trim();
      const linkedSales=sql.prepare("SELECT payload FROM sales WHERE json_extract(payload, '$.customer') = ?").all(oldName).map(x=>JSON.parse(x.payload));
      const due=linkedSales.reduce((sum,sale)=>{const net=Math.max(0,Number(sale.total||0)-Number(sale.returned||0));return sum+Math.max(0,net-Math.min(net,Math.max(0,Number(sale.paid||0))));},0)+Math.max(0,Number(previous.openingBalance||0)-Number(previous.openingPaid||0));
      if(due>0.009)throw new Error('لا يمكن تغيير اسم عميل عليه مديونية؛ صفّر الحساب أولاً حتى لا تنفصل الفواتير عن العميل');
      const hasHistory=linkedSales.length>0||
        sql.prepare("SELECT 1 FROM customer_payments WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(oldName)||
        sql.prepare("SELECT 1 FROM customer_credits WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(oldName)||
        sql.prepare("SELECT 1 FROM maintenance WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(oldName)||
        sql.prepare("SELECT 1 FROM quotations WHERE json_extract(payload, '$.customer') = ? LIMIT 1").get(oldName)||
        Number(previous.openingBalance||0)!==0;
      if(hasHistory)throw new Error('لا يمكن تغيير اسم عميل مرتبط بسجلات سابقة؛ احتفظ بالاسم الأصلي أو أرشف العميل وأنشئ عميلًا جديدًا');
    }
    if (key === 'customers' || key === 'suppliers') {
      const ob = Number(record.openingBalance || 0);
      if (!Number.isFinite(ob) || ob < 0) throw new Error('الرصيد السابق يجب أن يكون رقمًا غير سالب');
      record.openingBalance = Number(ob.toFixed(2));
      const paidSoFar = Number(previous?.openingPaid || 0);
      record.openingPaid = paidSoFar; // only payment operations may change this
      if (record.openingBalance + 1e-9 < paidSoFar) throw new Error('لا يمكن تقليل الرصيد السابق عن المبلغ المسدد منه فعلًا: ' + paidSoFar);
      if (Number(previous?.openingBalance || 0) !== record.openingBalance) addAudit(state, 'party_opening_balance', { kind: key, id: record.id, name: record.name, oldAmount: Number(previous?.openingBalance || 0), newAmount: record.openingBalance });
    }
    if (key === 'categories') {
      if (!previous) addAudit(state, 'category_added', { id: record.id, name: record.name, parentId: record.parentId || '' });
      else if (String(previous.name || '') !== String(record.name || '')) addAudit(state, 'category_renamed', { id: record.id, oldName: previous.name, newName: record.name });
    }
    if (key === 'items' && previous) {
      // Generic item editing is for descriptive/master data only. Stock and
      // purchase-cost changes must go through their dedicated transactions.
      const attemptedStockChange = Number(previous.qty || 0) !== Number(record.qty || 0);
      const attemptedCostChange = Number(previous.cost || 0) !== Number(record.cost ?? previous.cost ?? 0)
        || Number(previous.avgCost || 0) !== Number(record.avgCost ?? previous.avgCost ?? 0);
      if (attemptedStockChange || attemptedCostChange) {
        addAudit(state, 'item_master_stock_edit_blocked', {
          itemId: record.id, stockChangeAttempted: attemptedStockChange, costChangeAttempted: attemptedCostChange
        });
      }
      record.qty = Number(previous.qty || 0);
      record.cost = previous.cost;
      record.avgCost = previous.avgCost;
      const oldUnits = canonical({ baseUnit: previous.baseUnit || '', units: previous.units || [] });
      const nextUnits = canonical({ baseUnit: record.baseUnit || '', units: record.units || [] });
      if (oldUnits !== nextUnits) {
        const itemId = String(record.id);
        const hasHistory = [
          'SELECT 1 FROM sale_lines WHERE item_id=? LIMIT 1',
          'SELECT 1 FROM purchase_lines WHERE item_id=? LIMIT 1',
          'SELECT 1 FROM sales_return_lines WHERE item_id=? LIMIT 1',
          'SELECT 1 FROM purchase_return_lines WHERE item_id=? LIMIT 1',
          'SELECT 1 FROM maintenance_parts WHERE item_id=? LIMIT 1',
          "SELECT 1 FROM stock_movements WHERE json_extract(payload, '$.itemId')=? LIMIT 1",
          "SELECT 1 FROM voided_sales, json_each(voided_sales.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1",
          "SELECT 1 FROM quotations, json_each(quotations.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1",
          "SELECT 1 FROM held_sales, json_each(held_sales.payload, '$.items') j WHERE json_extract(j.value, '$.id')=? LIMIT 1"
        ].some(query => sql.prepare(query).get(itemId));
        if (hasHistory || Number(previous.qty || 0) !== 0) {
          record.baseUnit = previous.baseUnit;
          record.units = previous.units;
          addAudit(state, 'item_unit_conversion_edit_blocked', { itemId });
        }
      }
      if (Number(previous.price || 0) !== Number(record.price || 0)) addAudit(state, 'item_price_updated', { itemId: record.id, oldPrice: previous.price, newPrice: record.price });
    } else if (key === 'items' && Number(record.qty || 0) > 0) {
      addAudit(state, 'item_opening_stock', { itemId: record.id, qty: record.qty, cost: record.cost });
    }
    if(key==='items'){
      const quantity=Number(record.qty);
      if(!Number.isFinite(quantity)||quantity<0)throw new Error('رصيد الصنف يجب أن يكون رقمًا غير سالب');
      if(!String(record.name||'').trim())throw new Error('اسم الصنف مطلوب');
      record.code=String(record.code||'').trim();record.barcode=String(record.barcode||'').trim();
      if(!record.code){
        const used=new Set(state.items.filter(x=>String(x.id)!==String(record.id)).map(x=>String(x.code||'').trim()));
        const seq=sql.prepare("SELECT value FROM app_sequences WHERE name='item_code'").get();
        let n=Math.max(Number(seq?.value)||0,...state.items.map(x=>/^\d+$/.test(String(x.code||''))?Number(x.code):0))+1;
        let candidate=String(n).padStart(8,'0');
        while(used.has(candidate)){n++;candidate=String(n).padStart(8,'0');}
        sql.prepare("INSERT INTO app_sequences(name,value) VALUES('item_code',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value").run(n);
        record.code=candidate;
      }
      if(!/^\d{1,12}$/.test(record.code) && String(previous?.code||'')!==record.code)throw new Error('كود الصنف يجب أن يتكون من أرقام فقط');
      if(/^\d+$/.test(record.code))sql.prepare("INSERT INTO app_sequences(name,value) VALUES('item_code',?) ON CONFLICT(name) DO UPDATE SET value=MAX(value,excluded.value)").run(Number(record.code));
      if(!Number.isFinite(Number(record.cost))||Number(record.cost)<0||!Number.isFinite(Number(record.price))||Number(record.price)<0)throw new Error('سعر الشراء والبيع يجب أن يكونا رقمين غير سالبين');
      const duplicateCode=state.items.some(x=>String(x.id)!==String(record.id)&&String(x.code||'').trim().toUpperCase()===record.code.toUpperCase());
      const duplicateBarcode=state.items.some(x=>String(x.id)!==String(record.id)&&record.barcode&&String(x.barcode||'').trim()===record.barcode);
      if(duplicateCode)throw new Error('كود الصنف مستخدم بالفعل');
      if(duplicateBarcode)throw new Error('باركود الصنف مستخدم بالفعل');
    }
    if (key === 'users') {
      if (!String(record.username || '').trim()) throw new Error('اسم المستخدم مطلوب');
      record.username = String(record.username).trim().toLowerCase();
      record.name = String(record.name || record.username).trim();
      const duplicate = (state.users || []).some(x => String(x.id) !== String(record.id) && String(x.username).toLowerCase() === record.username);
      if (duplicate) throw new Error('اسم المستخدم مستخدم بالفعل');
      if (record.password) {
        if (String(record.password).length < 4) throw new Error('كلمة المرور يجب ألا تقل عن 4 أحرف');
        record.passwordHash = hashPassword(record.password);
        delete record.password;
      } else if (previous?.passwordHash) {
        record.passwordHash = previous.passwordHash;
      } else if (previous?.password !== undefined) {
        record.passwordHash = hashPassword(previous.password);
        delete record.password;
      } else {
        throw new Error('كلمة المرور مطلوبة للمستخدم الجديد');
      }
      if (previous?.recoveryCodeHash) record.recoveryCodeHash = previous.recoveryCodeHash;
      record.role = ['admin', 'cashier', 'inventory', 'accountant'].includes(record.role) ? record.role : 'cashier';
      record.permissions = record.permissions || {
        canDiscount: record.role === 'admin', canReturn: record.role === 'admin',
        canViewReports: ['admin','accountant'].includes(record.role),
        canManageItems: ['admin','inventory'].includes(record.role),
        canManageExpenses: ['admin','accountant'].includes(record.role),
        canManageSettings: record.role === 'admin', canSell: ['admin','cashier'].includes(record.role),
        canPurchase: ['admin','inventory','accountant'].includes(record.role)
      };
    }
    if(['categories','suppliers','customers','measurementUnits'].includes(key)&&!String(record.name||'').trim())throw new Error('اسم السجل مطلوب');
    if(key==='measurementUnits'){
      record.name=String(record.name).trim();
      const duplicate=state.measurementUnits.some(x=>String(x.id)!==String(record.id)&&String(x.name||'').trim().toLowerCase()===record.name.toLowerCase());
      if(duplicate)throw new Error('وحدة القياس موجودة بالفعل');
      if (previous && String(previous.name || '').trim().toLowerCase() !== record.name.toLowerCase()) {
        const oldName = String(previous.name || '').trim().toLowerCase();
        const used = sql.prepare(`SELECT 1 FROM items
          WHERE lower(trim(coalesce(json_extract(payload, '$.baseUnit'), ''))) = ?
             OR EXISTS (SELECT 1 FROM json_each(items.payload, '$.units') u
                        WHERE lower(trim(coalesce(json_extract(u.value, '$.name'), ''))) = ?)
          LIMIT 1`).get(oldName, oldName)
          || Object.values(LINE_TABLES).some(table => sql.prepare(`SELECT 1 FROM ${table}
            WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
               OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ? LIMIT 1`).get(oldName, oldName))
          || sql.prepare(`SELECT 1 FROM maintenance_parts WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
            OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ? LIMIT 1`).get(oldName, oldName)
          || sql.prepare(`SELECT 1 FROM quotations, json_each(quotations.payload, '$.items') j
            WHERE lower(trim(coalesce(json_extract(j.value, '$.unit'), ''))) = ?
               OR lower(trim(coalesce(json_extract(j.value, '$.unitName'), ''))) = ? LIMIT 1`).get(oldName, oldName)
          || sql.prepare(`SELECT 1 FROM held_sales, json_each(held_sales.payload, '$.items') j
            WHERE lower(trim(coalesce(json_extract(j.value, '$.unit'), ''))) = ?
               OR lower(trim(coalesce(json_extract(j.value, '$.unitName'), ''))) = ? LIMIT 1`).get(oldName, oldName);
        if (used) throw new Error('لا يمكن تغيير اسم وحدة مستخدمة في أصناف أو مستندات سابقة');
      }
      record.isActive=record.isActive!==false;
    }
    if(key==='technicians'&&!['name','phone','address','fault','date'].some(field=>String(record[field]||'').trim()))throw new Error('أدخل بيانًا واحدًا على الأقل عن الشغل الخارجي');
    if(key==='technicians'&&record.saleId){
      const saleId=String(record.saleId).trim();
      if(!state.sales.some(x=>String(x.id)===saleId))throw new Error('فاتورة الخامات المرتبطة غير موجودة في سجل المبيعات');
      if(state.technicians.some(x=>String(x.id)!==String(record.id)&&String(x.saleId||'')===saleId))throw new Error('فاتورة الخامات مرتبطة بالفعل بشغلانة أخرى');
    }
    if(index>=0) state[key][index]=record; else state[key].push(record);
    const table=COLLECTIONS[key];
    sql.prepare(`DELETE FROM ${table} WHERE id=?`).run(String(record.id));
    if(LINE_TABLES[key]) sql.prepare(`DELETE FROM ${LINE_TABLES[key]} WHERE ${LINE_PARENT[key]}=?`).run(String(record.id));
    insertOperationalRecord(key,record);
    if(key==='maintenance'){
      sql.prepare('DELETE FROM maintenance_parts WHERE maintenance_id=?').run(String(record.id));
      const partInsert=sql.prepare('INSERT INTO maintenance_parts(id,maintenance_id,item_id,item_name,qty,unit_cost,unit_price,payload) VALUES(?,?,?,?,?,?,?,?)');
      (record.parts||[]).forEach((part,i)=>partInsert.run(`${record.id}:${part.lid||`PART-${i+1}`}`,String(record.id),part.itemId==null?null:String(part.itemId),part.name||null,Number(part.qty)||0,Number(part.cost)||0,Number(part.price)||0,encode(part)));
    }
    addAudit(state,`${key}_upsert`,{id:record.id});storeSnapshot(state);return state;
  })();

  const saveMaintenanceRecord = record => upsertRecord('maintenance', record);
  const deleteMaintenanceRecord = maintId => sql.transaction(() => {
    ensureInitialized();
    const mid = String(maintId);
    let row = sql.prepare("SELECT payload FROM maintenance WHERE id=?").get(mid);
    let job;
    if (row) {
      job = JSON.parse(row.payload);
    } else {
      const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
      if (stateRow) {
        try {
          const st = decode(stateRow.payload, stateRow.checksum);
          job = (st.maintenance || []).find(x => String(x.id) === mid);
        } catch (e) {}
      }
    }
    if (job && Array.isArray(job.parts)) {
      for (const p of job.parts) {
        if (p.itemId) {
          const irow = sql.prepare('SELECT payload FROM items WHERE id=?').get(String(p.itemId));
          if (irow) {
            const it = JSON.parse(irow.payload);
            it.qty = (Number(it.qty) || 0) + (Number(p.qty) || 0);
            writeOnePayload('items', it);
          }
        }
      }
    }
    sql.prepare("DELETE FROM maintenance_parts WHERE maintenance_id=?").run(mid);
    sql.prepare("DELETE FROM maintenance WHERE id=?").run(mid);
    sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(mid);
    sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(mid);
    const maintSales = sql.prepare("SELECT id FROM sales WHERE json_extract(payload, '$.maintId') = ?").all(mid);
    for (const ms of maintSales) {
      const msid = String(ms.id);
      sql.prepare("DELETE FROM cash_movements WHERE json_extract(payload, '$.ref') = ?").run(msid);
      sql.prepare("DELETE FROM stock_movements WHERE json_extract(payload, '$.ref') = ?").run(msid);
      if (LINE_TABLES.sales) sql.prepare(`DELETE FROM ${LINE_TABLES.sales} WHERE sale_id=?`).run(msid);
      sql.prepare("DELETE FROM sales WHERE id=?").run(msid);
    }
    const stateRow = sql.prepare("SELECT payload, checksum FROM app_state WHERE id=1").get();
    if (stateRow) {
      try {
        const st = decode(stateRow.payload, stateRow.checksum);
        st.maintenance = (st.maintenance || []).filter(x => String(x.id) !== mid);
        st.sales = (st.sales || []).filter(x => String(x.maintId) !== mid);
        const msIds = new Set(maintSales.map(ms => String(ms.id)));
        if (st.cashMovements) st.cashMovements = st.cashMovements.filter(c => String(c.ref) !== mid && !msIds.has(String(c.ref)));
        if (st.stockMovements) st.stockMovements = st.stockMovements.filter(m => String(m.ref) !== mid && !msIds.has(String(m.ref)));
        if (job && Array.isArray(job.parts)) {
          for (const p of job.parts) {
            if (p.itemId) {
              const it = (st.items || []).find(a => String(a.id) === String(p.itemId));
              if (it) it.qty = (Number(it.qty) || 0) + (Number(p.qty) || 0);
            }
          }
        }
        const payload = encode(st), at = nowIso(), sum = checksum(payload);
        sql.prepare(`UPDATE app_state SET payload=?, updated_at=?, checksum=? WHERE id=1`).run(payload, at, sum);
      } catch (e) {}
    }
    addAudit({ auditLog: [] }, 'maintenance_deleted', { maintenanceId: mid });
    return { success: true, maintenanceId: mid };
  });
  const issueMaintenancePart = input => sql.transaction(() => {
    assertOpenWorkday(input?.date);
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    const job=state.maintenance.find(x=>String(x.id)===String(input?.maintenanceId));if(!job)throw new Error('أمر الصيانة غير موجود');
    if(job.status==='تم الإصلاح والتسليم')throw new Error('أمر الصيانة مُسلَّم ولا يمكن صرف قطع عليه');
    const part=input.part||{},qty=Number(part.qty),price=Number(part.price),item=state.items.find(x=>String(x.id)===String(part.itemId));
    if(!item||item.archived)throw new Error('الصنف غير متاح في المخزن');
    if(!Number.isFinite(qty)||qty<=0||!Number.isFinite(price)||price<0)throw new Error('كمية أو سعر القطعة غير صحيح');
    if(Number(item.qty)<qty)throw new Error(`المخزون غير كافٍ؛ المتاح ${item.qty}`);
    job.parts ||= [];if(!part.lid)part.lid=`MP-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    if(job.parts.some(x=>x.lid===part.lid))throw new Error('معرف القطعة مستخدم بالفعل');
    part.itemId=item.id;part.name=item.name;part.cost=Number(item.cost)||0;part.date=part.date||nowIso();
    item.qty=Number(item.qty)-qty;writeOnePayload('items',item);
    const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'صرف صيانة',qty:-qty,before:Number(item.qty)+qty,after:Number(item.qty),ref:job.id,date:part.date};
    state.stockMovements.push(movement);insertOperationalRecord('stockMovements',movement);
    job.parts.push(part);writeOnePayload('maintenance',job);
    sql.prepare('DELETE FROM maintenance_parts WHERE maintenance_id=?').run(String(job.id));
    const partInsert=sql.prepare('INSERT INTO maintenance_parts(id,maintenance_id,item_id,item_name,qty,unit_cost,unit_price,payload) VALUES(?,?,?,?,?,?,?,?)');
    job.parts.forEach((x,i)=>partInsert.run(`${job.id}:${x.lid||`PART-${i+1}`}`,String(job.id),String(x.itemId),x.name,Number(x.qty),Number(x.cost),Number(x.price),encode(x)));
    addAudit(state,'maintenance_part_issued',{maintenanceId:job.id,itemId:item.id,qty});storeSnapshot(state);return state;
  })();
  const returnMaintenancePart = input => sql.transaction(() => {
    assertOpenWorkday(input?.date);
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    const job=state.maintenance.find(x=>String(x.id)===String(input?.maintenanceId));if(!job)throw new Error('أمر الصيانة غير موجود');
    if(job.status==='تم الإصلاح والتسليم')throw new Error('أمر الصيانة مُسلَّم');
    const part=(job.parts||[]).find(x=>String(x.lid)===String(input.lid));if(!part)throw new Error('قطعة الصيانة غير موجودة');
    const labor=Number(input.labor??job.labor)||0,remaining=(job.parts||[]).filter(x=>x.lid!==part.lid),newTotal=remaining.reduce((a,x)=>a+Number(x.qty)*Number(x.price),0)+labor;
    if(newTotal<Number(job.paid||0)-0.001)throw new Error('المدفوع أكبر من الإجمالي بعد إرجاع القطعة');
    const item=state.items.find(x=>String(x.id)===String(part.itemId));if(!item)throw new Error('صنف قطعة الصيانة غير موجود');
    const before=Number(item.qty)||0;item.qty=before+Number(part.qty);writeOnePayload('items',item);
    const date=nowIso(),movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'إرجاع قطعة صيانة',qty:Number(part.qty),before,after:item.qty,ref:job.id,date};
    state.stockMovements.push(movement);insertOperationalRecord('stockMovements',movement);
    job.parts=remaining;job.labor=labor;writeOnePayload('maintenance',job);
    sql.prepare('DELETE FROM maintenance_parts WHERE maintenance_id=?').run(String(job.id));
    const partInsert=sql.prepare('INSERT INTO maintenance_parts(id,maintenance_id,item_id,item_name,qty,unit_cost,unit_price,payload) VALUES(?,?,?,?,?,?,?,?)');
    job.parts.forEach((x,i)=>partInsert.run(`${job.id}:${x.lid||`PART-${i+1}`}`,String(job.id),String(x.itemId),x.name,Number(x.qty),Number(x.cost),Number(x.price),encode(x)));
    addAudit(state,'maintenance_part_returned',{maintenanceId:job.id,itemId:item.id,qty:part.qty});storeSnapshot(state);return state;
  })();
  const saveMaintenanceBilling = input => sql.transaction(() => {
    assertOpenWorkday(input?.date);
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    const job=state.maintenance.find(x=>String(x.id)===String(input?.maintenanceId));if(!job)throw new Error('أمر الصيانة غير موجود');
    const labor=Number(input.labor),paid=Number(input.paid),partsPrice=(job.parts||[]).reduce((a,x)=>a+Number(x.qty)*Number(x.price),0),total=partsPrice+labor;
    if(!Number.isFinite(labor)||labor<0||!Number.isFinite(paid)||paid<0||paid>total+0.001)throw new Error('المصنعية أو المدفوع غير صحيح');
    if(paid<Number(job.paid||0)-0.001)throw new Error('لا يمكن تقليل المدفوع بعد تسجيله');
    const delta=Number((paid-Number(job.paid||0)).toFixed(2));job.labor=labor;job.paid=paid;writeOnePayload('maintenance',job);
    if(delta>0){const cash={id:`CASH-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,direction:'in',amount:delta,description:`تحصيل صيانة: ${job.customer||''}`,ref:job.id,date:nowIso()};state.cashMovements.push(cash);insertOperationalRecord('cashMovements',cash);}
    addAudit(state,'maintenance_billing_saved',{maintenanceId:job.id,labor,paid,delta});storeSnapshot(state);return state;
  })();
  const createStocktake = record => sql.transaction(() => {
    assertOpenWorkday(record?.date);
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    if(!record?.id||state.stocktakes.some(x=>x.id===record.id)||!Array.isArray(record.quantities))throw new Error('بيانات الجرد غير مكتملة أو رقم الجرد مستخدم');
    const diffs=[], seenItems=new Set();
    for(const row of record.quantities){
      const itemId=String(row.itemId), item=state.items.find(x=>String(x.id)===itemId), qty=Number(row.qty);
      if(seenItems.has(itemId))throw new Error('الصنف مكرر في مستند الجرد؛ يجب تسجيل رصيد واحد لكل صنف');
      seenItems.add(itemId);
      if(!item||item.archived)throw new Error('الجرد يحتوي على صنف غير نشط');
      if(!Number.isFinite(qty)||qty<0)throw new Error('كميات الجرد يجب أن تكون أرقامًا غير سالبة');
    }
    for(const row of record.quantities){const item=state.items.find(x=>String(x.id)===String(row.itemId)),before=Number(item.qty)||0,qty=Number(row.qty);if(qty===before)continue;item.qty=qty;writeOnePayload('items',item);const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'جرد',qty:qty-before,before,after:qty,ref:record.id,date:record.date||nowIso()};state.stockMovements.push(movement);insertOperationalRecord('stockMovements',movement);diffs.push({name:item.name,old:before,new:qty,diff:qty-before});}
    record.diffs=diffs;delete record.quantities;state.stocktakes.push(record);insertOperationalRecord('stocktakes',record);addAudit(state,'stocktake_completed',{id:record.id,changedItems:diffs.length,diffs});storeSnapshot(state);return state;
  })();
  const adjustStock = input => sql.transaction(() => {
    assertOpenWorkday(input?.date);
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    const item=state.items.find(x=>String(x.id)===String(input?.itemId)),qty=Number(input?.qty);if(!item||item.archived)throw new Error('الصنف غير متاح للتسوية');if(!Number.isFinite(qty)||qty<0)throw new Error('الرصيد الجديد يجب أن يكون رقمًا غير سالب');
    const before=Number(item.qty)||0;item.qty=qty;writeOnePayload('items',item);const movement={id:`SM-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,itemId:item.id,itemName:item.name,kind:'تسوية رصيد',qty:qty-before,before,after:qty,ref:input.ref||`ADJ-${Date.now()}`,date:nowIso()};state.stockMovements.push(movement);insertOperationalRecord('stockMovements',movement);addAudit(state,'stock_adjustment',{itemId:item.id,old:before,new:qty,diff:qty-before});storeSnapshot(state);return state;
  })();

  // Authentication supports the owner and multiple named employees.
  const readUserRecords = () => {
    const rows = sql.prepare('SELECT payload FROM users ORDER BY rowid').all();
    const users = [];
    for (const row of rows) { try { users.push(JSON.parse(row.payload)); } catch {} }
    if (!users.length) {
      const stateRow = sql.prepare('SELECT payload,checksum FROM app_state WHERE id=1').get();
      if (stateRow) { try { const state=decode(stateRow.payload,stateRow.checksum); if(Array.isArray(state?.users)) users.push(...state.users); } catch {} }
    }
    return users;
  };
  const readAdminRecord = () => readUserRecords().find(user => user?.role === 'admin') || null;
  const hasAdmin = () => !!readAdminRecord();
  const getAdminCredentials = () => {
    const user = readAdminRecord();
    return user ? { username: user.username || '', password: null, recoveryFileRequired: true } : null;
  };
  const hasState = () => !!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get();
  const hashRecoveryCode = code => crypto.createHash('sha256').update(String(code || '').replace(/[^a-z0-9]/gi, '').toUpperCase()).digest('hex');
  const createAdmin = ({ username, password, name, recoveryCode }) => sql.transaction(() => {
    const un = String(username || '').trim().toLowerCase();
    const pw = String(password || '');
    if (hasAdmin()) throw new Error('تم إعداد حساب المدير بالفعل؛ سجّل الدخول بدلًا من إنشاء حساب جديد');
    if (!un || un.length > 40 || /[\u0000-\u001f]/.test(un)) throw new Error('اكتب اسم مستخدم مناسبًا');
    if (pw.length < 4) throw new Error('كلمة المرور يجب ألا تقل عن 4 أحرف');
    if (!recoveryCode || String(recoveryCode).length < 20) throw new Error('تعذر إنشاء مفتاح استعادة الدخول');
    const record = { id: `USR-${Date.now()}`, username: un, name: String(name || 'مدير المحل').trim() || 'مدير المحل', role: 'admin', permissions: { canDiscount:true, canReturn:true, canViewReports:true, canManageItems:true, canManageExpenses:true, canManageSettings:true, canSell:true, canPurchase:true }, passwordHash: hashPassword(pw), recoveryCodeHash: hashRecoveryCode(recoveryCode) };
    insertOperationalRecord('users', record);
    if (!hasState()) {
      const initial = Object.fromEntries(Object.keys(COLLECTIONS).map(key => [key, key === 'users' ? [record] : []]));
      initial.settings = {};
      const payload = encode(initial), at = nowIso(), sum = checksum(payload);
      sql.prepare('INSERT INTO app_state(id,payload,updated_at,checksum) VALUES(1,?,?,?)').run(payload, at, sum);
      sql.prepare('INSERT INTO app_settings(id,payload,updated_at) VALUES(1,?,?)').run(encode({}), at);
      sql.prepare('INSERT INTO auto_backups(created_at,payload,checksum) VALUES(?,?,?)').run(at, payload, sum);
    }
    return { created: true, user: { id: record.id, username: record.username, name: record.name, role: 'admin', permissions: record.permissions } };
  })();
  const authenticateUser = ({ username, password }) => sql.transaction(() => {
    const un = String(username || '').trim().toLowerCase();
    const found = readUserRecords().find(user => String(user.username || '').trim().toLowerCase() === un);
    if (!found) { if (!hasAdmin()) return { authenticated: false, setupRequired: true }; throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة'); }
    if (found.disabled) throw new Error('هذا المستخدم موقوف. راجع مدير البرنامج.');
    const supplied = String(password || '');
    const valid = found.passwordHash ? verifyPassword(supplied, found.passwordHash) : (found.password !== undefined && String(found.password) === supplied);
    if (!valid) throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة');
    // Upgrade any legacy plaintext or SHA-256 credential after a successful login.
    if (!found.passwordHash || found.password !== undefined) {
      found.passwordHash = hashPassword(supplied); delete found.password;
      if (sql.prepare('SELECT 1 AS ok FROM users WHERE id=?').get(String(found.id))) writeOnePayload('users', found);
    }
    return { authenticated: true, user: { id: found.id, username: found.username, name: found.name, role: found.role, permissions: found.permissions || {} } };
  })();
  const updateAdminCredentials = ({ username, password, name }) => sql.transaction(() => {
    const un = String(username || '').trim().toLowerCase();
    const pw = String(password || '');
    if (!un || un.length > 40 || /[\u0000-\u001f]/.test(un)) throw new Error('اكتب اسم مستخدم مناسبًا');
    if (pw.length < 4) throw new Error('كلمة المرور يجب ألا تقل عن 4 أحرف');
    const rows = readUserRecords();
    const found = readAdminRecord();
    if (!found) throw new Error('حساب المدير غير موجود');
    if (rows.some(u => u.id !== found.id && String(u.username || '').toLowerCase() === un)) throw new Error('اسم المستخدم مستخدم بالفعل');
    found.username = un; found.name = String(name || found.name || 'مدير المحل').trim() || 'مدير المحل';
    found.passwordHash = hashPassword(pw); delete found.password;
    if (sql.prepare('SELECT 1 AS ok FROM users WHERE id=?').get(String(found.id))) writeOnePayload('users', found); else insertOperationalRecord('users', found);
    return { updated: true, user: { id: found.id, username: found.username, name: found.name, role: 'admin' } };
  })();
  const resetAdminPasswordWithRecovery = ({ recoveryCode, password }) => sql.transaction(() => {
    const pw = String(password || ''); if (pw.length < 4) throw new Error('كلمة المرور الجديدة يجب ألا تقل عن 4 أحرف');
    const found = readAdminRecord(); if (!found?.recoveryCodeHash) throw new Error('ملف الاستعادة غير مرتبط بهذا الحساب');
    const supplied = Buffer.from(hashRecoveryCode(recoveryCode), 'hex'), expected = Buffer.from(found.recoveryCodeHash, 'hex');
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) throw new Error('مفتاح الاستعادة غير صحيح');
    found.passwordHash = hashPassword(pw); delete found.password;
    if (sql.prepare('SELECT 1 AS ok FROM users WHERE id=?').get(String(found.id))) writeOnePayload('users', found); else insertOperationalRecord('users', found);
    addAudit({auditLog:[]}, 'admin_password_recovered', { userId: found.id });
    return { reset: true, username: found.username };
  })();
  const hasAdminRecoveryKey = () => !!readAdminRecord()?.recoveryCodeHash;
  const ensureAdminRecoveryCode = recoveryCode => sql.transaction(() => {
    const found = readAdminRecord(); if (!found) return { configured: false };
    if (!found.recoveryCodeHash) {
      found.recoveryCodeHash = hashRecoveryCode(recoveryCode);
      if (sql.prepare('SELECT 1 AS ok FROM users WHERE id=?').get(String(found.id))) writeOnePayload('users', found); else insertOperationalRecord('users', found);
    }
    return { configured: true, alreadyConfigured: !!found.recoveryCodeHash };
  })();

  const deleteMeasurementUnit = id => sql.transaction(() => {
    const state = loadState();
    if (!state) throw new Error('قاعدة البيانات غير مهيأة');

    const unit = (state.measurementUnits || [])
      .find(x => String(x.id) === String(id));

    if (!unit) throw new Error('وحدة القياس غير موجودة');

    const name = String(unit.name || '').trim();
    const normalized = name.toLowerCase();

    const usedInItems = sql.prepare(`
      SELECT 1 FROM items
      WHERE lower(trim(coalesce(json_extract(payload, '$.baseUnit'), ''))) = ?
         OR EXISTS (
           SELECT 1 FROM json_each(items.payload, '$.units') AS u
           WHERE lower(trim(coalesce(json_extract(u.value, '$.name'), ''))) = ?
         )
      LIMIT 1
    `).get(normalized, normalized);

    const usedInLines = Object.values(LINE_TABLES).some(table =>
      sql.prepare(`
        SELECT 1 FROM ${table}
        WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
           OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ?
        LIMIT 1
      `).get(normalized, normalized)
    );

    const usedInVoided = sql.prepare(`
      SELECT 1
      FROM voided_sales, json_each(voided_sales.payload, '$.items') AS j
      WHERE lower(trim(coalesce(json_extract(j.value, '$.unit'), ''))) = ?
         OR lower(trim(coalesce(json_extract(j.value, '$.unitName'), ''))) = ?
      LIMIT 1
    `).get(normalized, normalized);
    const usedInMaintenance = sql.prepare(`
      SELECT 1 FROM maintenance_parts
      WHERE lower(trim(coalesce(json_extract(payload, '$.unit'), ''))) = ?
         OR lower(trim(coalesce(json_extract(payload, '$.unitName'), ''))) = ? LIMIT 1
    `).get(normalized, normalized);
    const usedInQuotesOrHeld = ['quotations', 'held_sales'].some(table => sql.prepare(`
      SELECT 1 FROM ${table}, json_each(${table}.payload, '$.items') j
      WHERE lower(trim(coalesce(json_extract(j.value, '$.unit'), ''))) = ?
         OR lower(trim(coalesce(json_extract(j.value, '$.unitName'), ''))) = ? LIMIT 1
    `).get(normalized, normalized));

    if (usedInItems || usedInLines || usedInVoided || usedInMaintenance || usedInQuotesOrHeld) {
      throw new Error('لا يمكن حذف وحدة مستخدمة في أصناف أو فواتير سابقة');
    }

    state.measurementUnits = state.measurementUnits.filter(
      x => String(x.id) !== String(id)
    );

    sql.prepare('DELETE FROM measurement_units WHERE id = ?').run(String(id));

    addAudit(state, 'measurement_unit_deleted', { id: String(id), name });
    storeSnapshot(state);

    return state;
  })();

  // ---- Data reset (admin only) ---------------------------------------
  // scope 'transactions': removes every operational movement (sales, purchases, returns,
  // payments, cash, expenses, shifts, stocktakes, maintenance...) and keeps items, customers,
  // suppliers, categories, units, users and settings. Optionally zeroes item quantities.
  // scope 'all': additionally removes items, categories, customers, suppliers and technicians.
  // Users, settings and the units dictionary are never touched. A verified file backup is
  // taken first and the reset is aborted if that backup fails.
  const RESET_TRANSACTION_KEYS = ['sales','purchases','quotations','salesReturns','purchaseReturns','supplierPayments','customerPayments','cashMovements','stockMovements','cardTransactions','shifts','expenses','stocktakes','customerCredits','supplierCredits','voidedSales','maintenance'];
  const RESET_MASTER_KEYS = ['items','categories','suppliers','customers','technicians'];
  const resetData = (options = {}) => {
    const scope = options && options.scope;
    if (!['transactions', 'all'].includes(scope)) throw new Error('نطاق التصفير غير معروف');
    if (!options || options.confirm !== 'تصفير') throw new Error('كلمة التأكيد غير صحيحة');
    if (!sql.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('قاعدة البيانات غير مهيأة');
    const zeroStock = scope === 'transactions' && !!options.zeroStock;
    const backup = createBackup('before-reset');
    const keys = scope === 'all' ? [...RESET_TRANSACTION_KEYS, ...RESET_MASTER_KEYS] : RESET_TRANSACTION_KEYS;
    const counts = {};
    sql.transaction(() => {
      for (const t of [...Object.values(LINE_TABLES), 'maintenance_parts', 'supplier_payment_allocations', 'customer_payment_allocations', 'held_sales']) sql.exec(`DELETE FROM ${t}`);
      for (const key of keys) {
        counts[key] = sql.prepare(`SELECT COUNT(*) AS n FROM ${COLLECTIONS[key]}`).get().n;
        sql.exec(`DELETE FROM ${COLLECTIONS[key]}`);
      }
      if (scope === 'all') sql.exec("DELETE FROM app_sequences WHERE name='item_code'");
      if (zeroStock) {
        for (const row of sql.prepare('SELECT payload FROM items').all()) {
          const item = JSON.parse(row.payload); item.qty = 0; writeOnePayload('items', item);
        }
      }
      for (const key of Object.keys(collectionHashes)) delete collectionHashes[key];
      // addAudit only needs somewhere to push the entry; do not hydrate the whole database inside the reset transaction.
      const state = { auditLog: [] };
      addAudit(state, 'data_reset', { scope, zeroStock, counts, backup: backup && backup.file ? path.basename(backup.file) : null });
    })();
    for (const key of Object.keys(collectionHashes)) delete collectionHashes[key];
    return { reset: true, scope, zeroStock, counts, backupCreatedAt: backup && backup.createdAt };
  };

  const deleteCategory = id => sql.transaction(() => {
    assertOpenWorkday();
    const state=loadState();if(!state)throw new Error('قاعدة البيانات غير مهيأة');
    const category=state.categories.find(x=>String(x.id)===String(id));if(!category)throw new Error('القسم غير موجود');
    if(state.categories.some(x=>String(x.parentId||'')===String(id)))throw new Error('احذف الأقسام الفرعية أولًا');
    if(state.items.some(x=>String(x.catId||'')===String(id)||String(x.subId||'')===String(id)))throw new Error('القسم مستخدم في أصناف؛ انقل الأصناف لقسم آخر أولًا');
    state.categories=state.categories.filter(x=>String(x.id)!==String(id));sql.prepare('DELETE FROM categories WHERE id=?').run(String(id));
    addAudit(state,'category_deleted',{id,name:category.name});storeSnapshot(state);return state;
  })();

  // Monotonic-per-connection write counter: lets callers skip work when nothing changed.
  const changeCounter = () => sql.prepare('SELECT total_changes() AS n').get().n;
  const listBackups = () => {
    const files = listBackupFiles().map(f => ({ id: f.id, createdAt: new Date(f.id).toISOString() }));
    const legacy = sql.prepare('SELECT id,created_at AS createdAt FROM auto_backups ORDER BY id DESC').all();
    return [...files, ...legacy].sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
  };
  // Export verified local recovery points before an uninstall removes userData.
  const exportBackupStates = () => {
    const out = sql.prepare('SELECT id,created_at AS createdAt,payload,checksum FROM auto_backups ORDER BY id ASC').all().map(row => ({
      id: row.id, createdAt: row.createdAt, state: decode(row.payload, row.checksum)
    }));
    for (const f of listBackupFiles().reverse()) {
      const bk = new Database(f.full);
      try { const state = loadStateFrom(bk); if (state) out.push({ id: f.id, createdAt: new Date(f.id).toISOString(), state }); }
      finally { try { bk.close(); } catch {} }
    }
    return out;
  };
  const restoreLegacyBackup = id => sql.transaction(() => {
    const row = sql.prepare('SELECT payload,checksum FROM auto_backups WHERE id=?').get(Number(id));
    if (!row) return null;
    const restored = decode(row.payload, row.checksum);
    const currentState = loadState();
    if (currentState) {
      const currentPayload = encode(currentState), at = nowIso(), sum = checksum(currentPayload);
      sql.prepare('INSERT INTO auto_backups(created_at,payload,checksum) VALUES(?,?,?)').run(at, currentPayload, sum);
      sql.prepare('DELETE FROM auto_backups WHERE id NOT IN (SELECT id FROM auto_backups ORDER BY id DESC LIMIT ?)').run(backupLimit);
    }
    for (const key of Object.keys(COLLECTIONS)) {
      writeCollection(key, Array.isArray(restored[key]) ? restored[key] : []);
    }
    const settings = restored.settings && typeof restored.settings === 'object' ? restored.settings : {};
    sql.prepare(`INSERT INTO app_settings(id,payload,updated_at) VALUES(1,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at`).run(encode(settings), nowIso());
    const envelope = encode(slimEnvelope(restored)), at = nowIso(), sum = checksum(envelope);
    sql.prepare(`INSERT INTO app_state(id,payload,updated_at,checksum) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at,checksum=excluded.checksum`).run(envelope, at, sum);
    for (const key of Object.keys(collectionHashes)) delete collectionHashes[key];
    return restored;
  })();
  const restoreFileBackup = id => {
    const f = listBackupFiles().find(x => x.id === Number(id));
    if (!f) return null;
    verifyBackupSelf(f.full);
    // Safety copy of the current state first; abort the restore if it fails.
    createBackup('before-restore', f.id);
    sql.prepare('ATTACH DATABASE ? AS bk').run(f.full);
    try {
      const cols = (schema, table) => sql.prepare(`PRAGMA ${schema}.table_info(${table})`).all().map(c => c.name);
      const children = [...Object.values(LINE_TABLES), 'maintenance_parts', 'supplier_payment_allocations', 'customer_payment_allocations'];
      const parents = Object.values(COLLECTIONS);
      const copy = table => {
        const have = new Set(cols('bk', table));
        const shared = cols('main', table).filter(c => have.has(c));
        if (!shared.length) return;
        const list = shared.map(c => `"${c}"`).join(',');
        sql.exec(`INSERT INTO main.${table}(${list}) SELECT ${list} FROM bk.${table}`);
      };
      sql.transaction(() => {
        for (const t of children) sql.exec(`DELETE FROM main.${t}`);
        for (const t of parents) sql.exec(`DELETE FROM main.${t}`);
        for (const t of parents) copy(t);
        for (const t of children) copy(t);
        for (const t of ['app_settings', 'app_state', 'app_sequences']) { sql.exec(`DELETE FROM main.${t}`); copy(t); }
      })();
    } finally {
      try { sql.exec('DETACH DATABASE bk'); } catch {}
    }
    for (const key of Object.keys(collectionHashes)) delete collectionHashes[key];
    return loadState();
  };
  const verifyBackupSelf = file => {
    const bk = new Database(file);
    try {
      if (bk.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('النسخة المختارة تالفة ولا يمكن استعادتها');
      if (!bk.prepare('SELECT 1 AS ok FROM app_state WHERE id=1').get()) throw new Error('النسخة المختارة لا تحتوي على بيانات');
    } finally { try { bk.close(); } catch {} }
  };
  const restoreBackup = id => Number(id) >= FILE_ID_MIN ? restoreFileBackup(id) : restoreLegacyBackup(id);
  const info = () => {
    const counts = {};
    for (const [key, table] of Object.entries(COLLECTIONS)) counts[key] = sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    for (const table of [...Object.values(LINE_TABLES), 'maintenance_parts', 'supplier_payment_allocations', 'customer_payment_allocations'])
      counts[table] = sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    return { path: filename, integrity: sql.pragma('quick_check', { simple: true }), schemaVersion: 4, counts };
  };

  const version = sql.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version || 0;
  if (version < 1) sql.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(1,?)').run(nowIso());
  if (version < 2) sql.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(2,?)').run(nowIso());
  if (version < 3) sql.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(3,?)').run(nowIso());
  if (version < 4) sql.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(4,?)').run(nowIso());

  // One-time backfill for databases created by the previous snapshot-only build.
  // It is safe to repeat: it runs only when every operational table is empty.
  const legacyRow = sql.prepare('SELECT payload,checksum FROM app_state WHERE id=1').get();
  if (legacyRow) {
    const allOperationalTablesEmpty = Object.values(COLLECTIONS).every(table =>
      sql.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n === 0
    );
    if (allOperationalTablesEmpty) saveStateTx(decode(legacyRow.payload, legacyRow.checksum), { replace: true });
  }

    // Seed central measurement units while preserving legacy units.
  sql.transaction(() => {
    const existing = new Set(
      sql.prepare('SELECT payload FROM measurement_units').all()
        .map(x => { try { return String(JSON.parse(x.payload).name || '').trim().toLowerCase(); } catch { return ''; } })
        .filter(Boolean)
    );

    const names = new Map();
    const addName = value => {
      const name = String(value || '').trim();
      if (name && !names.has(name.toLowerCase())) {
        names.set(name.toLowerCase(), name);
      }
    };

    [
      'قطعة', 'عدد', 'زوج', 'طقم', 'علبة', 'كرتونة', 'باكت',
      'دستة', 'بكرة', 'لفة', 'رول', 'بستلة', 'جركن', 'شوال',
      'ملليمتر', 'سنتيمتر', 'متر', 'كيلومتر',
      'جرام', 'كيلو', 'طن', 'ملليلتر', 'لتر'
    ].forEach(addName);

    for (const row of sql.prepare('SELECT payload FROM items').all()) {
      try {
        const item = JSON.parse(row.payload);
        addName(item.baseUnit);
        (item.units || []).forEach(unit => addName(unit?.name));
      } catch {}
    }

    for (const table of Object.values(LINE_TABLES)) {
      for (const row of sql.prepare(`SELECT payload FROM ${table}`).all()) {
        try {
          const line = JSON.parse(row.payload);
          addName(line.unit);
          addName(line.unitName);
        } catch {}
      }
    }

    // Preserve units from voided invoice snapshots.
    for (const row of sql.prepare('SELECT payload FROM voided_sales').all()) {
      try {
        const sale = JSON.parse(row.payload);
        (sale.items || []).forEach(line => {
          addName(line?.unit);
          addName(line?.unitName);
        });
      } catch {}
    }
    for (const [key, name] of names) {
      if (existing.has(key)) continue;
      insertOperationalRecord('measurementUnits', {
        id: `MU-${crypto.randomBytes(8).toString('hex')}`,
        name,
        isActive: true,
        createdAt: nowIso()
      });
      existing.add(key);
    }
  })();
return { changeCounter, loadState, getItemRecord, saveState, replaceState, saveSettings, createBackup, createSale, listHeldSales, saveHeldSale, deleteHeldSale, createSaleReturn, updateSale, deleteSale, voidSale, removeOrArchiveItem, createPurchase, createPurchaseReturn, updatePurchase, deletePurchase, getDetailedProfitReport, createSupplierPayment, createCustomerPayment, createExpense, updateExpense, voidExpense, createCashMovement, reverseCashMovement, createCashCount, updateDepartmentOpening, createDepartmentTransfer, createCardTransaction, upsertRecord, saveMaintenanceRecord, deleteMaintenanceRecord, issueMaintenancePart, returnMaintenancePart, saveMaintenanceBilling, createStocktake, adjustStock, deleteCategory, deleteMeasurementUnit, resetData, setAuditActor, authenticateUser, updateAdminCredentials, resetAdminPasswordWithRecovery, ensureAdminRecoveryCode, hasAdminRecoveryKey, getAdminCredentials, hasAdmin, hasState, createAdmin, listBackups, exportBackupStates, restoreBackup, info, close: () => sql.close() };
}
module.exports = { openDatabase };
