(function(){
  if (window.__eaposProUpdateV3) return;
  window.__eaposProUpdateV3 = true;
  const $ = id => document.getElementById(id);
  const safe = value => typeof escapeHtml === 'function' ? escapeHtml(String(value ?? '')) : String(value ?? '');
  const today = () => new Date().toISOString().slice(0,10);
  const fmt = value => typeof money === 'function' ? money(Number(value)||0) : `${Number(value)||0} ج.م`;

  async function saveRecord(collection, record) {
    if (window.eaposNative?.upsertRecord) {
      db = normalizeDatabase(await window.eaposNative.upsertRecord(collection, record));
      return;
    }
    db[collection] ||= [];
    const index = db[collection].findIndex(row => String(row.id) === String(record.id));
    if (index >= 0) db[collection][index] = record; else db[collection].push(record);
    await persist();
  }

  // Remove any top hubs to preserve the classic native sidebar & original order
  $('eaposWorkCenters')?.remove();

  // Inject styles for clear, distinct items display across all screens
  const customStyles = document.createElement('style');
  customStyles.id = 'eaposItemClarityStyles';
  customStyles.textContent = `
    /* Clear, distinctive item styling */
    .item-code-badge { font-family: Consolas, monospace; font-weight: 700; color: #1e293b; background: #f1f5f9; padding: 3px 8px; border-radius: 6px; font-size: 13px; border: 1px solid #e2e8f0; display: inline-block; }
    .item-barcode-badge { font-family: Consolas, monospace; color: #64748b; font-size: 12px; }
    .item-name-text { font-weight: 700; color: #0f172a; font-size: 14px; }
    .item-cost-text { color: #b45309; font-weight: 600; font-size: 13px; }
    .item-price-text { color: #16a34a; font-weight: 800; font-size: 14px; }
    .item-limit-badge { color: #64748b; font-weight: 600; background: #f8fafc; padding: 2px 7px; border-radius: 4px; border: 1px solid #e2e8f0; }

    /* Stock level badges */
    .stock-badge { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; white-space: nowrap; }
    .stock-ok { background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; }
    .stock-low { background: #fef3c7; color: #b45309; border: 1px solid #fde68a; }
    .stock-out { background: #fee2e2; color: #dc2626; border: 1px solid #fecaca; }

    /* Quick items tiles */
    .quick-item-btn { padding: 9px 15px !important; font-size: 13px !important; font-weight: 700 !important; border-radius: 8px !important; background: #fff !important; border: 1.5px solid #cbd5e1 !important; color: #1e293b !important; box-shadow: 0 1px 2px rgba(0,0,0,0.05); transition: all 0.15s ease; cursor: pointer; }
    .quick-item-btn:hover { background: #eff6ff !important; border-color: #3b82f6 !important; color: #1d4ed8 !important; }

    /* Item details info button */
    .btn-item-info { cursor: pointer; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; width: 22px; height: 22px; background: #2563eb; color: #fff; border: none; font-weight: bold; font-size: 12px; margin-inline-end: 8px; vertical-align: middle; box-shadow: 0 1px 2px rgba(0,0,0,0.12); flex-shrink: 0; }
    .btn-item-info:hover { background: #1d4ed8; }

    /* Expanded quantity inputs across the whole program */
    .cart-qty-input, .p-qty-input, input[id*="Qty"], input[id*="qty"] {
      min-width: 75px !important;
      text-align: center !important;
      font-weight: 800 !important;
      font-size: 14px !important;
      padding: 4px 6px !important;
    }

    /* Direct purchase result items */
    .item-card-result { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid #f1f5f9; cursor: pointer; transition: background 0.15s ease; }
    .item-card-result:hover { background: #eff6ff; }
    .item-card-result:last-child { border-bottom: none; }
  `;
  document.head.appendChild(customStyles);

  // ==========================================
  // 1. إدارة فواتير الشراء المباشرة على الصفحة (Direct On-Page Purchases)
  // ==========================================
  window.directPCart = [];
  window.directEditingPurchaseId = null;

  window.searchDirectPurchase = function() {
    const raw = $('directPSearch')?.value?.trim() || '';
    const q = normSearch(raw);
    const resultsEl = $('directPResults');
    if (!resultsEl) return;
    if (!raw) {
      resultsEl.style.display = 'none';
      resultsEl.innerHTML = '';
      return;
    }
    const matches = (db.items || []).filter(x => normSearch(x.name + ' ' + x.code + ' ' + (x.barcode || '')).includes(q)).slice(0, 15);
    if (!matches.length) {
      resultsEl.innerHTML = `<div style="padding:12px;color:#64748b;text-align:center">لا يوجد صنف مطابق. <button type="button" class="btn small green" onclick="openNewItemDirect()">＋ إضافة صنف جديد باسم "${safe(raw)}"</button></div>`;
      resultsEl.style.display = 'block';
      return;
    }
    resultsEl.innerHTML = matches.map(it => `
      <div class="item-card-result p-search-item" onclick="addDirectPurchaseItem('${safe(it.id)}')">
        <div>
          <b style="font-size:14px;color:#0f172a;display:block">${safe(it.name)}</b>
          <small style="color:#64748b;font-family:monospace">كود: ${safe(it.code)} ${it.barcode ? `| باركود: ${safe(it.barcode)}` : ''}</small>
        </div>
        <div style="text-align:left">
          <span style="font-weight:700;color:#b45309;font-size:13px;display:block">تكلفة: ${fmt(it.cost)}</span>
          <span style="font-size:11px;font-weight:600;padding:2px 6px;border-radius:4px;${(it.qty||0)<=0?'background:#fee2e2;color:#dc2626':(it.qty||0)<=5?'background:#fef3c7;color:#b45309':'background:#dcfce7;color:#15803d'}">${(it.qty||0)<=0?'الرصيد: 0':`الرصيد: ${it.qty}`}</span>
        </div>
      </div>
    `).join('');
    resultsEl.style.display = 'block';
  };

  window.addDirectPurchaseItem = function(id) {
    const it = (db.items || []).find(x => String(x.id) === String(id));
    if (!it) return;
    window.directPCart ||= [];
    const existing = window.directPCart.find(x => String(x.id) === String(id));
    if (existing) {
      existing.qty = Number(existing.qty || 0) + 1;
    } else {
      const baseUnit = it.baseUnit || 'قطعة';
      window.directPCart.push({
        id: it.id,
        code: it.code,
        name: it.name,
        cost: Number(it.cost || 0),
        qty: 1,
        unit: baseUnit,
        unitFactor: 1,
        currentQty: Number(it.qty || 0),
        units: typeof window.getItemUnits === 'function' ? window.getItemUnits(it) : [{name:baseUnit,factor:1,cost:Number(it.cost||0)}]
      });
    }
    if ($('directPSearch')) $('directPSearch').value = '';
    if ($('directPResults')) $('directPResults').style.display = 'none';
    renderDirectPCart();
    const idx = window.directPCart.length - 1;
    setTimeout(() => {
      const qInput = document.getElementById(`pLineQty_${idx}`);
      if (qInput) { qInput.focus(); qInput.select(); }
    }, 50);
  };

  window.renderDirectPCart = function() {
    const tbody = $('directPCartRows');
    if (!tbody) return;
    const cart = window.directPCart || [];
    if (!cart.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="empty" style="padding:28px">لم يتم إضافة أصناف بعد. ابحث عن صنف بالأعلى لإضافته إلى الفاتورة.</td></tr>';
      updateDirectPurchaseTotals();
      return;
    }
    tbody.innerHTML = cart.map((x, i) => `
      <tr style="border-top:1px solid #f1f5f9">
        <td style="text-align:center"><span class="item-code-badge">${safe(x.code || '—')}</span></td>
        <td><b style="font-size:14px;color:#0f172a">${safe(x.name)}</b>${(x.units||[]).length>1?`<select style="margin-top:5px;max-width:150px;padding:4px" onchange="changeDirectPurchaseUnit(${i},this.value)">${x.units.map(u=>`<option value="${safe(u.name)}" ${u.name===x.unit?'selected':''}>${safe(u.name)} × ${u.factor}</option>`).join('')}</select>`:`<small class="muted" style="display:block">${safe(x.unit||'')}</small>`}</td>
        <td style="text-align:center"><span style="font-weight:600;color:#64748b">${safe(x.currentQty ?? 0)}</span></td>
        <td style="text-align:center">
          <input type="number" min="0" step="any" value="${x.cost}" id="pLineCost_${i}" style="width:105px;min-width:95px;text-align:center;font-size:14px;font-weight:700;color:#b45309;padding:4px 6px;border:1.5px solid #cbd5e1;border-radius:6px" onchange="updateDirectPurchaseLine(${i})" onkeydown="if(event.key==='Enter'){event.preventDefault();const next=document.getElementById('pLineQty_${i+1}');if(next){next.focus();next.select();}else{document.getElementById('directPSearch')?.focus();}}">
        </td>
        <td style="text-align:center">
          <div style="display:inline-flex;align-items:center;gap:3px">
            <button type="button" class="btn small" style="padding:2px 7px" onclick="directPCart[${i}].qty=Math.max(1,directPCart[${i}].qty-1);renderDirectPCart()">-</button>
            <input type="number" min="0.000001" step="any" value="${x.qty}" id="pLineQty_${i}" class="p-qty-input" style="width:75px;min-width:70px;text-align:center;font-size:14px;font-weight:800;padding:4px 6px;border:1.5px solid #cbd5e1;border-radius:6px" onchange="updateDirectPurchaseLine(${i})" onkeydown="if(event.key==='Enter'){event.preventDefault();document.getElementById('pLineCost_${i}')?.focus();document.getElementById('pLineCost_${i}')?.select();}">
            <button type="button" class="btn small" style="padding:2px 7px" onclick="directPCart[${i}].qty=directPCart[${i}].qty+1;renderDirectPCart()">+</button>
          </div>
        </td>
        <td style="text-align:center;font-weight:800;color:#1d4ed8">${fmt((Number(x.qty)||0) * (Number(x.cost)||0))}</td>
        <td style="text-align:center">
          <button type="button" class="btn small red" style="padding:4px 10px;font-weight:700;display:inline-flex;align-items:center;gap:3px" onclick="directPCart.splice(${i},1);renderDirectPCart()" title="حذف هذا الصنف من الفاتورة">🗑️ حذف</button>
        </td>
      </tr>
    `).join('');
    updateDirectPurchaseTotals();
  };

  window.changeDirectPurchaseUnit = function(i, name) {
    const line = window.directPCart?.[i]; if (!line) return;
    const unit = (line.units||[]).find(u => u.name === name); if (!unit) return;
    line.unit = unit.name; line.unitFactor = Number(unit.factor)||1;
    line.cost = Number(unit.cost)||Number(line.cost)||0;
    renderDirectPCart();
  };

  window.updateDirectPurchaseLine = function(i) {
    if (!window.directPCart || !window.directPCart[i]) return;
    const c = Math.max(0, Number($(`pLineCost_${i}`)?.value) || 0);
    const q = Math.max(0.000001, Number($(`pLineQty_${i}`)?.value) || 0.000001);
    window.directPCart[i].cost = c;
    window.directPCart[i].qty = q;
    renderDirectPCart();
  };

  window.updateDirectPurchaseTotals = function() {
    const cart = window.directPCart || [];
    const subtotal = Number(cart.reduce((sum, x) => sum + (Number(x.qty) || 0) * (Number(x.cost) || 0), 0).toFixed(2));
    const discountInput = $('directPDiscount');
    const discount = Math.max(0, Number(discountInput?.value) || 0);
    const total = Number(Math.max(0, subtotal - discount).toFixed(2));

    const pay = $('directPPay')?.value || 'نقدي';
    const paidInput = $('directPPaid');
    if (paidInput && !paidInput.dataset.userEdited) {
      paidInput.value = pay === 'آجل' ? 0 : total;
    }
    const rawPaid = Number(paidInput?.value) || 0;
    const paid = pay === 'نقدي' && (!paidInput?.dataset?.userEdited || rawPaid === 0) ? total : Math.min(Math.max(0, rawPaid), total);
    const due = Math.max(0, total - paid);

    const count = cart.length;
    const totalUnits = cart.reduce((sum, x) => sum + (Number(x.qty) || 0) * (Number(x.unitFactor)>0?Number(x.unitFactor):1), 0);
    if ($('directPCountDisplay')) $('directPCountDisplay').textContent = `${count} صنف (${totalUnits} قطعة)`;
    if ($('directPSubtotalDisplay')) $('directPSubtotalDisplay').textContent = fmt(subtotal);
    if ($('directPDiscountDisplay')) $('directPDiscountDisplay').textContent = fmt(discount);
    if ($('directPTotalDisplay')) $('directPTotalDisplay').textContent = fmt(total);
    if ($('directPPaidDisplay')) $('directPPaidDisplay').textContent = fmt(paid);
    if ($('directPDueDisplay')) $('directPDueDisplay').textContent = fmt(due);
  };

  window.clearDirectPurchase = function() {
    window.directPCart = [];
    window.directEditingPurchaseId = null;
    if ($('directPSearch')) $('directPSearch').value = '';
    if ($('directPResults')) $('directPResults').style.display = 'none';
    if ($('directPDiscount')) $('directPDiscount').value = '0';
    if ($('directPPaid')) { $('directPPaid').value = '0'; delete $('directPPaid').dataset.userEdited; }
    if ($('directPDate')) $('directPDate').value = today();
    if ($('directPPay')) $('directPPay').value = 'نقدي';
    if ($('directPurchaseTitle')) $('directPurchaseTitle').textContent = '📥 فاتورة شراء وتوريد بضاعة جديدة';
    if ($('directPEditIndicator')) $('directPEditIndicator').style.display = 'none';
    renderDirectPCart();
  };

  window.saveDirectPurchase = async function() {
    const arr = window.directPCart || [];
    if (!arr.length) return toast('أضف أصنافاً للفاتورة أولاً من شريط البحث بالأعلى');
    const sid = $('directPSupplier')?.value;
    if (!sid) return toast('حدد المورد أولاً');
    const subtotal = Number(arr.reduce((sum, x) => sum + (Number(x.qty) || 0) * (Number(x.cost) || 0), 0).toFixed(2));
    const discount = Math.max(0, Number($('directPDiscount')?.value) || 0);
    const total = Number(Math.max(0, subtotal - discount).toFixed(2));
    const pay = $('directPPay')?.value || 'نقدي';
    const rawPaid = Number($('directPPaid')?.value) || 0;
    const paid = pay === 'نقدي' && (!$('directPPaid')?.dataset?.userEdited || rawPaid === 0) ? total : Math.min(Math.max(0, rawPaid), total);
    const date = $('directPDate')?.value ? new Date($('directPDate').value + 'T12:00:00').toISOString() : new Date().toISOString();

    const editId = window.directEditingPurchaseId;
    if (editId) {
      const old = (db.purchases || []).find(p => String(p.id) === String(editId));
      if (!old) return toast('الفاتورة الأصلية غير موجودة');
      const updated = {
        ...old,
        supplierId: sid,
        date,
        items: arr.map(x => ({ id: x.id, name: x.name, cost: Number(x.cost), qty: Number(x.qty), unit: x.unit||'قطعة', unitFactor: Number(x.unitFactor)>0?Number(x.unitFactor):1 })),
        subtotal,
        discount,
        total,
        paid,
        pay
      };
      try {
        if (window.eaposNative?.updatePurchase) {
          await window.eaposNative.updatePurchase(updated);
        } else {
          const idx = db.purchases.findIndex(p => p.id === editId);
          if (idx >= 0) db.purchases[idx] = updated;
          await persist();
        }
        if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
        clearDirectPurchase();
        renderAll();
        toast('تم حفظ تعديلات فاتورة الشراء وتحديث المخزن والخزنة بنجاح');
      } catch (err) {
        toast('تعذر تعديل فاتورة الشراء: ' + err.message);
      }
    } else {
      const p = {
        id: nextId('P', db.purchases || []),
        supplierId: sid,
        date,
        items: arr.map(x => ({ id: x.id, name: x.name, cost: Number(x.cost), qty: Number(x.qty), unit: x.unit||'قطعة', unitFactor: Number(x.unitFactor)>0?Number(x.unitFactor):1 })),
        subtotal,
        discount,
        total,
        paid,
        returned: 0,
        pay
      };
      try {
        if (window.eaposNative?.createPurchase) {
          await window.eaposNative.createPurchase(p);
        } else {
          arr.forEach(x => { const it = db.items.find(a => a.id === x.id); if (it) it.qty += x.qty; });
          db.purchases ||= []; db.purchases.push(p);
          if (paid > 0) {
            db.cashMovements ||= [];
            db.cashMovements.push({
              id: nextId('CASH', db.cashMovements),
              direction: 'out',
              amount: paid,
              description: 'دفعة نقدية عند شراء بضاعة',
              ref: p.id,
              date
            });
            db.supplierPayments ||= [];
            db.supplierPayments.push({
              id: nextId('SPAY', db.supplierPayments),
              supplierId: sid,
              amount: paid,
              date,
              note: 'مدفوع عند تسجيل الفاتورة',
              initial: true,
              allocations: [{ invoiceId: p.id, amount: paid }]
            });
          }
          await persist();
        }
        if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
        const savedCount = arr.length;
        const savedUnits = arr.reduce((s, x) => s + (Number(x.qty) || 0), 0);
        clearDirectPurchase();
        renderAll();
        toast(`تم حفظ فاتورة الشراء بنجاح! عدد الأصناف: ${savedCount} (إجمالي القطع: ${savedUnits})`);
      } catch (err) {
        toast('تعذر حفظ فاتورة الشراء: ' + err.message);
      }
    }
  };

  window.openNewItemDirect = function() {
    const nextCode = typeof uniqueItemCode === 'function' ? uniqueItemCode() : String(Date.now()).slice(-8);
    const barcode = '2' + String(Date.now()).slice(-12);
    modal('تعريف صنف جديد في المخزن', `<div class="formgrid">
      ${field('اسم الصنف *', 'iNameDirect', 'اسم الصنف الجديد')}
      ${field('كود الصنف (تلقائي)', 'iCodeDirect', '', 'text', nextCode)}
      ${field('الباركود', 'iBarcodeDirect', '', 'text', barcode)}
      ${field('سعر الشراء (التكلفة) *', 'iCostDirect', '0', 'number')}
      ${field('سعر البيع للجمهور *', 'iPriceDirect', '0', 'number')}
      ${field('حد التنبيه الأدنى', 'iMinDirect', '5', 'number', 5)}
    </div>`, `<button class="btn" onclick="closeModal()">إلغاء</button><button class="btn primary" onclick="saveNewItemDirect()">حفظ وإدراج في فاتورة الشراء</button>`);
  };

  window.saveNewItemDirect = async function() {
    const name = $('iNameDirect')?.value?.trim();
    if (!name) return toast('اسم الصنف مطلوب');
    const cost = Math.max(0, Number($('iCostDirect')?.value) || 0);
    const price = Math.max(0, Number($('iPriceDirect')?.value) || 0);
    const min = Math.max(0, Number($('iMinDirect')?.value) || 0);
    const code = $('iCodeDirect')?.value?.trim() || String(Date.now()).slice(-8);
    const barcode = $('iBarcodeDirect')?.value?.trim() || ('2' + String(Date.now()).slice(-12));

    const newItem = {
      id: nextId('IT', db.items || []),
      name, code, barcode, cost, price, min, qty: 0
    };

    try {
      if (window.eaposNative?.upsertRecord) {
        db = normalizeDatabase(await window.eaposNative.upsertRecord('items', newItem));
      } else {
        db.items ||= [];
        db.items.push(newItem);
        await persist();
      }
      closeModal();
      window.addDirectPurchaseItem(newItem.id);
      renderItems();
      toast('تمت إضافة الصنف الجديد وإدراجه فورياً في فاتورة الشراء');
    } catch (err) {
      toast('تعذر حفظ الصنف: ' + err.message);
    }
  };

  window.editPurchase = function(id) {
    const p = (db.purchases || []).find(x => String(x.id) === String(id));
    if (!p) return toast('الفاتورة غير موجودة');
    go('purchases');
    window.directEditingPurchaseId = p.id;
    window.directPCart = (p.items || []).map(x => {
      const it = (db.items || []).find(a => String(a.id) === String(x.id));
      return {
        id: x.id,
        code: it?.code || '',
        name: x.name,
        cost: Number(x.cost || 0),
        qty: Number(x.qty || 1),
        currentQty: Number(it?.qty || 0)
      };
    });
    if ($('directPSupplier')) $('directPSupplier').value = p.supplierId;
    if ($('directPDate')) $('directPDate').value = String(p.date || '').slice(0, 10);
    if ($('directPPay')) $('directPPay').value = p.pay || (p.total <= p.paid ? 'نقدي' : 'آجل');
    if ($('directPPaid')) { $('directPPaid').value = p.paid || 0; $('directPPaid').dataset.userEdited = '1'; }
    if ($('directPDiscount')) $('directPDiscount').value = p.discount || 0;
    if ($('directPurchaseTitle')) $('directPurchaseTitle').textContent = `✏️ تعديل فاتورة شراء — رقم: ${p.id}`;
    if ($('directPEditIndicator')) {
      $('directPEditIndicator').style.display = 'inline';
      if ($('directPEditId')) $('directPEditId').textContent = p.id;
    }
    renderDirectPCart();
    document.getElementById('directPurchasePanel')?.scrollIntoView({ behavior: 'smooth' });
  };

  openPurchase = function(editId = null) {
    go('purchases');
    if (editId) editPurchase(editId);
    else {
      clearDirectPurchase();
      document.getElementById('directPurchasePanel')?.scrollIntoView({ behavior: 'smooth' });
    }
  };

  window.deletePurchaseRecord = async function(id) {
    if (!confirm(`هل أنت متأكد من حذف فاتورة الشراء رقم (${id}) بالكامل؟\nسيتم خصم الأصناف من المخزن وإلغاء حركات الخزنة والمورد المرتبطة بها نهائياً.`)) return;
    try {
      let done = false;
      if (window.eaposNative?.deletePurchase) {
        try {
          await window.eaposNative.deletePurchase(id);
          done = true;
        } catch (nativeErr) {
          if (String(nativeErr?.message || '').includes('فاتورة الشراء غير موجودة')) {
            const p = (db.purchases || []).find(x => String(x.id) === String(id));
            if (p) {
              (p.items || []).forEach(x => {
                const it = (db.items || []).find(a => String(a.id) === String(x.id));
                if (it) it.qty = Math.max(0, (Number(it.qty) || 0) - (Number(x.qty) || 0));
              });
              db.purchases = (db.purchases || []).filter(x => String(x.id) !== String(id));
            }
            db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
            db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
            db.supplierPayments = (db.supplierPayments || []).filter(sp => String(sp.ref) !== String(id) && !(Array.isArray(sp.allocations) && sp.allocations.some(a => String(a.invoiceId) === String(id))));
            await persist();
            done = true;
          }
          if (!done) throw nativeErr;
        }
      } else {
        const p = (db.purchases || []).find(x => String(x.id) === String(id));
        if (p) {
          (p.items || []).forEach(x => {
            const it = (db.items || []).find(a => String(a.id) === String(x.id));
            if (it) it.qty = Math.max(0, (Number(it.qty) || 0) - (Number(x.qty) || 0));
          });
          db.purchases = (db.purchases || []).filter(x => String(x.id) !== String(id));
        }
        db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
        db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
        db.supplierPayments = (db.supplierPayments || []).filter(sp => String(sp.ref) !== String(id) && !(Array.isArray(sp.allocations) && sp.allocations.some(a => String(a.invoiceId) === String(id))));
        await persist();
      }
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
      db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
      renderAll();
      toast('تم حذف فاتورة الشراء وخصم الأصناف من المخزن وإلغاؤها من الخزنة بدون أثر');
    } catch (err) {
      toast('تعذر حذف فاتورة الشراء: ' + err.message);
    }
  };

  renderPurchases = function() {
    let q = normSearch($('purchasesSearch')?.value || '');
    let a = (db.purchases || []).filter(p => normSearch(p.id + ' ' + (db.suppliers?.find(s => s.id === p.supplierId)?.name || '')).includes(q) && (typeof dateIn === 'function' ? dateIn(p.date, 'purchasesFrom', 'purchasesTo') : true));
    const rows = a.slice().sort((x, y) => String(y.date).localeCompare(String(x.date)));
    const hr = $('purchaseRows')?.closest('table')?.tHead?.rows?.[0];
    if (hr) {
      while (hr.cells.length > 9) hr.deleteCell(-1);
    }
    if ($('purchaseRows')) {
      $('purchaseRows').innerHTML = rows.map(p => {
        const itCount = (p.items || []).length;
        const totalUnits = (p.items || []).reduce((s, x) => s + (Number(x.qty) || 0), 0);
        return `<tr>
          <td><b>${safe(p.id)}</b></td>
          <td>${safe(db.suppliers?.find(s => s.id === p.supplierId)?.name || '—')}</td>
          <td>${new Date(p.date).toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</td>
          <td style="text-align:center"><span style="background:#f1f5f9;color:#0f172a;font-weight:700;padding:2px 8px;border-radius:6px;font-size:12px">${itCount} صنف (${totalUnits} ق)</span></td>
          <td>
            <b>${fmt(p.total)}</b>
            ${p.discount > 0 ? `<div style="font-size:11px;color:#dc2626;font-weight:600">خصم: ${fmt(p.discount)}</div>` : ''}
          </td>
          <td>${fmt(p.paid)}</td>
          <td><span style="font-weight:700;color:${(p.total - p.paid - (p.returned || 0))>0?'#dc2626':'#16a34a'}">${fmt(p.total - p.paid - (p.returned || 0))}</span></td>
          <td><span class="tag ${p.total <= p.paid ? 'green' : 'orange'}">${p.total <= p.paid ? 'مدفوع' : 'آجل / جزئي'}</span></td>
          <td style="white-space:nowrap">
            <button class="btn small" onclick="showPurchaseDetails('${safe(p.id)}')">عرض</button>
            <button class="btn small" onclick="editPurchase('${safe(p.id)}')">تعديل</button>
            <button class="btn small" onclick="printPurchase('${safe(p.id)}')">طباعة</button>
            <button class="btn small primary" onclick="openPurchaseReturn('${safe(p.id)}')">مرتجع</button>
            <button class="btn small red" onclick="deletePurchaseRecord('${safe(p.id)}')">حذف</button>
          </td>
        </tr>`;
      }).join('') || '<tr><td colspan="9" class="empty">لا توجد فواتير شراء مسجلة</td></tr>';
    }

    if ($('directPSupplier')) {
      const cur = $('directPSupplier').value;
      $('directPSupplier').innerHTML = (db.suppliers || []).map(s => `<option value="${s.id}" ${s.id===cur?'selected':''}>${safe(s.name)}</option>`).join('') || '<option value="">لا يوجد موردين — أضف مورد جديد</option>';
    }
  };

  window.printPurchase = function(id) {
    const p = (db.purchases || []).find(x => String(x.id) === String(id));
    if (!p) return toast('فاتورة الشراء غير موجودة');
    const sp = (db.suppliers || []).find(s => String(s.id) === String(p.supplierId));
    const st = db.settings || {};
    const esc = safe;
    const subtotal = Number(p.subtotal || (p.items || []).reduce((s, x) => s + (Number(x.qty) || 0) * (Number(x.cost) || 0), 0));
    const discount = Number(p.discount || 0);

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'EaPOS')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:14px;font-weight:bold;background:#f1f5f9;padding:4px;border-radius:4px">فاتورة مشتريات توريد</div>
        <div style="font-size:11px">رقم الفاتورة: <b>${esc(p.id)}</b> | التاريخ: <b>${new Date(p.date).toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</b></div>
        <div style="font-size:12px;margin-top:4px">المورد: <b>${esc(sp ? sp.name : '—')}</b></div>
      </div>

      <table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:11px">
        <thead>
          <tr style="background:#eee">
            <th style="border:1px solid #333;padding:4px;text-align:right">الصنف</th>
            <th style="border:1px solid #333;padding:4px;width:35px;text-align:center">الكمية</th>
            <th style="border:1px solid #333;padding:4px;width:55px;text-align:left">سعر الشراء</th>
            <th style="border:1px solid #333;padding:4px;width:60px;text-align:left">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${(p.items || []).map(x => `<tr>
            <td style="border:1px solid #333;padding:4px;text-align:right">${esc(x.name)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:center;font-weight:bold">${esc(x.qty)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:left">${fmt(x.cost)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:left">${fmt(x.qty * x.cost)}</td>
          </tr>`).join('')}
        </tbody>
      </table>

      <div style="border:2px solid #000;padding:8px;border-radius:6px;background:#fafafa;margin:8px 0;font-size:12px;line-height:1.6">
        <div style="display:flex;justify-content:space-between"><span>المجموع قبل الخصم:</span><b>${fmt(subtotal)}</b></div>
        ${discount > 0 ? `<div style="display:flex;justify-content:space-between;color:#dc2626"><span>قيمة الخصم:</span><b>-${fmt(discount)}</b></div>` : ''}
        <div style="display:flex;justify-content:space-between"><span>صافي الفاتورة:</span><b>${fmt(p.total)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>المدفوع نقداً:</span><b>${fmt(p.paid)}</b></div>
        <div style="display:flex;justify-content:space-between;border-top:1px dashed #777;padding-top:4px;margin-top:4px;font-size:13px">
          <span><b>المتبقي في حساب المورد:</b></span>
          <b style="color:${(p.total - p.paid - (p.returned || 0)) > 0 ? '#dc2626' : '#16a34a'}">${fmt(p.total - p.paid - (p.returned || 0))}</b>
        </div>
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'فاتورة شراء ' + p.id);
  };

  window.showPurchaseDetails = function(id) {
    const p = (db.purchases || []).find(x => String(x.id) === String(id));
    if (!p) return toast('فاتورة الشراء غير موجودة');
    const supplier = (db.suppliers || []).find(s => String(s.id) === String(p.supplierId));
    const rows = (p.items || []).map(x => `<tr>
      <td>${safe(x.name)}</td>
      <td style="text-align:center">${x.qty}</td>
      <td>${fmt(x.cost)}</td>
      <td>${fmt(x.qty * x.cost)}</td>
    </tr>`).join('');
    const subtotal = Number(p.subtotal || (p.items || []).reduce((s, x) => s + (Number(x.qty) || 0) * (Number(x.cost) || 0), 0));
    const discount = Number(p.discount || 0);
    const due = Math.max(0, Number(p.total || 0) - Number(p.returned || 0) - Number(p.paid || 0));

    modal('تفاصيل فاتورة الشراء ' + p.id, `
      <p>المورد: <b>${safe(supplier?.name || '—')}</b> — التاريخ: ${new Date(p.date).toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</p>
      <div class="tablewrap">
        <table>
          <thead>
            <tr><th>الصنف</th><th style="text-align:center">الكمية</th><th>سعر الشراء</th><th>الإجمالي</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="totals" style="font-size:14px;line-height:1.8">
        <p>المجموع قبل الخصم: <b>${fmt(subtotal)}</b></p>
        ${discount > 0 ? `<p style="color:#dc2626">قيمة الخصم: <b>-${fmt(discount)}</b></p>` : ''}
        <p>صافي الفاتورة (الإجمالي): <b>${fmt(p.total)}</b></p>
        <p>المدفوع: <b>${fmt(p.paid)}</b></p>
        <p>المرتجع: <b>${fmt(p.returned || 0)}</b></p>
        <p>المتبقي في حساب المورد: <b>${fmt(due)}</b></p>
      </div>`,
      `<button class="btn" onclick="closeModal()">إغلاق</button>
       <button class="btn" onclick="printPurchase('${safe(p.id)}')">طباعة</button>
       ${due > 0 ? `<button class="btn primary" onclick="closeModal();supplierPayment('${safe(p.supplierId)}')">تسجيل دفعة</button>` : ''}`
    );
  };

  // ==========================================
  // 2. نقطة البيع وفواتير البيع (Product info '!', Edit/Delete sales, smart customer autocomplete)
  // ==========================================
  window.showProductDetails = function(id) {
    const item = (db.items || []).find(x => String(x.id) === String(id));
    if (!item) return toast('الصنف غير موجود');
    const cat = (db.categories || []).find(c => c.id === item.catId)?.name || 'عام';
    modal(`تفاصيل المنتج — ${safe(item.name)}`, `
      <div style="background:#f8fafc;padding:16px;border-radius:10px;border:1px solid #e2e8f0;margin-bottom:12px">
        <h3 style="margin-top:0;color:#1d4ed8;font-size:18px">${safe(item.name)}</h3>
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px;font-size:13px">
          <div><b>كود الصنف:</b> <span class="item-code-badge">${safe(item.code || '—')}</span></div>
          <div><b>الباركود:</b> <code>${safe(item.barcode || '—')}</code></div>
          <div><b>القسم / التصنيف:</b> ${safe(cat)}</div>
          <div><b>الرصيد المتاح بالمخزن:</b> <b style="font-size:15px;color:${(item.qty||0)<=Number(item.alertLimit||item.min||0)?'#dc2626':'#16a34a'}">${safe(item.qty || 0)}</b></div>
          <div><b>سعر الشراء (التكلفة):</b> <span style="color:#b45309;font-weight:700">${fmt(item.cost || 0)}</span></div>
          <div><b>سعر البيع للجمهور:</b> <span style="color:#16a34a;font-weight:800;font-size:15px">${fmt(item.price || 0)}</span></div>
          <div><b>حد التنبيه الأدنى:</b> ${safe(item.alertLimit || item.min || 0)}</div>
        </div>
      </div>
    `, `<button class="btn" onclick="closeModal()">إغلاق</button><button class="btn primary" onclick="addCart('${safe(item.id)}'); closeModal();">＋ إضافة إلى سلة البيع</button>`);
  };

  searchSale = function() {
    let raw = $('saleSearch')?.value?.trim() || '', q = normSearch(raw);
    if (!raw) { if ($('saleResults')) $('saleResults').innerHTML = ''; return; }
    let exact = db.items?.find(x => raw && (String(x.barcode||'').trim()===raw || String(x.code||'').trim()===raw));
    if (exact) { addCart(exact.id); return; }
    let arr = (db.items || []).filter(x => normSearch(x.name + ' ' + x.code + ' ' + (x.barcode || '')).includes(q)).slice(0, 12);
    if (!$('saleResults')) return;
    $('saleResults').innerHTML = arr.map(x => `
      <div class="sale-search-item" style="display:inline-flex;align-items:center;background:#fff;border:1.5px solid #cbd5e1;border-radius:8px;padding:6px 12px;margin:3px;cursor:pointer;box-shadow:0 1px 3px rgba(0,0,0,0.05)" onclick="addCart('${safe(x.id)}')">
        <b style="font-size:14px;color:#0f172a">${safe(x.name)}</b>
        <span style="font-family:monospace;color:#64748b;margin-inline-start:8px;font-size:12px">كود: ${safe(x.code)}</span>
        <span style="color:#16a34a;font-weight:800;font-size:14px;margin-inline-start:12px">${fmt(x.price)}</span>
        <span style="font-size:11px;font-weight:700;padding:2px 7px;border-radius:6px;margin-inline-start:8px;${(x.qty||0)<=0?'background:#fee2e2;color:#dc2626':(x.qty||0)<=5?'background:#fef3c7;color:#b45309':'background:#dcfce7;color:#15803d'}">${(x.qty||0)<=0?'نفد':`متاح ${safe(x.qty)}`}</span>
      </div>
    `).join('') || '<span class="muted">لا توجد نتائج مطابقة</span>';
  };

  renderQuickItems = function() {
    if (!$('quickItems')) return;
    $('quickItems').innerHTML = (db.items || []).slice(0, 16).map(x => `
      <button class="btn small quick-item-btn" type="button" onclick="addCart('${safe(x.id)}')">
        <span>${safe(x.name)}</span>
        <span style="color:#16a34a;margin-inline-start:6px">${fmt(x.price)}</span>
      </button>
    `).join('') || '<span class="muted">أضف أصنافًا لتظهر هنا</span>';
  };

  // Enhanced clear items table display in `#items` screen with direct delete option
  function applyItemPagination() {
    const rowsHost = $('itemRows');
    if (!rowsHost || !window.__itemPagination) return;
    const trs = Array.from(rowsHost.querySelectorAll('tr'));
    if (!trs.length || (trs.length === 1 && trs[0].querySelector('.empty'))) {
      const existingBar = $('itemPaginationBar');
      if (existingBar) existingBar.style.display = 'none';
      return;
    }
    const state = window.__itemPagination;
    const total = trs.length;
    const pageSize = state.pageSize === 'all' ? total : Number(state.pageSize) || 25;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * pageSize;
    const end = Math.min(start + pageSize, total);
    trs.forEach((tr, idx) => {
      tr.style.display = (idx >= start && idx < end) ? '' : 'none';
    });
    let bar = $('itemPaginationBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'itemPaginationBar';
      bar.style.cssText = 'display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding:10px 14px; background:#f8fafc; border-top:1px solid #e2e8f0; margin-top:4px; font-size:12px; border-radius: 0 0 8px 8px';
      rowsHost.closest('.tablewrap')?.after(bar);
    }
    bar.style.display = 'flex';
    bar.innerHTML = '<div style="display:flex; align-items:center; gap:8px">' +
      '<span>عرض <b>' + (total ? start + 1 : 0) + '</b> إلى <b>' + end + '</b> من إجمالي <b>' + (typeof formatDigits==='function'?formatDigits(total):total) + '</b> صنف</span>' +
      '<select id="itemPageSizeSelect" style="padding:2px 6px; font-size:11px; border-radius:4px; border:1px solid #cbd5e1" onchange="window.__itemPagination.pageSize=this.value===\x27all\x27?\x27all\x27:Number(this.value); window.__itemPagination.page=1; renderItems();">' +
        '<option value="25" ' + (state.pageSize === 25 ? 'selected' : '') + '>25 صنف في الصفحة</option>' +
        '<option value="50" ' + (state.pageSize === 50 ? 'selected' : '') + '>50 صنف في الصفحة</option>' +
        '<option value="100" ' + (state.pageSize === 100 ? 'selected' : '') + '>100 صنف في الصفحة</option>' +
        '<option value="all" ' + (state.pageSize === 'all' ? 'selected' : '') + '>عرض كافة الأصناف</option>' +
      '</select>' +
    '</div>' +
    '<div style="display:flex; align-items:center; gap:4px">' +
      '<button type="button" class="btn small" ' + (state.page <= 1 ? 'disabled' : '') + ' onclick="window.__itemPagination.page--; renderItems();" style="padding:3px 10px">« السابق</button>' +
      '<span style="padding:0 8px; font-weight:bold">صفحة ' + (typeof formatDigits==='function'?formatDigits(state.page):state.page) + ' من ' + (typeof formatDigits==='function'?formatDigits(totalPages):totalPages) + '</span>' +
      '<button type="button" class="btn small" ' + (state.page >= totalPages ? 'disabled' : '') + ' onclick="window.__itemPagination.page++; renderItems();" style="padding:3px 10px">التالي »</button>' +
    '</div>';
  }

  renderItems = function() {
    if (typeof _ensureItemsUI === 'function') _ensureItemsUI();
    const q = normSearch($('itemSearch')?.value || '');
    const cf = $('itemCatFilter')?.value || '';
    const rows = (db.items || []).filter(x => {
      if (x.archived) return false;
      if (cf && x.catId !== cf && x.subId !== cf) return false;
      const cat = typeof catPath === 'function' ? catPath(x) : '';
      const text = [x.name, x.code, x.barcode, cat].filter(Boolean).join(' ');
      return normSearch(text).includes(q);
    });

    let filtered = rows;
    if (window.__filterLowStockOnly) {
      filtered = filtered.filter(x => Number.isFinite(Number(x.alertLimit || x.min)) ? Number(x.qty) <= Number(x.alertLimit || x.min) : Number(x.qty) <= 0);
    }

    const tbody = $('itemRows');
    if (!tbody) return;
    tbody.innerHTML = filtered.map(x => {
      const min = Number(x.alertLimit || x.min || 0);
      const qty = Number(x.qty || 0);
      const stockBadge = qty <= 0
        ? `<span class="stock-badge stock-out">نفد (0)</span>`
        : qty <= min
        ? `<span class="stock-badge stock-low">⚠️ ${qty} قليل</span>`
        : `<span class="stock-badge stock-ok">${qty} ✓</span>`;
      const cat = typeof catPath === 'function' ? catPath(x) : ((db.categories || []).find(c => c.id === x.catId)?.name || 'غير مصنف');
      return `<tr>
        <td style="text-align:center"><span class="item-code-badge">${safe(x.code)}</span></td>
        <td style="text-align:center"><span class="item-barcode-badge">${safe(x.barcode || '—')}</span></td>
        <td><span class="item-name-text">${safe(x.name)}</span></td>
        <td style="text-align:center"><span style="background:#f1f5f9;color:#475569;font-weight:600;padding:2px 8px;border-radius:4px;font-size:12px">${safe(cat)}</span></td>
        <td style="text-align:center"><span class="item-cost-text">${fmt(x.cost)}</span></td>
        <td style="text-align:center"><span class="item-price-text">${fmt(x.price)}</span></td>
        <td style="text-align:center">${stockBadge}</td>
        <td style="text-align:center"><span class="item-limit-badge">${min}</span></td>
        <td style="text-align:center;white-space:nowrap">
          <button class="btn small" onclick="openItem(db.items.find(a=>a.id==='${safe(x.id)}'))">تعديل</button>
          <button class="btn small" onclick="printLabel('${safe(x.id)}')">باركود</button>
          <button class="btn small primary" onclick="showProductDetails('${safe(x.id)}')">تفاصيل !</button>
          <button class="btn small red" onclick="deleteItem('${safe(x.id)}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="9" class="empty">لا توجد أصناف في المخزن — اضغط إضافة صنف بالأعلى</td></tr>';

    if (typeof renderInventorySummary === 'function') renderInventorySummary();
    if (typeof renderStockLedger === 'function' && $('stockLedgerRows')) renderStockLedger();
    applyItemPagination();
  };

  // Smart Customer Search & Autocomplete in POS
  function setupCustomerAutocomplete() {
    const custInput = $('saleCustomer');
    if (!custInput || custInput.dataset.autocompleteAttached) return;
    custInput.dataset.autocompleteAttached = '1';

    let dropdown = $('saleCustomerDropdown');
    if (!dropdown) {
      dropdown = document.createElement('div');
      dropdown.id = 'saleCustomerDropdown';
      dropdown.style.cssText = 'position:absolute;z-index:999;background:#fff;border:1px solid #cbd5e1;border-radius:8px;box-shadow:0 10px 15px -3px rgba(0,0,0,0.1);max-height:220px;overflow-y:auto;display:none;width:100%;font-size:13px';
      custInput.parentNode.style.position = 'relative';
      custInput.parentNode.appendChild(dropdown);
    }

    let badge = $('saleCustomerBadge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'saleCustomerBadge';
      badge.style.cssText = 'margin-top:6px;font-size:12px;display:none;padding:5px 8px;border-radius:6px;background:#eff6ff;color:#1e40af;border:1px solid #bfdbfe';
      custInput.parentNode.appendChild(badge);
    }

    const updateBadge = (cust) => {
      if (!cust) { badge.style.display = 'none'; return; }
      const dueInfo = typeof customerDueByName === 'function' ? customerDueByName(cust.name) : { due: 0 };
      badge.innerHTML = `👤 <b>${safe(cust.name)}</b> ${cust.phone ? `| هاتف: ${safe(cust.phone)}` : ''} | المتبقي عليه: <b style="color:${dueInfo.due>0?'#dc2626':'#16a34a'}">${fmt(dueInfo.due)}</b>`;
      badge.style.display = 'block';
    };

    custInput.addEventListener('input', () => {
      const q = custInput.value.trim().toLowerCase();
      if (!q || q === 'عميل نقدي' || q === 'نقدي') {
        dropdown.style.display = 'none';
        badge.style.display = 'none';
        return;
      }
      const matches = (db.customers || []).filter(c => (c.name || '').toLowerCase().includes(q) || (c.phone || '').includes(q));
      if (!matches.length) {
        dropdown.innerHTML = `<div style="padding:8px 10px;color:#64748b">لا يوجد عميل مسجل بهذا الاسم/الرقم. <button type="button" class="btn small primary" style="padding:2px 8px;margin-right:8px" onclick="openCustomer({name:'${safe(custInput.value)}'})">＋ إضافة كعميل جديد</button></div>`;
        dropdown.style.display = 'block';
        return;
      }
      dropdown.innerHTML = matches.map(c => {
        const dueInfo = typeof customerDueByName === 'function' ? customerDueByName(c.name) : { due: 0 };
        return `<div class="cust-opt" style="padding:8px 10px;cursor:pointer;border-bottom:1px solid #f1f5f9;display:flex;justify-content:space-between;align-items:center" data-name="${safe(c.name)}">
          <div><b>${safe(c.name)}</b> ${c.phone ? `<small class="muted">(${safe(c.phone)})</small>` : ''}</div>
          <span style="font-size:11px;color:${dueInfo.due>0?'#dc2626':'#16a34a'}">${dueInfo.due>0?`مستحق: ${fmt(dueInfo.due)}`:'خالص'}</span>
        </div>`;
      }).join('');
      dropdown.style.display = 'block';
      dropdown.querySelectorAll('.cust-opt').forEach(el => {
        el.addEventListener('click', () => {
          const name = el.dataset.name;
          custInput.value = name;
          dropdown.style.display = 'none';
          const cust = (db.customers || []).find(c => c.name === name);
          updateBadge(cust);
        });
      });
    });

    document.addEventListener('click', e => {
      if (!custInput.contains(e.target) && !dropdown.contains(e.target)) dropdown.style.display = 'none';
    });
  }
  setupCustomerAutocomplete();

  // Edit & Delete Sales Invoices
  window.editSale = function(id) {
    const sale = (db.sales || []).find(s => String(s.id) === String(id));
    if (!sale) return toast('فاتورة البيع غير موجودة');
    const hasReturn = (db.salesReturns || []).some(r => String(r.saleId) === String(id));
    if (hasReturn) return toast('لا يمكن تعديل فاتورة مرتبط بها مرتجع مبيعات');

    let items = (sale.items || []).map(x => ({ ...x }));
    modal(`تعديل فاتورة بيع — ${sale.id}`, `
      <div class="formgrid">
        ${field('اسم العميل', 'editSaleCustomer', '', 'text', sale.customer || 'عميل نقدي')}
        ${field('تاريخ الفاتورة', 'editSaleDate', '', 'date', String(sale.date || '').slice(0, 10))}
        <div class="field"><label>طريقة الدفع</label><select id="editSalePay"><option value="نقدي" ${sale.pay==='نقدي'?'selected':''}>نقدي</option><option value="فيزا" ${sale.pay==='فيزا'?'selected':''}>فيزا</option><option value="آجل" ${sale.pay==='آجل'?'selected':''}>آجل</option></select></div>
        ${field('الخصم (ج.م)', 'editSaleDiscount', '0', 'number', sale.discount || 0)}
      </div>
      <div class="tablewrap" style="margin-top:10px">
        <table>
          <thead><tr><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th><th>حذف</th></tr></thead>
          <tbody id="editSaleItemsRows">
            ${items.map((x, i) => `<tr>
              <td><b>${safe(x.name)}</b></td>
              <td><input type="number" min="1" value="${x.qty}" style="width:65px;text-align:center" id="editQty_${i}" onchange="updateEditSaleLine(${i})"></td>
              <td><input type="number" min="0" value="${x.price}" style="width:75px;text-align:center" id="editPrice_${i}" onchange="updateEditSaleLine(${i})"></td>
              <td id="editLineTotal_${i}">${fmt(x.qty * x.price)}</td>
              <td><button class="btn small red" onclick="removeEditSaleLine(${i})">×</button></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div style="margin-top:10px;text-align:left;font-size:15px;font-weight:bold">
        الإجمالي بعد الخصم: <span id="editSaleTotalDisplay" style="color:#16a34a">${fmt(sale.total)}</span>
      </div>
    `, `<button class="btn" onclick="closeModal()">إلغاء</button><button class="btn primary" onclick="saveEditedSale('${safe(sale.id)}')">حفظ التعديلات</button>`);

    window.__currentEditSaleItems = items;
    window.updateEditSaleLine = function(i) {
      const q = Math.max(0.000001, Number($(`editQty_${i}`)?.value) || 0.000001);
      const p = Math.max(0, Number($(`editPrice_${i}`)?.value) || 0);
      window.__currentEditSaleItems[i].qty = q;
      window.__currentEditSaleItems[i].price = p;
      if ($(`editLineTotal_${i}`)) $(`editLineTotal_${i}`).textContent = fmt(q * p);
      calcEditSaleTotal();
    };
    window.removeEditSaleLine = function(i) {
      window.__currentEditSaleItems.splice(i, 1);
      openEditedSaleRows();
    };
    function openEditedSaleRows() {
      const tbody = $('editSaleItemsRows');
      if (!tbody) return;
      tbody.innerHTML = window.__currentEditSaleItems.map((x, i) => `<tr>
        <td><b>${safe(x.name)}</b></td>
        <td><input type="number" min="1" value="${x.qty}" style="width:65px;text-align:center" id="editQty_${i}" onchange="updateEditSaleLine(${i})"></td>
        <td><input type="number" min="0" value="${x.price}" style="width:75px;text-align:center" id="editPrice_${i}" onchange="updateEditSaleLine(${i})"></td>
        <td id="editLineTotal_${i}">${fmt(x.qty * x.price)}</td>
        <td><button class="btn small red" onclick="removeEditSaleLine(${i})">×</button></td>
      </tr>`).join('') || '<tr><td colspan="5" class="empty">لا توجد أصناف</td></tr>';
      calcEditSaleTotal();
    }
    function calcEditSaleTotal() {
      const subtotal = window.__currentEditSaleItems.reduce((sum, x) => sum + Number(x.qty) * Number(x.price), 0);
      const discount = Math.max(0, Number($('editSaleDiscount')?.value) || 0);
      const total = Math.max(0, subtotal - discount);
      if ($('editSaleTotalDisplay')) $('editSaleTotalDisplay').textContent = fmt(total);
    }
    $('editSaleDiscount')?.addEventListener('input', calcEditSaleTotal);
  };

  window.saveEditedSale = async function(id) {
    const sale = (db.sales || []).find(s => String(s.id) === String(id));
    if (!sale) return toast('الفاتورة غير موجودة');
    const items = window.__currentEditSaleItems || [];
    if (!items.length) return toast('لا يمكن حفظ فاتورة بدون أصناف');
    const customer = $('editSaleCustomer')?.value?.trim() || 'عميل نقدي';
    const pay = $('editSalePay')?.value || 'نقدي';
    const discount = Math.max(0, Number($('editSaleDiscount')?.value) || 0);
    const subtotal = items.reduce((sum, x) => sum + Number(x.qty) * Number(x.price), 0);
    const total = Number(Math.max(0, subtotal - discount).toFixed(2));
    const paid = pay === 'آجل' ? 0 : total;

    const updated = {
      ...sale,
      customer, pay, discount, subtotal: Number(subtotal.toFixed(2)),
      total, paid,
      date: $('editSaleDate')?.value ? new Date($('editSaleDate').value + 'T12:00:00').toISOString() : sale.date,
      items: items.map(x => ({ id: x.id, name: x.name, price: Number(x.price), qty: Number(x.qty) }))
    };

    try {
      if (window.eaposNative?.updateSale) {
        await window.eaposNative.updateSale(updated);
      } else {
        const idx = db.sales.findIndex(s => s.id === id);
        if (idx >= 0) db.sales[idx] = updated;
        await persist();
      }
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      closeModal();
      renderAll();
      toast('تم تعديل فاتورة البيع وعكس الأثر المخزني والمالي بنجاح');
    } catch (err) {
      toast('تعذر تعديل فاتورة البيع: ' + err.message);
    }
  };

  // Invoices are cancelled (voided), not deleted: the number stays in the
  // "الفواتير الملغاة" list with audit details. Same-day only; older invoices use a return.
  window.voidSaleRecord = function(id) {
    const s = (db.sales || []).find(x => String(x.id) === String(id));
    if (!s) return toast('الفاتورة غير موجودة');
    modal('إلغاء فاتورة البيع ' + safe(id),
      `<p class="muted">هل أنت متأكد من إلغاء هذه الفاتورة؟ سيتم إرجاع البضاعة للمخزن، ولن يُعاد استخدام رقم الفاتورة.</p>`,
      `<button class="btn red" onclick="confirmVoidSale('${safe(id)}')">تأكيد الإلغاء</button><button class="btn" onclick="closeModal()">رجوع</button>`);
  };
  window.confirmVoidSale = async function(id) {

    if (!window.eaposNative?.voidSale) return toast('إلغاء الفواتير متاح في نسخة سطح المكتب فقط');
    try {
      const user = window.eaposCurrentUser?.name || db.settings?.shopName || 'المدير';
      await window.eaposNative.voidSale({ id, user });
      db = normalizeDatabase(await window.eaposNative.loadState());
      closeModal(); renderAll();
      toast('تم إلغاء الفاتورة وإرجاع الأصناف للمخزن');
    } catch (err) {
      toast('تعذر إلغاء الفاتورة: ' + String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };
  window.renderVoidedSales = function() {
    const body = $('voidedSalesRows');
    if (!body) {
      const host = $('salesHistoryRows')?.closest('.panel');
      if (!host) return;
      host.insertAdjacentHTML('afterend', `<div class="panel" id="voidedSalesPanel"><div class="panelhead"><h2>الفواتير الملغاة</h2></div><div class="tablewrap"><table><thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>أُلغيت بواسطة</th><th>وقت الإلغاء</th></tr></thead><tbody id="voidedSalesRows"></tbody></table></div></div>`);
      return window.renderVoidedSales();
    }
    const loc = (db?.settings?.numberFormat === 'latin') ? 'en-US' : 'ar-EG';
    const rows = (db.voidedSales || []).slice().sort((a, b) => String(b.voidedAt).localeCompare(String(a.voidedAt)));
    body.innerHTML = rows.map(x => `<tr><td><b>${safe(x.id)}</b></td><td>${new Date(x.date).toLocaleString(loc)}</td><td>${safe(x.customer || 'عميل نقدي')}</td><td>${fmt(x.total)}</td><td>${safe(x.voidedBy || '—')}</td><td>${new Date(x.voidedAt).toLocaleString(loc)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">لا توجد فواتير ملغاة</td></tr>';
  };

  renderSalesHistory = function() {
    let q = normSearch($('salesHistorySearch')?.value || '');
    let a = (db.sales || []).filter(x => normSearch(x.id + ' ' + (x.customer || '')).includes(q) && dateIn(x.date, 'salesFrom', 'salesTo'));
    const rows = a.slice().sort((x, y) => String(y.date).localeCompare(String(x.date)));
    if (!$('salesHistoryRows')) return;
    $('salesHistoryRows').innerHTML = rows.map(x => {
      const total = (x.items || []).reduce((n, i) => n + Number(i.qty || 0), 0);
      const ret = (db.salesReturns || []).filter(r => r.saleId === x.id).flatMap(r => r.items || []).reduce((n, i) => n + Number(i.qty || 0), 0);
      const status = ret <= 0 ? 'سارية' : ret >= total ? 'مرتجعة بالكامل' : 'مرتجع جزئي';
      return `<tr>
        <td><b>${safe(x.id)}</b></td>
        <td>${new Date(x.date).toLocaleString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</td>
        <td>${safe(x.customer || 'عميل نقدي')}</td>
        <td>${fmt(x.total)}</td>
        <td>${fmt(x.paid || 0)}</td>
        <td>${safe(x.pay || '—')}</td>
        <td><span class="txn-status ${ret<=0?'open':ret>=total?'closed':'partial'}">${status}</span></td>
        <td style="white-space:nowrap">
          <button class="btn small" onclick="showSaleDetails('${safe(x.id)}')">عرض</button>
          <button class="btn small" onclick="typeof printReceipt==='function'?printReceipt(db.sales.find(s=>s.id==='${safe(x.id)}')):previewReceipt(db.sales.find(s=>s.id==='${safe(x.id)}'))">طباعة</button>
          <button class="btn small" onclick="editSale('${safe(x.id)}')">تعديل</button>
          ${(!x.maintId && new Date(x.date).toDateString() === new Date().toDateString() && ret <= 0)
            ? `<button class="btn small red" onclick="voidSaleRecord('${safe(x.id)}')">إلغاء</button>`
            : (!x.maintId && ret < total ? `<button class="btn small" onclick="doReturn('${safe(x.id)}')">مرتجع</button>` : '')}
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="8" class="empty">لا توجد فواتير في الفترة</td></tr>';

    const h = $('salesHistoryRows')?.closest('table')?.tHead?.rows?.[0];
    if (h) {
      while (h.cells.length > 8) h.deleteCell(-1);
      if (h.cells.length === 7) h.insertAdjacentHTML('beforeend', '<th>إجراء</th>');
    }
    if (typeof window.renderVoidedSales === 'function') window.renderVoidedSales();
  };

  // ==========================================
  // 3. تقرير صافي الأرباح التفصيلي (Filter by Day, Month, Year)
  // ==========================================
  function injectProfitReportPanel() {
    const reportPage = $('reports');
    if (!reportPage || $('profitReportPanel')) return;

    const panel = document.createElement('div');
    panel.id = 'profitReportPanel';
    panel.className = 'panel';
    panel.style.marginTop = '16px';
    panel.innerHTML = `
      <div class="panelhead">
        <h2>📈 تقرير صافي الأرباح التفصيلي</h2>
        <div style="display:flex;gap:6px">
          <button class="btn small" onclick="loadProfitReport('today')">أرباح اليوم</button>
          <button class="btn small" onclick="loadProfitReport('month')">أرباح الشهر الحالي</button>
          <button class="btn small" onclick="loadProfitReport('year')">أرباح السنة الحالية</button>
          <button class="btn small" onclick="loadProfitReport('all')">كل الفترات</button>
          <button class="btn small primary" onclick="printProfitReport()">🖨 طباعة التقرير</button>
        </div>
      </div>
      <div class="toolbar" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <div class="field"><label>من تاريخ</label><input type="date" id="profitFrom"></div>
        <div class="field"><label>إلى تاريخ</label><input type="date" id="profitTo"></div>
        <button class="btn" onclick="loadProfitReport('custom')">عرض الفترة المحددة</button>
      </div>
      <div style="margin-top:10px;margin-bottom:6px">
        <span id="pfPeriodBadge" style="font-size:13px;font-weight:bold;color:#1e3a8a;background:#dbeafe;padding:5px 12px;border-radius:6px;display:inline-block">
          📊 تقرير أرباح اليوم
        </span>
      </div>
      <div class="cards" style="margin-top:12px">
        <div class="stat"><div class="label">إجمالي المبيعات</div><div class="num" id="pfGrossSales" style="color:#1d4ed8">0 ج.م</div></div>
        <div class="stat"><div class="label">تكلفة البضاعة المباعة (سعر الشراء)</div><div class="num" id="pfCOGS" style="color:#dc2626">0 ج.م</div></div>
        <div class="stat"><div class="label">مجمل ربح المبيعات</div><div class="num" id="pfGrossProfit" style="color:#16a34a">0 ج.م</div></div>
        <div class="stat"><div class="label">المصروفات في الفترة</div><div class="num" id="pfExpenses" style="color:#ea580c">0 ج.م</div></div>
        <div class="stat" style="background:#ecfdf5;border:2px solid #10b981"><div class="label" style="font-weight:bold;color:#065f46">صافي الربح الفعلي</div><div class="num" id="pfNetProfit" style="color:#059669;font-weight:bold">0 ج.م</div></div>
      </div>
      <div id="pfUnknownCostWarn" style="display:none;margin-top:10px;padding:10px 12px;border:1px solid #f59e0b;background:#fffbeb;color:#92400e;border-radius:8px;font-size:13px"></div>
      <div class="tablewrap" style="margin-top:14px">
        <table>
          <thead>
            <tr>
              <th>رقم الفاتورة</th>
              <th>التاريخ</th>
              <th>اسم الصنف</th>
              <th>الكمية</th>
              <th>سعر الشراء (التكلفة)</th>
              <th>إجمالي التكلفة</th>
              <th>سعر البيع</th>
              <th>إجمالي البيع</th>
              <th>صافي الربح</th>
            </tr>
          </thead>
          <tbody id="profitReportRows">
            <tr><td colspan="9" class="empty">اضغط على أحد أزرار الفلترة بالأعلى لعرض التقرير</td></tr>
          </tbody>
        </table>
      </div>
    `;
    reportPage.insertBefore(panel, reportPage.children[1] || null);
  }
  injectProfitReportPanel();

  window.loadProfitReport = async function(period = 'today') {
    injectProfitReportPanel();
    let from = $('profitFrom')?.value || '', to = $('profitTo')?.value || '';
    if (period === 'today') {
      from = today(); to = today();
      if ($('profitFrom')) $('profitFrom').value = from;
      if ($('profitTo')) $('profitTo').value = to;
    } else if (period === 'month') {
      const now = new Date();
      from = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01`;
      to = today();
      if ($('profitFrom')) $('profitFrom').value = from;
      if ($('profitTo')) $('profitTo').value = to;
    } else if (period === 'year') {
      from = `${new Date().getFullYear()}-01-01`;
      to = today();
      if ($('profitFrom')) $('profitFrom').value = from;
      if ($('profitTo')) $('profitTo').value = to;
    } else if (period === 'all') {
      from = ''; to = '';
      if ($('profitFrom')) $('profitFrom').value = '';
      if ($('profitTo')) $('profitTo').value = '';
    } else if (period === 'custom') {
      from = $('profitFrom')?.value || '';
      to = $('profitTo')?.value || '';
    }

    let periodTitle = 'تقرير أرباح اليوم';
    let periodDesc = `تاريخ اليوم: ${from || today()}`;
    if (period === 'today' || (from && to && from === to)) {
      periodTitle = 'تقرير أرباح اليوم';
      periodDesc = `تاريخ اليوم: ${from || today()}`;
    } else if (period === 'month') {
      let mName = '';
      try {
        const d = from ? new Date(from + 'T00:00:00') : new Date();
        mName = d.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
      } catch { mName = from; }
      periodTitle = `تقرير أرباح الشهر (${mName})`;
      periodDesc = `الفترة من ${from} إلى ${to}`;
    } else if (period === 'year') {
      const yr = from ? from.slice(0, 4) : new Date().getFullYear();
      periodTitle = `تقرير أرباح السنة المالية (${yr})`;
      periodDesc = `الفترة من ${from} إلى ${to}`;
    } else if (period === 'all' || (!from && !to)) {
      periodTitle = 'تقرير الأرباح الشامل (كافة الفترات)';
      periodDesc = 'شامل كافة الحركات والعمليات المسجلة';
    } else {
      periodTitle = 'تقرير أرباح الفترة المحددة';
      periodDesc = `الفترة من ${from} إلى ${to}`;
    }

    if ($('pfPeriodBadge')) {
      $('pfPeriodBadge').textContent = `📊 ${periodTitle} — ${periodDesc}`;
    }

    let report;
    try {
      if (window.eaposNative?.getDetailedProfitReport) {
        report = await window.eaposNative.getDetailedProfitReport({ period, from, to });
      } else {
        const sales = (db.sales || []).filter(s => (!from || String(s.date).slice(0,10) >= from) && (!to || String(s.date).slice(0,10) <= to));
        const expenses = (db.expenses || []).filter(e => (!from || String(e.date).slice(0,10) >= from) && (!to || String(e.date).slice(0,10) <= to) && e.status !== 'void');
        const lines = [];
        let totalRev = 0, totalCost = 0;
        sales.forEach(s => {
          (s.items || []).forEach(it => {
            const cost = Number(it.cost || db.items?.find(x => x.id === it.id)?.avgCost || db.items?.find(x => x.id === it.id)?.cost || 0);
            const price = Number(it.price || 0), qty = Number(it.qty || 0);
            const lineRev = qty * price, lineC = qty * cost;
            totalRev += lineRev; totalCost += lineC;
            lines.push({ saleId: s.id, date: s.date, itemName: it.name, qty, unitCost: cost, lineCost: lineC, unitPrice: price, lineRevenue: lineRev, profit: lineRev - lineC, costUnknown: !(cost > 0) });
          });
        });
        const expTotal = expenses.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
        const unk = lines.filter(l => l.costUnknown);
        report = { grossSales: totalRev, cogs: totalCost, grossProfit: totalRev - totalCost, totalExpenses: expTotal, netProfit: (totalRev - totalCost) - expTotal, lines, profitComplete: unk.length === 0, unknownCostLines: unk.length, unknownCostRevenue: unk.reduce((a, l) => a + l.lineRevenue, 0), unknownCostItems: [...new Set(unk.map(l => l.itemName).filter(Boolean))].slice(0, 50) };
      }

      report.period = period;
      report.periodTitle = periodTitle;
      report.periodDesc = periodDesc;
      report.from = from;
      report.to = to;
      report.fromDate = from;
      report.toDate = to;

      window.__lastProfitReport = report;
      if ($('pfGrossSales')) $('pfGrossSales').textContent = fmt(report.grossSales || 0);
      if ($('pfCOGS')) $('pfCOGS').textContent = fmt(report.cogs || 0);
      const incomplete = report.profitComplete === false;
      const partial = incomplete ? ' (غير مكتمل)' : '';
      if ($('pfGrossProfit')) $('pfGrossProfit').textContent = fmt(report.grossProfit || 0) + partial;
      if ($('pfExpenses')) $('pfExpenses').textContent = fmt(report.totalExpenses || 0);
      if ($('pfNetProfit')) $('pfNetProfit').textContent = fmt(report.netProfit || 0) + partial;
      if ($('pfUnknownCostWarn')) {
        $('pfUnknownCostWarn').style.display = incomplete ? '' : 'none';
        $('pfUnknownCostWarn').innerHTML = incomplete
          ? `⚠️ الربح غير مكتمل: <b>${report.unknownCostLines}</b> بند مبيع تكلفته غير معروفة (مبيعاتها ${fmt(report.unknownCostRevenue || 0)}) فتم احتسابها بدون تكلفة، والربح الفعلي أقل من المعروض. سجّل سعر الشراء أو فاتورة شراء للأصناف: ${(report.unknownCostItems || []).map(safe).join('، ')}`
          : '';
      }

      if ($('profitReportRows')) {
        $('profitReportRows').innerHTML = (report.lines || []).map(l => `<tr>
          <td><b>${safe(l.saleId)}</b></td>
          <td>${new Date(l.date).toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</td>
          <td>${safe(l.itemName)}</td>
          <td>${safe(l.qty)}</td>
          <td>${l.costUnknown ? '<span class="tag red">غير محددة</span>' : fmt(l.unitCost)}</td>
          <td>${l.costUnknown ? '—' : fmt(l.lineCost)}</td>
          <td>${fmt(l.unitPrice)}</td>
          <td>${fmt(l.lineRevenue)}</td>
          <td>${l.costUnknown ? '<span class="tag red">غير مكتمل</span>' : `<b style="color:${l.profit>=0?'#16a34a':'#dc2626'}">${fmt(l.profit)}</b>`}</td>
        </tr>`).join('') || '<tr><td colspan="9" class="empty">لا توجد مبيعات في الفترة المحددة</td></tr>';
      }
    } catch (err) {
      toast('تعذر جلب تقرير الأرباح: ' + err.message);
    }
  };

  // ==========================================
  // Universal Silent Thermal 80mm Print & Customer Utilities
  // ==========================================
  window.eaposSilentThermalPrint = async function(htmlBody, title = 'EaPOS Receipt') {
    const is80 = (db.settings?.receiptWidth || '80mm') === '80mm';
    const is58 = db.settings?.receiptWidth === '58mm';
    const pageCss = is80
      ? '@page{size:80mm auto;margin:0}body{font-family:\'Segoe UI\',Tahoma,Arial,sans-serif;width:72mm;max-width:72mm;margin:0 auto;padding:3mm 2mm;font-size:12px;color:#000;line-height:1.35;direction:rtl}'
      : is58
      ? '@page{size:58mm auto;margin:0}body{font-family:\'Segoe UI\',Tahoma,Arial,sans-serif;width:48mm;max-width:48mm;margin:0 auto;padding:2mm 1mm;font-size:10px;color:#000;line-height:1.3;direction:rtl}'
      : '@page{margin:6mm}body{font-family:\'Segoe UI\',Tahoma,Arial,sans-serif;padding:10px;color:#000;line-height:1.4;direction:rtl}';

    const fullHtml = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${safe(title)}</title><style>
      ${pageCss}
      *{box-sizing:border-box}
      table{width:100%;border-collapse:collapse;margin:6px 0}
      th,td{border:1px solid #333;padding:4px 3px;text-align:center;word-break:break-word}
      th{background:#f1f5f9;font-weight:bold}
    </style></head><body>${htmlBody}</body></html>`;

    const pageSize = is80 ? { width: 72000, height: 0 } : (is58 ? { width: 48000, height: 0 } : undefined);

    if (window.eaposNative?.printHtml) {
      try {
        await window.eaposNative.printHtml({
          html: fullHtml,
          printerName: db.settings?.receiptPrinter || '',
          pageSize,
          copies: 1,
          silent: true,
          jobName: title
        });
        toast('تم إرسال الطباعة إلى الطابعة مباشرة بدون نوافذ');
        return;
      } catch (err) {
        console.warn('Native silent print error:', err);
      }
    }
    const w = window.open('', '_blank', 'width=450,height=700');
    if (!w) return toast('اسمح بالنوافذ المنبثقة للطباعة');
    w.document.write(fullHtml);
    w.document.close();
    setTimeout(() => { try { w.focus(); w.print(); } catch {} }, 250);
  };

  window.syncCustomerToDb = async function(name, phone = '', address = '') {
    if (!name || !name.trim() || name.trim() === 'عميل نقدي' || name.trim() === 'نقدي') return null;
    const cleanName = name.trim();
    const cleanPhone = (phone || '').trim();
    const cleanAddress = (address || '').trim();
    db.customers ||= [];
    let existing = db.customers.find(c => (c.name || '').toLowerCase() === cleanName.toLowerCase() || (cleanPhone && c.phone === cleanPhone));
    let modified = false;
    if (!existing) {
      existing = {
        id: nextId('C', db.customers),
        name: cleanName,
        phone: cleanPhone,
        address: cleanAddress,
        note: ''
      };
      db.customers.push(existing);
      modified = true;
    } else {
      if (cleanPhone && !existing.phone) { existing.phone = cleanPhone; modified = true; }
      if (cleanAddress && !existing.address) { existing.address = cleanAddress; modified = true; }
    }
    if (modified) {
      if (window.eaposNative?.saveCustomer) {
        try {
          db = normalizeDatabase(await window.eaposNative.saveCustomer(existing));
        } catch (e) {
          if (typeof persist === 'function') await persist();
        }
      } else if (typeof persist === 'function') {
        await persist();
      }
      if (typeof renderCustomers === 'function') renderCustomers();
    }
    return existing;
  };

  window.attachCustomerAutocomplete = function(nameInputId, phoneInputId = null, addressInputId = null, onSelect = null) {
    const nameEl = typeof nameInputId === 'string' ? $(nameInputId) : nameInputId;
    const phoneEl = typeof phoneInputId === 'string' ? $(phoneInputId) : phoneInputId;
    const addrEl = typeof addressInputId === 'string' ? $(addressInputId) : addressInputId;
    if (!nameEl) return;

    function bindField(inputEl) {
      if (!inputEl || inputEl.dataset.custAutoAttached) return;
      inputEl.dataset.custAutoAttached = '1';
      inputEl.setAttribute('autocomplete', 'off');

      const wrapper = inputEl.parentNode;
      if (wrapper && getComputedStyle(wrapper).position === 'static') {
        wrapper.style.position = 'relative';
      }

      const dropdown = document.createElement('div');
      dropdown.className = 'cust-autocomplete-menu';
      dropdown.style.cssText = 'position:absolute;z-index:9999;right:0;left:0;top:100%;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 10px 20px rgba(0,0,0,0.18);max-height:220px;overflow-y:auto;display:none;font-size:12px;margin-top:2px';
      if (wrapper) wrapper.appendChild(dropdown);

      const triggerSearch = () => {
        const q = (inputEl.value || '').trim().toLowerCase();
        if (!q || q === 'عميل نقدي' || q === 'نقدي') {
          dropdown.style.display = 'none';
          return;
        }
        const matches = (db.customers || []).filter(c => 
          (c.name || '').toLowerCase().includes(q) || 
          (c.phone || '').includes(q) ||
          (c.address || '').toLowerCase().includes(q)
        );
        if (!matches.length) {
          dropdown.innerHTML = `<div style="padding:7px 10px;color:#64748b;font-size:11px">لا يوجد عميل مسجل بهذا الاسم أو الهاتف</div>`;
          dropdown.style.display = 'block';
          return;
        }
        dropdown.innerHTML = matches.slice(0, 15).map(c => {
          const dueInfo = typeof customerDueByName === 'function' ? customerDueByName(c.name) : { due: 0 };
          return `<div class="cust-choice-row" data-id="${safe(c.id)}" style="padding:7px 10px;cursor:pointer;border-bottom:1px solid #f1f5f9;display:flex;justify-content:space-between;align-items:center;line-height:1.3">
            <div>
              <b style="color:#0f172a">${safe(c.name)}</b>
              ${c.phone ? `<span style="color:#334155;margin-right:6px">📞 ${safe(c.phone)}</span>` : ''}
              ${c.address ? `<div style="font-size:11px;color:#64748b">📍 ${safe(c.address)}</div>` : ''}
            </div>
            ${dueInfo.due > 0 ? `<span style="font-size:11px;color:#dc2626;font-weight:bold">مستحق: ${fmt(dueInfo.due)}</span>` : '<span style="font-size:10px;color:#16a34a">خالص</span>'}
          </div>`;
        }).join('');
        dropdown.style.display = 'block';

        dropdown.querySelectorAll('.cust-choice-row').forEach(row => {
          row.addEventListener('click', (e) => {
            e.stopPropagation();
            const cid = row.dataset.id;
            const cust = (db.customers || []).find(c => String(c.id) === String(cid));
            if (cust) {
              if (nameEl) nameEl.value = cust.name || '';
              if (phoneEl && cust.phone) phoneEl.value = cust.phone || '';
              if (addrEl && cust.address) addrEl.value = cust.address || '';
              dropdown.style.display = 'none';
              if (typeof onSelect === 'function') onSelect(cust);
            }
          });
        });
      };

      inputEl.addEventListener('input', triggerSearch);
      inputEl.addEventListener('focus', () => { if (inputEl.value.trim().length >= 1) triggerSearch(); });
      document.addEventListener('click', (e) => {
        if (!inputEl.contains(e.target) && !dropdown.contains(e.target)) dropdown.style.display = 'none';
      });
    }

    bindField(nameEl);
    if (phoneEl) bindField(phoneEl);
  };

  window.printProfitReport = function() {
    const report = window.__lastProfitReport;
    if (!report || !report.lines || !report.lines.length) return toast('اعرض التقرير أولاً قبل الطباعة');
    const st = db.settings || {};
    const esc = safe;
    const isLatin = (st.numberFormat === 'latin');

    const from = report.from || report.fromDate || $('profitFrom')?.value || '';
    const to = report.to || report.toDate || $('profitTo')?.value || '';
    const p = report.period || (from === to && from === today() ? 'today' : (from && to ? 'custom' : 'today'));

    let periodTitle = report.periodTitle || '';
    let periodDateDesc = report.periodDesc || '';

    if (!periodDateDesc) {
      if (p === 'today' || (from && to && from === to)) {
        periodTitle = 'تقرير أرباح اليوم';
        periodDateDesc = `📅 تاريخ اليوم: ${from || today()}`;
      } else if (p === 'month') {
        let mName = '';
        try {
          const d = from ? new Date(from + 'T00:00:00') : new Date();
          mName = d.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
        } catch { mName = from; }
        periodTitle = `تقرير أرباح الشهر (${mName})`;
        periodDateDesc = `📅 الفترة: من ${from} إلى ${to}`;
      } else if (p === 'year') {
        const yr = from ? from.slice(0, 4) : new Date().getFullYear();
        periodTitle = `تقرير أرباح السنة (${yr})`;
        periodDateDesc = `📅 الفترة: من ${from} إلى ${to}`;
      } else if (p === 'all' || (!from && !to)) {
        periodTitle = 'تقرير الأرباح الشامل (كافة الفترات)';
        periodDateDesc = '📅 شامل جميع العمليات المسجلة';
      } else {
        periodTitle = 'تقرير أرباح الفترة المحددة';
        periodDateDesc = `📅 الفترة: من ${from} إلى ${to}`;
      }
    }

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'EaPOS')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:13px;font-weight:bold;background:#f1f5f9;padding:6px;border-radius:4px;border:1px solid #cbd5e1">
          📊 ${esc(periodTitle)}
        </div>
        <div style="font-size:12px;font-weight:bold;color:#0f172a;margin:3px 0">${esc(periodDateDesc)}</div>
        <div style="font-size:10px;color:#64748b">تاريخ ووقت الطباعة: ${new Date().toLocaleString(isLatin ? 'en-US' : 'ar-EG')}</div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;background:#f8fafc;font-size:11px;line-height:1.7;margin-bottom:8px">
        <div style="display:flex;justify-content:space-between"><span>إجمالي المبيعات:</span><b>${fmt(report.grossSales)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>تكلفة المبيعات (سعر الشراء):</span><b>${fmt(report.cogs)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>مجمل الربح (قبل المصاريف):</span><b>${fmt(report.grossProfit)}${report.profitComplete === false ? ' (غير مكتمل)' : ''}</b></div>
        <div style="display:flex;justify-content:space-between"><span>المصروفات العامة والتشغيل:</span><b>${fmt(report.totalExpenses)}</b></div>
        <div style="display:flex;justify-content:space-between;border-top:2px solid #000;padding-top:5px;margin-top:5px;font-size:13px">
          <span><b>صافي الربح الفعلي:</b></span>
          <b style="color:${report.netProfit >= 0 ? '#16a34a' : '#dc2626'}">${fmt(report.netProfit)}${report.profitComplete === false ? ' (غير مكتمل)' : ''}</b>
        </div>
        ${report.profitComplete === false ? `<div style="font-size:10px;margin-top:4px;color:#92400e">* ${report.unknownCostLines} بند مبيع تكلفته غير معروفة، فالربح الفعلي أقل من المعروض.</div>` : ''}
      </div>

      <table style="width:100%;border-collapse:collapse;font-size:10px">
        <thead>
          <tr style="background:#eee">
            <th style="border:1px solid #333;padding:3px;text-align:right">الصنف</th>
            <th style="border:1px solid #333;padding:3px;width:30px">الكمية</th>
            <th style="border:1px solid #333;padding:3px;width:40px">البيع</th>
            <th style="border:1px solid #333;padding:3px;width:40px">الربح</th>
          </tr>
        </thead>
        <tbody>
          ${report.lines.map(l => `<tr>
            <td style="border:1px solid #333;padding:3px;text-align:right">${esc(l.itemName)}</td>
            <td style="border:1px solid #333;padding:3px;text-align:center">${esc(l.qty)}</td>
            <td style="border:1px solid #333;padding:3px;text-align:center">${fmt(l.lineRevenue)}</td>
            <td style="border:1px solid #333;padding:3px;text-align:center;font-weight:bold;color:${l.profit >= 0 ? '#16a34a' : '#dc2626'}">${fmt(l.profit)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <div style="text-align:center;font-size:10px;color:#64748b;margin-top:8px;border-top:1px dashed #ccc;padding-top:4px">
        نظام إدارة المبيعات والمخزون - EaPOS
      </div>
    `;
    window.eaposSilentThermalPrint(html, periodTitle || 'تقرير صافي الأرباح');
  };

  window.printLowStockReportDirect = function() {
    const act = (db.items || []).filter(x => !x.archived);
    const low = act.filter(x => Number.isFinite(Number(x.min)) ? Number(x.qty) <= Number(x.min) : Number(x.qty) <= 0);
    if (!low.length) return toast('لا توجد أصناف ناقصة حالياً!');

    const st = db.settings || {};
    const esc = safe;
    const isLatin = (st.numberFormat === 'latin');
    const dateStr = new Date().toLocaleDateString(isLatin ? 'en-US' : 'ar-EG');
    const timeStr = new Date().toLocaleTimeString(isLatin ? 'en-US' : 'ar-EG', { hour: '2-digit', minute: '2-digit' });

    let totalReplenishEst = 0;
    const rows = low.map((x, idx) => {
      const q = Number(x.qty) || 0;
      const m = Number(x.min) || 0;
      const c = Number(x.avgCost ?? x.cost) || 0;
      const needed = Math.max(0, m - q) || 1;
      totalReplenishEst += (needed * c);
      const codeOrBarcode = x.barcode || x.code || '';
      return `
        <tr>
          <td style="text-align:center;font-weight:bold;width:20px;padding:4px 2px">${idx + 1}</td>
          <td style="text-align:right;padding:4px 3px">
            <div style="font-weight:bold;font-size:12px;line-height:1.25">${esc(x.name)}</div>
            ${codeOrBarcode ? `<div style="font-size:10px;color:#475569;font-family:monospace">${esc(codeOrBarcode)}</div>` : ''}
          </td>
          <td style="text-align:center;font-weight:bold;color:${q <= 0 ? '#b91c1c' : '#b45309'};width:42px;padding:4px 2px">${typeof formatDigits === 'function' ? formatDigits(q) : q}</td>
          <td style="text-align:center;width:38px;padding:4px 2px">${typeof formatDigits === 'function' ? formatDigits(m) : m}</td>
          <td style="text-align:center;font-weight:bold;width:55px;padding:4px 2px">${fmt(c)}</td>
        </tr>
      `;
    }).join('');

    const receiptHtml = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'EaPOS')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:13px;font-weight:bold;background:#f1f5f9;padding:5px;border-radius:4px;border:1px solid #cbd5e1">
          📋 تقرير نواقص المخزن والطلب
        </div>
        <div style="font-size:11px;font-weight:bold;margin:2px 0">تاريخ التقرير: ${dateStr} - ${timeStr}</div>
        <div style="font-size:11px;font-weight:bold;color:#b91c1c">إجمالي النواقص: ${low.length} صنف بحاجة للشراء</div>
      </div>

      <table style="width:100%;border-collapse:collapse;font-size:11px;margin:6px 0">
        <thead>
          <tr style="background:#f1f5f9">
            <th style="border:1px solid #000;padding:4px 2px;width:20px">#</th>
            <th style="border:1px solid #000;padding:4px 3px;text-align:right">الصنف والكود</th>
            <th style="border:1px solid #000;padding:4px 2px;width:42px">الرصيد</th>
            <th style="border:1px solid #000;padding:4px 2px;width:38px">الحد</th>
            <th style="border:1px solid #000;padding:4px 2px;width:55px">سعر الشراء</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <div style="border:1px solid #333;padding:6px;border-radius:4px;background:#f8fafc;font-size:11px;line-height:1.6;margin-top:8px">
        <div style="display:flex;justify-content:space-between"><span>عدد الأصناف الناقصة:</span><b>${low.length} صنف</b></div>
        <div style="display:flex;justify-content:space-between"><span>إجمالي تكلفة الشراء المقدرة:</span><b>${fmt(totalReplenishEst)}</b></div>
      </div>
      <div style="text-align:center;font-size:10px;color:#64748b;margin-top:8px;border-top:1px dashed #ccc;padding-top:4px">
        نظام إدارة المبيعات والمخزون - EaPOS
      </div>
    `;

    window.eaposSilentThermalPrint(receiptHtml, 'تقرير نواقص المخزن');
  };

  // ==========================================
  // 4. قسم الصيانة (إيصال استلام + فاتورة تسليم بالإجمالي فقط)
  // ==========================================
  window.printMaintenanceReceipt = function(id) {
    const x = (db.maintenance || []).find(row => String(row.id) === String(id));
    if (!x) return toast('أمر الصيانة غير موجود');
    const st = db.settings || {};
    const esc = safe;

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'محل أدوات كهرباء وصيانة')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        ${st.shopAddress ? `<div style="font-size:11px">العنوان: ${esc(st.shopAddress)}</div>` : ''}
        <div style="margin:6px 0;font-size:13px;font-weight:bold;background:#f1f5f9;padding:4px;border-radius:4px">إيصال استلام جهاز صيانة</div>
        <div style="font-size:11px">رقم الإيصال: <b>${esc(x.id)}</b> | التاريخ: <b>${esc(x.faultDate || String(x.date||'').slice(0,10))}</b></div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.5">
        <div><b>اسم العميل:</b> ${esc(x.customer || '—')}</div>
        <div><b>رقم الهاتف:</b> <span style="direction:ltr;display:inline-block">${esc(x.phone || '—')}</span></div>
        ${x.address ? `<div><b>العنوان:</b> ${esc(x.address)}</div>` : ''}
        <div style="border-top:1px dashed #999;margin:6px 0"></div>
        <div><b>نوع وموديل الجهاز:</b> ${esc(x.deviceType || x.device || '—')}</div>
        <div><b>حالة الجهاز:</b> <span style="font-weight:bold">${esc(x.status || 'استلام جهاز (قيد الفحص والتصليح)')}</span></div>
        <div><b>العطل والمشتملات المستلمة:</b></div>
        <div style="margin-top:3px;white-space:pre-wrap;word-break:break-word">${esc(x.fault || '—')}</div>
      </div>

      <div style="text-align:center;font-size:11px;color:#444;border-top:1px dashed #777;padding-top:6px;margin-top:6px">
        * يرجى إبراز رقم الإيصال أو رقم التليفون المسجل عند استلام الجهاز.
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'إيصال استلام صيانة ' + x.id);
  };

  window.printMaintenanceDelivery = function(id) {
    const x = (db.maintenance || []).find(row => String(row.id) === String(id));
    if (!x) return toast('أمر الصيانة غير موجود');
    const t = typeof maintTotals === 'function' ? maintTotals(x) : { total: Number(x.labor || 0), paid: Number(x.paid || 0), due: 0 };
    const st = db.settings || {};
    const esc = safe;

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'محل أدوات كهرباء وصيانة')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        ${st.shopAddress ? `<div style="font-size:11px">العنوان: ${esc(st.shopAddress)}</div>` : ''}
        <div style="margin:6px 0;font-size:13px;font-weight:bold;background:#f1f5f9;padding:4px;border-radius:4px">فاتورة تسليم جهاز صيانة</div>
        <div style="font-size:11px">رقم الفاتورة: <b>${esc(x.id)}</b> | تاريخ التسليم: <b>${esc(today())}</b></div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.5">
        <div><b>اسم العميل:</b> ${esc(x.customer || '—')}</div>
        <div><b>رقم الهاتف:</b> <span style="direction:ltr;display:inline-block">${esc(x.phone || '—')}</span></div>
        ${x.address ? `<div><b>العنوان:</b> ${esc(x.address)}</div>` : ''}
        <div style="border-top:1px dashed #999;margin:6px 0"></div>
        <div><b>نوع وموديل الجهاز:</b> ${esc(x.deviceType || x.device || '—')}</div>
        <div><b>حالة الجهاز:</b> <span style="font-weight:bold;color:#16a34a">${esc(x.status || 'تم الإصلاح والتسليم')}</span></div>
        ${x.fault ? `<div><b>العطل الذي تم إصلاحه:</b> ${esc(x.fault)}</div>` : ''}
      </div>

      <div style="border:2px solid #000;padding:10px;border-radius:6px;background:#fafafa;text-align:center;margin-bottom:8px">
        <div style="font-size:12px;color:#444;margin-bottom:4px">المبلغ الإجمالي المستحق بعد الإصلاح</div>
        <div style="font-size:22px;font-weight:bold;color:#000">${fmt(t.total)}</div>
        <div style="display:flex;justify-content:space-around;margin-top:8px;font-size:12px;border-top:1px dashed #777;padding-top:6px">
          <div>المدفوع: <b>${fmt(t.paid)}</b></div>
          <div>المتبقي: <b style="color:${t.due > 0 ? '#dc2626' : '#16a34a'}">${fmt(t.due)}</b></div>
        </div>
      </div>

      <div style="text-align:center;font-size:11px;color:#555;margin-top:10px">
        شكراً لتعاملكم معنا ونتمنى لكم يوماً سعيداً
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'فاتورة تسليم صيانة ' + x.id);
  };

  openMaintenance = function(record = null) {
    const x = record || {};
    const curStatus = x.status || 'استلام جهاز (قيد الفحص والتصليح)';
    const statusOptions = [
      ['استلام جهاز (قيد الفحص والتصليح)', 'استلام جهاز (قيد الفحص والتصليح)'],
      ['تم الإصلاح والتسليم', 'تم الإصلاح والتسليم'],
      ['لا يمكن الإصلاح', 'لا يمكن الإصلاح']
    ];
    const isSelected = (val) => {
      if (curStatus === val) return 'selected';
      if (val === 'استلام جهاز (قيد الفحص والتصليح)' && (curStatus === 'جديد' || curStatus === 'قيد التصليح' || curStatus === 'جاهز للتسليم')) return 'selected';
      if (val === 'لا يمكن الإصلاح' && curStatus === 'لم يتم التصليح') return 'selected';
      return '';
    };

    modal(x.id ? 'تعديل أمر صيانة' : 'استلام جهاز صيانة جديد', `<div class="formgrid">
      ${field('اسم العميل *', 'mName', 'اكتب اسم العميل (بحث تلقائي بالاسم أو الهاتف)', 'text', safe(x.customer || ''))}
      ${field('رقم التليفون', 'mPhone', 'رقم الهاتف (للبحث والربط السريع)', 'text', safe(x.phone || ''))}
      ${field('نوع وموديل الجهاز *', 'mDevice', 'مثال: مروحة توشيبا / شاشة سامسونج / رسيفر', 'text', safe(x.deviceType || ''))}
      <div class="field"><label>العنوان</label><input id="mAddress" placeholder="العنوان بالتفصيل" value="${safe(x.address || '')}"></div>
      <div class="field span2"><label>وصف العطل والمشتملات المستلمة *</label><textarea id="mFault" rows="3" placeholder="وصف تفصيلي للعطل وملحقات الجهاز المستلمة">${safe(x.fault || '')}</textarea></div>
      ${field('تاريخ الاستلام', 'mFaultDate', '', 'date', safe(x.faultDate || String(x.date || '').slice(0, 10) || today()))}
      <div class="field"><label>حالة الجهاز</label><select id="mStatus">${statusOptions.map(([v, l]) => `<option value="${v}" ${isSelected(v)}>${l}</option>`).join('')}</select></div>
    </div>`, `
      <button class="btn" onclick="closeModal()">إلغاء</button>
      ${x.id ? `<button class="btn red" type="button" onclick="deleteMaintenance('${safe(x.id)}')">حذف</button>` : ''}
      ${x.id ? `<button class="btn" onclick="printMaintenanceReceipt('${safe(x.id)}')">🖨 إيصال استلام</button>` : ''}
      ${x.id ? `<button class="btn" onclick="printMaintenanceDelivery('${safe(x.id)}')">🖨 فاتورة تسليم</button>` : ''}
      <button class="btn primary" onclick="saveMaintenance('${safe(x.id || '')}')">حفظ${x.id ? ' التعديلات' : ' وطباعة إيصال الاستلام'}</button>
    `);

    window.attachCustomerAutocomplete('mName', 'mPhone', 'mAddress');
  };

  saveMaintenance = async function(id) {
    const customer = $('mName')?.value?.trim();
    const phone = $('mPhone')?.value?.trim() || '';
    const address = $('mAddress')?.value?.trim() || '';
    const deviceType = $('mDevice')?.value?.trim();
    const fault = $('mFault')?.value?.trim();
    if (!customer || !deviceType || !fault) return toast('اسم العميل ونوع الجهاز ووصف العطل حقول مطلوبة');

    await window.syncCustomerToDb(customer, phone, address);

    const old = (db.maintenance || []).find(x => String(x.id) === String(id)) || {};
    const record = {
      ...old,
      id: id || nextId('M', db.maintenance || []),
      customer,
      phone,
      address,
      deviceType,
      fault,
      faultDate: $('mFaultDate')?.value || today(),
      status: $('mStatus')?.value || 'استلام جهاز (قيد الفحص والتصليح)',
      date: $('mFaultDate')?.value ? new Date($('mFaultDate').value + 'T12:00:00').toISOString() : old.date || new Date().toISOString(),
      parts: old.parts || [],
      labor: Number(old.labor) || 0,
      paid: Number(old.paid) || 0
    };

    try {
      if (window.eaposNative?.saveMaintenanceRecord) {
        db = normalizeDatabase(await window.eaposNative.saveMaintenanceRecord(record));
      } else {
        db.maintenance ||= [];
        const i = db.maintenance.findIndex(x => String(x.id) === String(record.id));
        if (i >= 0) db.maintenance[i] = record;
        else db.maintenance.push(record);
        await persist();
      }
      closeModal();
      renderAll();
      toast('تم حفظ أمر الصيانة بنجاح');
      if (!id) {
        setTimeout(() => {
          if (confirm('هل تريد طباعة إيصال استلام الجهاز للعميل الآن؟')) printMaintenanceReceipt(record.id);
        }, 150);
      }
    } catch (err) {
      toast('تعذر حفظ أمر الصيانة: ' + err.message);
    }
  };

  window.deleteMaintenance = async function(id) {
    const m = (db.maintenance || []).find(x => String(x.id) === String(id));
    if (!m) {
      if (window.eaposNative?.deleteMaintenanceRecord) {
        try { await window.eaposNative.deleteMaintenanceRecord(id); } catch(e) {}
      }
      db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
      db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
      if (typeof persist === 'function') await persist();
      if (typeof renderCashbox === 'function') renderCashbox();
      return toast('تم تنظيف أي حركات مرتبطة بأمر الصيانة');
    }
    const cust = m.customer || '—';
    const dev = m.deviceType || m.device || '—';
    if (!confirm(`هل أنت متأكد من حذف أمر الصيانة رقم (${m.id}) للعميل: ${cust} (الجهاز: ${dev})؟\nسيتم حذف أمر الصيانة وإلغاء حركات الخزنة والقطع بدون أثر.`)) return;

    try {
      if (window.eaposNative?.deleteMaintenanceRecord) {
        try {
          await window.eaposNative.deleteMaintenanceRecord(id);
        } catch(e) {
          console.warn('Native deleteMaintenanceRecord error:', e);
        }
      }

      if (Array.isArray(m.parts)) {
        for (const p of m.parts) {
          if (p.itemId) {
            const it = (db.items || []).find(a => String(a.id) === String(p.itemId));
            if (it) it.qty = (Number(it.qty) || 0) + (Number(p.qty) || 0);
          }
        }
      }

      db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
      db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
      db.maintenance = (db.maintenance || []).filter(x => String(x.id) !== String(id));
      db.sales = (db.sales || []).filter(x => String(x.maintId) !== String(id));
      if (typeof persist === 'function') await persist();
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      db.cashMovements = (db.cashMovements || []).filter(c => String(c.ref) !== String(id));
      db.stockMovements = (db.stockMovements || []).filter(m => String(m.ref) !== String(id));
      closeModal();
        if (typeof renderSalesHistory === 'function') renderSalesHistory();
      if (typeof renderCashbox === 'function') renderCashbox();
      toast('تم حذف أمر الصيانة واسترجاع القطع وإلغاء حركات الخزنة بدون أثر');
    } catch (err) {
      toast('تعذر حذف أمر الصيانة: ' + err.message);
    }
  };

  renderMaintenance = function() {
    const q = normSearch($('maintSearch')?.value || '');
    const rows = (db.maintenance || []).filter(x => normSearch([x.id, x.customer, x.phone, x.deviceType, x.address, x.fault, x.status].join(' ')).includes(q));
    const body = $('maintRows');
    if (!body) return;

    const table = body.closest('table');
    if (table && !table.dataset.eaposMaintV3) {
      const tr = table.querySelector('thead tr');
      if (tr) tr.innerHTML = '<th>رقم الإيصال</th><th>اسم العميل</th><th>رقم التليفون</th><th>العنوان</th><th>نوع وموديل الجهاز</th><th>العطل</th><th>الحالة</th><th>التاريخ</th><th>الإجراءات</th>';
      table.dataset.eaposMaintV3 = '1';
    }

    if ($('maintSearch')) {
      $('maintSearch').placeholder = '🔍 ابحث برقم الإيصال أو اسم العميل أو الهاتف أو نوع الجهاز عند ضياع الوصل...';
    }

    body.innerHTML = rows.map(x => {
      const isDone = x.status === 'تم الإصلاح والتسليم';
      const isCant = x.status === 'لا يمكن الإصلاح';
      const tagClass = isDone ? 'green' : (isCant ? 'red' : 'orange');
      return `<tr>
        <td><b>${safe(x.id)}</b></td>
        <td><b>${safe(x.customer || '—')}</b></td>
        <td>${safe(x.phone || '—')}</td>
        <td>${safe(x.address || '—')}</td>
        <td>${safe(x.deviceType || x.device || '—')}</td>
        <td>${safe(x.fault || '—')}</td>
        <td><span class="tag ${tagClass}">${safe(x.status || 'قيد الفحص')}</span></td>
        <td>${safe(x.faultDate || String(x.date || '').slice(0, 10) || '—')}</td>
        <td>
          <button class="btn small" onclick="openMaintenance(db.maintenance.find(a=>String(a.id)==='${safe(x.id)}'))">تعديل</button>
          <button class="btn small" onclick="printMaintenanceReceipt('${safe(x.id)}')">إيصال</button>
          <button class="btn small primary" onclick="printMaintenanceDelivery('${safe(x.id)}')">فاتورة تسليم</button>
          <button class="btn small red" onclick="deleteMaintenance('${safe(x.id)}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="9" class="empty">لا توجد سجلات صيانة مطابقة للبحث</td></tr>';
  };

  // ==========================================
  // 5. قسم شغل الفنيين الخارجيين (بدون مبالغ أو مصنعية - تسجيل وأوردر وتعديل وحذف فقط)
  // ==========================================
  function technicianRecordFromForm(id) {
    const customer = $('tCustName')?.value?.trim();
    const phone = $('tPhone')?.value?.trim() || '';
    const address = $('tAddress')?.value?.trim() || '';
    const fault = $('tFault')?.value?.trim();
    if (!customer || !fault) throw new Error('اسم العميل ووصف الشغلانة حقلان مطلوبان');
    const old = (db.technicians || []).find(x => String(x.id) === String(id)) || {};
    return {
      ...old,
      id: id || nextId('T', db.technicians || []),
      name: $('tTechName')?.value?.trim() || customer,
      customer,
      techName: $('tTechName')?.value?.trim() || 'فني المحل',
      phone,
      address,
      fault,
      date: $('tDate')?.value || today(),
      customerLabor: 0,
      techLabor: 0,
      shopIncome: 0,
      status: $('tStatus')?.value || 'قيد التنفيذ',
      custodyItems: window.__currentTechCustody || old.custodyItems || []
    };
  }

  window.printTechnicianOrder = function(id) {
    const job = (db.technicians || []).find(row => String(row.id) === String(id));
    if (!job) return toast('الشغلانة غير موجودة');
    const st = db.settings || {};
    const esc = safe;
    const custody = job.custodyItems || [];

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'مركز الصيانة والأعمال الكهربائية')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:14px;font-weight:bold;background:#f1f5f9;padding:4px;border-radius:4px">أوردر شغل صيانة وتركيب خارجي</div>
        <div style="font-size:11px">رقم الأوردر: <b>${esc(job.id)}</b> | التاريخ: <b>${esc(job.date || today())}</b></div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.5">
        <div style="font-weight:bold;border-bottom:1px solid #ccc;padding-bottom:3px;margin-bottom:5px;font-size:13px">📍 بيانات العميل ومكان الشغل:</div>
        <div><b>اسم العميل:</b> ${esc(job.customer || job.name || '—')}</div>
        <div><b>رقم الهاتف:</b> <span style="direction:ltr;display:inline-block">${esc(job.phone || '—')}</span></div>
        <div><b>العنوان بالتفصيل:</b> ${esc(job.address || '—')}</div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.5">
        <div style="font-weight:bold;border-bottom:1px solid #ccc;padding-bottom:3px;margin-bottom:5px;font-size:13px">🔧 بيانات المهمة والفني:</div>
        <div><b>اسم الفني المكلف:</b> ${esc(job.techName || '—')}</div>
        <div><b>حالة الأوردر:</b> ${esc(job.status || 'قيد التنفيذ')}</div>
      </div>

      <div style="border:1px solid #333;padding:8px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.5">
        <div style="font-weight:bold;border-bottom:1px solid #ccc;padding-bottom:3px;margin-bottom:5px;font-size:13px">📝 تفاصيل العمل المطلوب:</div>
        <div style="white-space:pre-wrap;word-break:break-word">${esc(job.fault || '—')}</div>
      </div>

      ${custody.length ? `
        <div style="border:1px solid #333;padding:6px;border-radius:6px;margin-bottom:8px;font-size:11px">
          <div style="font-weight:bold;margin-bottom:4px">📦 بضاعة وقطع غيار عهدة مع الفني:</div>
          <table style="width:100%;border-collapse:collapse;font-size:11px">
            <thead>
              <tr style="background:#eee">
                <th style="border:1px solid #333;padding:3px;text-align:right">الصنف</th>
                <th style="border:1px solid #333;padding:3px;width:45px;text-align:center">الكمية</th>
                <th style="border:1px solid #333;padding:3px;width:55px;text-align:center">ملاحظات</th>
              </tr>
            </thead>
            <tbody>
              ${custody.map(it => `<tr>
                <td style="border:1px solid #333;padding:3px;text-align:right">${esc(it.name)}</td>
                <td style="border:1px solid #333;padding:3px;text-align:center;font-weight:bold">${esc(it.qty)}</td>
                <td style="border:1px solid #333;padding:3px;text-align:center">.......</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}

      <div style="border:1px dashed #777;padding:8px;border-radius:6px;min-height:50px;margin-top:6px;font-size:11px">
        <b>ملاحظات الفني بعد إتمام الشغل:</b>
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'أوردر شغل خارجي ' + job.id);
  };

  openTechnician = function(record = null) {
    const x = record || {};
    window.__currentTechCustody = (x.custodyItems || []).map(i => ({ ...i }));

    modal(x.id ? 'تعديل شغل خارجي' : 'تسجيل أوردر شغل خارجي', `<div class="formgrid">
      ${field('اسم العميل *', 'tCustName', 'اكتب اسم العميل (بحث برقم الهاتف أو الاسم)', 'text', safe(x.customer || x.name || ''))}
      ${field('رقم الهاتف *', 'tPhone', 'رقم تليفون العميل للتواصل والبحث', 'text', safe(x.phone || ''))}
      <div class="field span2"><label>العنوان بالتفصيل *</label><input id="tAddress" placeholder="العنوان الدقيق لمكان العمل" value="${safe(x.address || '')}"></div>
      ${field('اسم الفني المكلف *', 'tTechName', 'اسم الفني المكلف بالشغلانة', 'text', safe(x.techName || x.name || 'فني المحل'))}
      ${field('تاريخ الشغل', 'tDate', '', 'date', safe(x.date || today()))}
      <div class="field span2"><label>وصف الشغلانة والمطلوب تنفيذه *</label><textarea id="tFault" rows="2" placeholder="وصف الأعمال والمهمة بالتفصيل">${safe(x.fault || '')}</textarea></div>
      <div class="field span2"><label>حالة الأوردر</label><select id="tStatus"><option value="قيد التنفيذ" ${(x.status||'قيد التنفيذ')==='قيد التنفيذ'?'selected':''}>قيد التنفيذ</option><option value="تم الإنجاز والمحاسبة" ${x.status==='تم الإنجاز والمحاسبة'?'selected':''}>تم الإنجاز والمحاسبة</option></select></div>
    </div>
    <hr>
    <h4>بضاعة وقطع غيار عهدة مع الفني للأوردر:</h4>
    <div style="display:flex;gap:8px;margin-bottom:8px;align-items:center">
      <div style="position:relative;flex:1">
        <input type="text" id="tCustodySearch" placeholder="🔍 اكتب اسم أو كود الصنف للبحث والإضافة للعهدة..." autocomplete="off" style="width:100%">
        <div id="tCustodyDropdown" style="position:absolute;z-index:9999;right:0;left:0;top:100%;background:#fff;border:1px solid #cbd5e1;border-radius:6px;box-shadow:0 10px 20px rgba(0,0,0,0.18);max-height:220px;overflow-y:auto;display:none;font-size:12px;margin-top:2px"></div>
        <input type="hidden" id="tCustodySelectedId" value="">
      </div>
      <input type="number" id="tCustodyQty" min="1" value="1" style="width:75px;text-align:center" placeholder="الكمية">
      <button type="button" class="btn primary" onclick="addTechCustodyLine()">＋ إضافة عهدة</button>
    </div>
    <div id="techCustodyList" class="tablewrap"></div>`,
    `<button class="btn" onclick="closeModal()">إلغاء</button>
     ${x.id ? `<button class="btn" type="button" onclick="printTechnicianOrder('${safe(x.id)}')">🖨 طباعة الأوردر</button>` : ''}
     <button class="btn primary" onclick="saveTechnicianPro('${safe(x.id || '')}')">حفظ الأوردر</button>`);

    window.attachCustomerAutocomplete('tCustName', 'tPhone', 'tAddress');

    const sInput = $('tCustodySearch');
    const drop = $('tCustodyDropdown');
    const idInput = $('tCustodySelectedId');
    if (sInput && drop) {
      sInput.addEventListener('input', () => {
        const q = sInput.value.trim().toLowerCase();
        if (!q) { drop.style.display = 'none'; return; }
        const matches = (db.items || []).filter(i => !i.archived && (
          (i.name || '').toLowerCase().includes(q) ||
          (i.code || '').toLowerCase().includes(q) ||
          (i.barcode || '').includes(q)
        )).slice(0, 15);
        if (!matches.length) {
          drop.innerHTML = '<div style="padding:7px 10px;color:#64748b">لا توجد أصناف مطابقة</div>';
          drop.style.display = 'block';
          return;
        }
        drop.innerHTML = matches.map(it => `
          <div class="custody-pick-row" data-id="${safe(it.id)}" data-name="${safe(it.name)}" style="padding:7px 10px;cursor:pointer;border-bottom:1px solid #f1f5f9;display:flex;justify-content:space-between;align-items:center">
            <div><b>${safe(it.name)}</b> <small style="color:#64748b">(${safe(it.code || '')})</small></div>
            <span style="font-size:11px;color:${it.qty > 0 ? '#16a34a' : '#dc2626'}">متاح: ${it.qty}</span>
          </div>
        `).join('');
        drop.style.display = 'block';

        drop.querySelectorAll('.custody-pick-row').forEach(row => {
          row.addEventListener('click', () => {
            idInput.value = row.dataset.id;
            sInput.value = row.dataset.name;
            drop.style.display = 'none';
            $('tCustodyQty')?.focus();
            $('tCustodyQty')?.select();
          });
        });
      });

      document.addEventListener('click', (e) => {
        if (!sInput.contains(e.target) && !drop.contains(e.target)) drop.style.display = 'none';
      });
    }


    window.renderTechCustodyList = function() {
      const el = $('techCustodyList');
      if (!el) return;
      el.innerHTML = `<table>
        <thead><tr><th>الصنف</th><th>الكمية العهدة</th><th>إجراء</th></tr></thead>
        <tbody>
          ${(window.__currentTechCustody || []).map((c, i) => `<tr>
            <td>${safe(c.name)}</td>
            <td><b>${safe(c.qty)}</b></td>
            <td><button type="button" class="btn small red" onclick="window.__currentTechCustody.splice(${i},1); renderTechCustodyList();">×</button></td>
          </tr>`).join('') || '<tr><td colspan="3" class="empty">لم يتم تسجيل عهدة بضاعة مع الفني</td></tr>'}
        </tbody>
      </table>`;
    };

    window.addTechCustodyLine = function() {
      const itemId = $('tCustodySelectedId')?.value || $('tCustodySearch')?.value;
      let it = (db.items || []).find(a => a.id === itemId);
      if (!it && sInput?.value) {
        it = (db.items || []).find(a => a.name.toLowerCase() === sInput.value.trim().toLowerCase());
      }
      if (!it) return toast('اختر الصنف من نتائج البحث أولاً');
      const qty = Math.max(1, Math.floor(Number($('tCustodyQty')?.value) || 1));
      window.__currentTechCustody ||= [];
      const existing = window.__currentTechCustody.find(x => x.id === it.id);
      if (existing) existing.qty += qty;
      else window.__currentTechCustody.push({ id: it.id, name: it.name, qty, cost: it.cost });
      if (sInput) sInput.value = '';
      if (idInput) idInput.value = '';
      window.renderTechCustodyList();
    };

    window.renderTechCustodyList();
  };

  window.saveTechnicianPro = async function(id = '') {
    let record;
    try {
      record = technicianRecordFromForm(id);
      record.custodyItems = window.__currentTechCustody || [];
    } catch (err) {
      return toast(err.message);
    }

    await window.syncCustomerToDb(record.customer, record.phone, record.address);

    try {
      await saveRecord('technicians', record);
      closeModal();
        toast('تم حفظ أوردر الشغل الخارجي بنجاح');
      if (!id) {
        setTimeout(() => {
          if (confirm('هل تريد طباعة أوردر الشغل الخارجي للفني الآن؟')) {
            printTechnicianOrder(record.id);
          }
        }, 150);
      }
    } catch (err) {
      toast('تعذر حفظ الشغلانة: ' + err.message);
    }
  };
  saveTechnician = saveTechnicianPro;

  window.deleteTechnician = async function(id) {
    const job = (db.technicians || []).find(x => String(x.id) === String(id));
    if (!job) return toast('أمر الشغل غير موجود');
    if (!confirm(`هل أنت متأكد من حذف أمر الشغل الخارجي رقم (${job.id}) للعميل: ${job.customer || job.name}؟`)) return;

    try {
      if (window.eaposNative?.deleteRecord) {
        db = normalizeDatabase(await window.eaposNative.deleteRecord('technicians', id));
      } else {
        db.technicians = (db.technicians || []).filter(x => String(x.id) !== String(id));
        await persist();
      }
        toast('تم حذف أمر الشغل الخارجي بنجاح');
    } catch (err) {
      toast('تعذر حذف أمر الشغل: ' + err.message);
    }
  };

  renderTechnicians = function() {
    const q = normSearch($('techSearch')?.value || '');
    const rows = (db.technicians || []).filter(x => normSearch([x.customer, x.name, x.techName, x.phone, x.address, x.fault].join(' ')).includes(q));
    const body = $('techRows');
    if (!body) return;
    const table = body.closest('table');
    if (table && table.dataset.eaposTechV4 !== '1') {
      const tr = table.querySelector('thead tr');
      if (tr) tr.innerHTML = '<th>العميل</th><th>الفني المكلف</th><th>رقم الهاتف</th><th>العنوان</th><th>وصف الشغل</th><th>التاريخ</th><th>حالة الأوردر</th><th>إجراء</th>';
      table.dataset.eaposTechV4 = '1';
    }
    body.innerHTML = rows.map(x => `<tr>
      <td><b>${safe(x.customer || x.name || '—')}</b></td>
      <td>${safe(x.techName || '—')}</td>
      <td>${safe(x.phone || '—')}</td>
      <td>${safe(x.address || '—')}</td>
      <td>${safe(x.fault || '—')}</td>
      <td>${safe(x.date || '—')}</td>
      <td><span class="tag ${x.status==='تم الإنجاز والمحاسبة'?'green':'blue'}">${safe(x.status || 'قيد التنفيذ')}</span></td>
      <td>
        <button class="btn small" onclick="openTechnician(db.technicians.find(a=>String(a.id)==='${safe(x.id)}'))">تعديل</button>
        <button class="btn small" onclick="printTechnicianOrder('${safe(x.id)}')">🖨 أوردر</button>
        <button class="btn small red" onclick="deleteTechnician('${safe(x.id)}')">حذف</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="8" class="empty">لا توجد أعمال خارجية مسجلة</td></tr>';
  };

  if (!window.__eaposTechnicianPendingGuards) {
    window.__eaposTechnicianPendingGuards = true;
    const originalGo = window.go;
    if (typeof originalGo === 'function') window.go = function(target) {
      if (window.__eaposPendingTechnicianSale && target !== 'sales') window.__eaposPendingTechnicianSale = null;
      return originalGo.apply(this, arguments);
    };
    const originalClearCart = window.clearCart;
    if (typeof originalClearCart === 'function') window.clearCart = function() {
      const result = originalClearCart.apply(this, arguments);
      window.__eaposPendingTechnicianSale = null;
      return result;
    };
  }
  if (!window.__eaposFinishSaleWrapped && typeof finishSale === 'function') {
    window.__eaposFinishSaleWrapped = true;
    const originalFinishSale = finishSale;
    finishSale = async function(pay) {
      const jobId = window.__eaposPendingTechnicianSale;
      const oldIds = new Set((db.sales || []).map(x => String(x.id)));
      await originalFinishSale(pay);
      const sale = (db.sales || []).find(x => !oldIds.has(String(x.id)));
      if (jobId && sale) {
        window.__eaposPendingTechnicianSale = null;
        const job = (db.technicians || []).find(x => String(x.id) === String(jobId));
        if (job) {
          try {
            if ((db.technicians || []).some(x => String(x.id) !== String(jobId) && String(x.saleId || '') === String(sale.id))) {
              throw new Error('فاتورة البيع مرتبطة بالفعل بشغلانة أخرى');
            }
            await saveRecord('technicians', { ...job, saleId:sale.id });
                  } catch (err) {
            toast('تم حفظ فاتورة البيع، لكن تعذر ربط رقمها بالشغلانة: ' + err.message);
          }
        }
      }
    };
  }

  // ==========================================
  // 6. مرتجع الشراء المتكامل (اختيار فاتورة منفصلة وعرض أصنافها وطباعة الإيصال)
  // ==========================================
  window.openPurchaseReturn = function(targetPurchaseId = null) {
    const purchases = db.purchases || [];
    if (!purchases.length) return toast('لا توجد فواتير شراء مسجلة لعمل مرتجع منها');

    let selectedId = targetPurchaseId;
    if (!selectedId || !purchases.some(p => String(p.id) === String(selectedId))) {
      selectedId = purchases[purchases.length - 1].id;
    }

    const invoiceOptions = purchases.slice().reverse().map(p => {
      const sp = (db.suppliers || []).find(s => String(s.id) === String(p.supplierId));
      const spName = sp ? sp.name : 'مورد غير محدد';
      const dStr = p.date ? String(p.date).slice(0, 10) : '';
      return `<option value="${safe(p.id)}" ${String(p.id) === String(selectedId) ? 'selected' : ''}>${safe(p.id)} — المورد: ${safe(spName)} (${fmt(p.total)}) [${dStr}]</option>`;
    }).join('');

    modal('مرتجع شراء — إرجاع أصناف لمورد', `
      <div style="background:#f8fafc;border:1px solid #cbd5e1;padding:10px;border-radius:8px;margin-bottom:12px">
        <div class="field" style="margin-bottom:8px">
          <label style="font-weight:bold;font-size:13px">اختر فاتورة الشراء المراد عمل مرتجع منها:</label>
          <select id="prInvoiceSelect" onchange="window.onPurchaseReturnInvoiceChange(this.value)" style="width:100%;font-size:13px;padding:6px">
            ${invoiceOptions}
          </select>
        </div>
        <div id="prInvoiceSummaryCard"></div>
      </div>

      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <h4 style="margin:0">أصناف الفاتورة المختارة المتاحة للإرجاع:</h4>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn small primary" onclick="window.setPurchaseReturnAllLines()">إرجاع كل الأصناف المتبقية</button>
          <button type="button" class="btn small" onclick="window.setPurchaseReturnNoneLines()">تفريغ الكميات</button>
        </div>
      </div>

      <div id="prItemsContainer" class="tablewrap" style="max-height:40vh;overflow-y:auto"></div>

      <div style="display:flex;justify-content:space-between;align-items:center;background:#eff6ff;border:1px solid #bfdbfe;padding:10px 14px;border-radius:8px;margin-top:12px">
        <div>إجمالي عدد القطع المرتجعة: <b id="prQtyTotalPreview" style="font-size:15px;color:#1e40af">0</b></div>
        <div>إجمالي مبلغ المرتجع: <b id="prAmountTotalPreview" style="font-size:17px;color:#dc2626">0.00 ج.م</b></div>
      </div>
    `, `
      <button class="btn" onclick="closeModal()">إلغاء</button>
      <button class="btn primary" id="btnConfirmPR" onclick="window.confirmSavePurchaseReturn()">تأكيد وحفظ المرتجع وطباعة الإيصال</button>
    `);

    window.loadPurchaseReturnInvoice(selectedId);
  };

  window.onPurchaseReturnInvoiceChange = function(newId) {
    window.loadPurchaseReturnInvoice(newId);
  };

  window.loadPurchaseReturnInvoice = function(purchaseId) {
    const p = (db.purchases || []).find(x => String(x.id) === String(purchaseId));
    if (!p) return;
    window.__currentPRPurchase = p;

    const sp = (db.suppliers || []).find(s => String(s.id) === String(p.supplierId));
    const previousReturns = (db.purchaseReturns || []).filter(r => String(r.purchaseId) === String(p.id));
    const prevReturnedTotal = previousReturns.reduce((sum, r) => sum + Number(r.total || 0), 0);

    const card = $('prInvoiceSummaryCard');
    if (card) {
      card.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(130px, 1fr));gap:8px;font-size:12px;margin-top:6px">
          <div>المورد: <b>${safe(sp ? sp.name : '—')}</b></div>
          <div>تاريخ الفاتورة: <b>${p.date ? String(p.date).slice(0, 10) : '—'}</b></div>
          <div>إجمالي الفاتورة: <b>${fmt(p.total)}</b></div>
          <div>المرتجع سابقاً: <b style="color:${prevReturnedTotal > 0 ? '#dc2626' : '#64748b'}">${fmt(prevReturnedTotal)}</b></div>
        </div>
      `;
    }

    const container = $('prItemsContainer');
    if (!container) return;

    const items = p.items || [];
    container.innerHTML = `<table>
      <thead>
        <tr>
          <th>الصنف</th>
          <th>سعر الشراء</th>
          <th>الكمية المشتراة</th>
          <th>المتبقي للإرجاع</th>
          <th>الكمية المرتجعة</th>
          <th>الإجمالي</th>
        </tr>
      </thead>
      <tbody>
        ${items.map((line, idx) => {
          const already = (db.purchaseReturns || [])
            .filter(r => String(r.purchaseId) === String(p.id))
            .flatMap(r => r.items || [])
            .filter(z => String(z.id) === String(line.id))
            .reduce((a, z) => a + Number(z.qty || 0), 0);
          const remaining = Math.max(0, Number(line.qty || 0) - already);
          return `<tr>
            <td><b>${safe(line.name)}</b></td>
            <td>${fmt(line.cost)}</td>
            <td>${safe(line.qty)}</td>
            <td><b style="color:${remaining > 0 ? '#16a34a' : '#94a3b8'}">${remaining}</b></td>
            <td>
              <div style="display:flex;gap:4px;justify-content:center;align-items:center">
                <button type="button" class="btn small" onclick="window.stepPRLine(${idx}, -1)" ${remaining === 0 ? 'disabled' : ''}>−</button>
                <input type="number" id="prq_${idx}" min="0" max="${remaining}" value="0" oninput="window.validatePRLines()" style="width:70px;text-align:center" ${remaining === 0 ? 'disabled' : ''}>
                <button type="button" class="btn small" onclick="window.stepPRLine(${idx}, 1)" ${remaining === 0 ? 'disabled' : ''}>＋</button>
                <button type="button" class="btn small" onclick="window.setPRLineAll(${idx})" ${remaining === 0 ? 'disabled' : ''}>الكل</button>
              </div>
            </td>
            <td id="prline_total_${idx}">0.00 ج.م</td>
          </tr>`;
        }).join('') || '<tr><td colspan="6" class="empty">لا توجد أصناف في هذه الفاتورة</td></tr>'}
      </tbody>
    </table>`;

    window.validatePRLines();
  };

  window.stepPRLine = function(idx, delta) {
    const p = window.__currentPRPurchase;
    if (!p) return;
    const input = $(`prq_${idx}`);
    if (!input) return;
    const line = p.items[idx];
    const already = (db.purchaseReturns || [])
      .filter(r => String(r.purchaseId) === String(p.id))
      .flatMap(r => r.items || [])
      .filter(z => String(z.id) === String(line.id))
      .reduce((a, z) => a + Number(z.qty || 0), 0);
    const maxVal = Math.max(0, Number(line.qty || 0) - already);
    const curVal = Math.max(0, Math.min(maxVal, (Number(input.value) || 0) + delta));
    input.value = curVal;
    window.validatePRLines();
  };

  window.setPRLineAll = function(idx) {
    const p = window.__currentPRPurchase;
    if (!p) return;
    const input = $(`prq_${idx}`);
    if (!input) return;
    const line = p.items[idx];
    const already = (db.purchaseReturns || [])
      .filter(r => String(r.purchaseId) === String(p.id))
      .flatMap(r => r.items || [])
      .filter(z => String(z.id) === String(line.id))
      .reduce((a, z) => a + Number(z.qty || 0), 0);
    input.value = Math.max(0, Number(line.qty || 0) - already);
    window.validatePRLines();
  };

  window.setPurchaseReturnAllLines = function() {
    const p = window.__currentPRPurchase;
    if (!p || !p.items) return;
    p.items.forEach((line, idx) => {
      window.setPRLineAll(idx);
    });
  };

  window.setPurchaseReturnNoneLines = function() {
    const p = window.__currentPRPurchase;
    if (!p || !p.items) return;
    p.items.forEach((_, idx) => {
      const input = $(`prq_${idx}`);
      if (input) input.value = 0;
    });
    window.validatePRLines();
  };

  window.validatePRLines = function() {
    const p = window.__currentPRPurchase;
    if (!p || !p.items) return;
    let totalAmount = 0;
    let totalQty = 0;

    p.items.forEach((line, idx) => {
      const input = $(`prq_${idx}`);
      if (!input) return;
      const already = (db.purchaseReturns || [])
        .filter(r => String(r.purchaseId) === String(p.id))
        .flatMap(r => r.items || [])
        .filter(z => String(z.id) === String(line.id))
        .reduce((a, z) => a + Number(z.qty || 0), 0);
      const remaining = Math.max(0, Number(line.qty || 0) - already);
      let q = Math.max(0, Math.min(remaining, Number(input.value) || 0));
      input.value = q;
      const lineCost = q * Number(line.cost || 0);
      totalAmount += lineCost;
      totalQty += q;
      const cell = $(`prline_total_${idx}`);
      if (cell) cell.textContent = fmt(lineCost);
    });

    if ($('prQtyTotalPreview')) $('prQtyTotalPreview').textContent = totalQty;
    if ($('prAmountTotalPreview')) $('prAmountTotalPreview').textContent = fmt(totalAmount);
    return { totalAmount, totalQty };
  };

  window.confirmSavePurchaseReturn = async function() {
    const p = window.__currentPRPurchase;
    if (!p) return toast('لم يتم تحديد فاتورة الشراء');

    const returnItems = [];
    let returnTotal = 0;

    for (let idx = 0; idx < p.items.length; idx++) {
      const line = p.items[idx];
      const input = $(`prq_${idx}`);
      const q = Number(input?.value) || 0;
      if (q > 0) {
        const it = (db.items || []).find(a => String(a.id) === String(line.id));
        if (it && Number(it.qty) + 1e-9 < q * (Number(line.unitFactor)>0?Number(line.unitFactor):1)) {
          return toast(`رصيد المخزن الحالي للصنف (${line.name}) هو ${it.qty} ${it.baseUnit||''}، ولا يكفي لمرتجع هذه الكمية`);
        }
        returnItems.push({
          id: line.id,
          name: line.name,
          cost: Number(line.cost || 0),
          qty: q
        });
        returnTotal += q * Number(line.cost || 0);
      }
    }

    if (!returnItems.length || returnTotal <= 0) {
      return toast('حدد كمية مرتجعة واحدة على الأقل أكبر من الصفر');
    }

    const retRecord = {
      id: nextId('PR', db.purchaseReturns || []),
      purchaseId: p.id,
      supplierId: p.supplierId,
      date: new Date().toISOString(),
      items: returnItems,
      total: Number(returnTotal.toFixed(2))
    };

    try {
      if (window.eaposNative?.createPurchaseReturn) {
        const delta = await window.eaposNative.createPurchaseReturn(retRecord);
        if (typeof mergeSqliteDelta === 'function') mergeSqliteDelta(delta);
        else db = normalizeDatabase(delta);
      } else {
        returnItems.forEach(ri => {
          const it = (db.items || []).find(a => String(a.id) === String(ri.id));
          if (it) it.qty -= ri.qty;
        });
        p.returned = (Number(p.returned) || 0) + returnTotal;
        db.purchaseReturns ||= [];
        db.purchaseReturns.push(retRecord);
        await persist();
      }

      closeModal();
      renderAll();
      toast('تم حفظ مرتجع الشراء بنجاح وتخفيض مديونية المورد');
      setTimeout(() => {
        window.askBeforeInvoicePrint(() => printPurchaseReturnReceipt(retRecord.id));
      }, 150);
    } catch (err) {
      toast('تعذر حفظ مرتجع الشراء: ' + err.message);
    }
  };

  window.printPurchaseReturnReceipt = function(retId) {
    const ret = (db.purchaseReturns || []).find(r => String(r.id) === String(retId));
    if (!ret) return toast('سجل المرتجع غير موجود');
    const sp = (db.suppliers || []).find(s => String(s.id) === String(ret.supplierId));
    const st = db.settings || {};
    const esc = safe;

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'EaPOS')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:14px;font-weight:bold;background:#fee2e2;color:#991b1b;padding:4px;border-radius:4px">إيصال مرتجع مشتريات</div>
        <div style="font-size:11px">رقم المرتجع: <b>${esc(ret.id)}</b> | التاريخ: <b>${new Date(ret.date).toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</b></div>
        <div style="font-size:11px">مرجع فاتورة الشراء الأصلية: <b>${esc(ret.purchaseId || '—')}</b></div>
        <div style="font-size:12px;margin-top:4px">المورد: <b>${esc(sp ? sp.name : '—')}</b></div>
      </div>

      <table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:11px">
        <thead>
          <tr style="background:#eee">
            <th style="border:1px solid #333;padding:4px;text-align:right">الصنف</th>
            <th style="border:1px solid #333;padding:4px;width:40px;text-align:center">الكمية</th>
            <th style="border:1px solid #333;padding:4px;width:55px;text-align:left">السعر</th>
            <th style="border:1px solid #333;padding:4px;width:60px;text-align:left">الإجمالي</th>
          </tr>
        </thead>
        <tbody>
          ${(ret.items || []).map(x => `<tr>
            <td style="border:1px solid #333;padding:4px;text-align:right">${esc(x.name)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:center;font-weight:bold">${esc(x.qty)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:left">${fmt(x.cost)}</td>
            <td style="border:1px solid #333;padding:4px;text-align:left">${fmt(x.qty * x.cost)}</td>
          </tr>`).join('')}
        </tbody>
      </table>

      <div style="border:2px solid #000;padding:8px;border-radius:6px;background:#fef2f2;text-align:center;margin:8px 0">
        <div style="font-size:11px;color:#7f1d1d">إجمالي مبلغ المرتجع المخصوم من حساب المورد</div>
        <div style="font-size:18px;font-weight:bold;color:#b91c1c">${fmt(ret.total)}</div>
      </div>

      <div style="text-align:center;font-size:10px;color:#555;margin-top:8px">
        * تم إرجاع الأصناف للمخزن وخصم القيمة من رصيد المورد في الحسابات.
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'إيصال مرتجع شراء ' + ret.id);
  };

  renderPurchaseReturns = function() {
    const body = $('preturnRows');
    if (!body) return;
    const returns = (db.purchaseReturns || []).slice().reverse();

    const table = body.closest('table');
    if (table && !table.dataset.eaposPRetV2) {
      const tr = table.querySelector('thead tr');
      if (tr) tr.innerHTML = '<th>رقم المرتجع</th><th>المورد</th><th>فاتورة الشراء</th><th>التاريخ</th><th>الإجمالي</th><th>إجراء</th>';
      table.dataset.eaposPRetV2 = '1';
    }

    body.innerHTML = returns.map(r => {
      const sp = (db.suppliers || []).find(s => String(s.id) === String(r.supplierId));
      return `<tr>
        <td><b>${safe(r.id)}</b></td>
        <td>${safe(sp ? sp.name : '—')}</td>
        <td><b>${safe(r.purchaseId || '—')}</b></td>
        <td>${safe(String(r.date || '').slice(0, 10))}</td>
        <td><b style="color:#dc2626">${fmt(r.total)}</b></td>
        <td>
          <button class="btn small" onclick="printPurchaseReturnReceipt('${safe(r.id)}')">🖨 طباعة الإيصال</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">لا توجد مرتجعات شراء مسجلة</td></tr>';
  };
  window.renderPurchaseReturns = renderPurchaseReturns;

  // ==========================================
  // Smart Credit Due & Overdue Calculation Helpers
  // ==========================================
  window.getCustomerOverdueInfo = function(name) {
    const dueInfo = typeof customerDueByName === 'function' ? customerDueByName(name) : { due: 0 };
    if (!dueInfo || Number(dueInfo.due || 0) <= 0.01) return { isDue: false, days: 0, status: 'clear', badge: '' };

    const c = (db.customers || []).find(x => normSearch(x.name) === normSearch(name));
    const graceDays = Number(c?.creditDays || db.settings?.customerCreditDays || 15);

    const unpaidSales = (db.sales || []).filter(s => {
      if (normSearch(s.customer) !== normSearch(name)) return false;
      const net = Math.max(0, Number(s.total || 0) - Number(s.returned || 0));
      return (net - Number(s.paid || 0)) > 0.01;
    }).sort((a, b) => String(a.date).localeCompare(String(b.date)));

    if (!unpaidSales.length) {
      return { isDue: true, days: 0, graceDays, status: 'has_due', badge: `<span class="tag" style="background:#fee2e2;color:#991b1b;font-size:11px">مديونية ${money(dueInfo.due)}</span>` };
    }

    const oldestDate = new Date(unpaidSales[0].date);
    const diffMs = Math.max(0, Date.now() - oldestDate.getTime());
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (days >= graceDays) {
      return {
        isDue: true,
        days,
        graceDays,
        overdueBy: days - graceDays,
        status: 'overdue',
        badge: `<span class="tag red" style="font-weight:bold;font-size:11px;padding:2px 6px" title="تجاوز مهلة السداد (${graceDays} يوم) منذ فاتورة ${unpaidSales[0].id}">⚠️ متأخر ${days} يوم</span>`
      };
    } else {
      const remaining = graceDays - days;
      return {
        isDue: true,
        days,
        graceDays,
        remainingDays: remaining,
        status: 'grace',
        badge: `<span class="tag" style="background:#fef3c7;color:#92400e;border:1px solid #fde68a;font-size:11px;padding:2px 6px" title="ضمن مهلة السداد (${graceDays} يوم) منذ فاتورة ${unpaidSales[0].id}">⏳ متبقي ${remaining} يوم</span>`
      };
    }
  };

  window.getSupplierOverdueInfo = function(sid) {
    const dueInfo = typeof supplierBalance === 'function' ? supplierBalance(sid) : { due: 0 };
    if (!dueInfo || Number(dueInfo.due || 0) <= 0.01) return { isDue: false, days: 0, status: 'clear', badge: '' };

    const s = (db.suppliers || []).find(x => String(x.id) === String(sid));
    const graceDays = Number(s?.creditDays || db.settings?.supplierCreditDays || 30);

    const unpaidPurchases = (db.purchases || []).filter(p => {
      if (String(p.supplierId) !== String(sid)) return false;
      const net = Math.max(0, Number(p.total || 0) - Number(p.returned || 0));
      return (net - Number(p.paid || 0)) > 0.01;
    }).sort((a, b) => String(a.date).localeCompare(String(b.date)));

    if (!unpaidPurchases.length) {
      return { isDue: true, days: 0, graceDays, status: 'has_due', badge: `<span class="tag orange" style="font-size:11px">مستحق للمورد</span>` };
    }

    const oldestDate = new Date(unpaidPurchases[0].date);
    const diffMs = Math.max(0, Date.now() - oldestDate.getTime());
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (days >= graceDays) {
      return {
        isDue: true,
        days,
        graceDays,
        overdueBy: days - graceDays,
        status: 'overdue',
        badge: `<span class="tag red" style="font-weight:bold;font-size:11px;padding:2px 6px" title="تجاوز موعد سداد المورد (${graceDays} يوم) منذ فاتورة ${unpaidPurchases[0].id}">⏰ مستحق السداد (${days} يوم)</span>`
      };
    } else {
      const remaining = graceDays - days;
      return {
        isDue: true,
        days,
        graceDays,
        remainingDays: remaining,
        status: 'grace',
        badge: `<span class="tag" style="background:#e0f2fe;color:#0369a1;border:1px solid #bae6fd;font-size:11px;padding:2px 6px" title="موعد السداد بعد ${remaining} يوم">⏳ متبقي ${remaining} يوم</span>`
      };
    }
  };

  // ==========================================
  // 7. كشف حساب المورد (طباعة كشف الحساب 80 مم حراري صامت + A4)
  // ==========================================
  function buildSupplierStatementData(sid, f, t) {
    const s = (db.suppliers || []).find(sp => String(sp.id) === String(sid));
    if (!s) return null;

    const events = [];
    (db.purchases || []).filter(x => String(x.supplierId) === String(sid)).forEach(x => {
      events.push({ date: x.date, label: 'فاتورة شراء #' + x.id, debit: Number(x.total || 0), credit: 0, ref: x.id, type: 'purchase' });
    });
    (db.purchaseReturns || []).filter(x => String(x.supplierId) === String(sid)).forEach(x => {
      events.push({ date: x.date, label: 'مرتجع شراء #' + x.id, debit: 0, credit: Number(x.total || 0), ref: x.id, type: 'return' });
    });

    const directPayments = (db.supplierPayments || []).filter(x => String(x.supplierId) === String(sid));
    if (directPayments.length > 0) {
      directPayments.forEach(x => {
        events.push({
          date: x.date,
          label: x.initial ? 'مدفوع نقداً عند الفاتورة' : ('دفعة سداد للمورد' + (x.note ? ` (${x.note})` : '')),
          debit: 0,
          credit: Number(x.amount || 0),
          ref: x.id,
          type: 'payment'
        });
      });
      const totalSpays = directPayments.reduce((a, x) => a + Number(x.amount || 0), 0);
      const totalPurchasesPaid = (db.purchases || []).filter(x => String(x.supplierId) === String(sid)).reduce((a, x) => a + Number(x.paid || 0), 0);
      const unrecordedPaid = Math.max(0, totalPurchasesPaid - totalSpays);
      if (unrecordedPaid > 0.01) {
        events.push({
          date: new Date().toISOString(),
          label: 'مدفوعات فواتير مسجلة',
          debit: 0,
          credit: unrecordedPaid,
          ref: 'INV-PAID',
          type: 'payment'
        });
      }
    } else {
      (db.purchases || []).filter(x => String(x.supplierId) === String(sid)).forEach(x => {
        if (Number(x.paid || 0) > 0) {
          events.push({ date: x.date, label: 'مسدد عن فاتورة #' + x.id, debit: 0, credit: Number(x.paid), ref: x.id, type: 'payment' });
        }
      });
    }

    events.sort((a, b) => String(a.date).localeCompare(String(b.date)));

    const priorEvents = events.filter(x => f && String(x.date).slice(0, 10) < f);
    const priorDebit = priorEvents.reduce((a, x) => a + x.debit, 0);
    const priorCredit = priorEvents.reduce((a, x) => a + x.credit, 0);
    const openingBalance = priorDebit - priorCredit;

    const filteredEvents = events.filter(x => (!f || String(x.date).slice(0, 10) >= f) && (!t || String(x.date).slice(0, 10) <= t));

    return { s, events, priorEvents, openingBalance, filteredEvents, f, t };
  }

  window.printSupplierStatement = function(supplierId = null) {
    let s = supplierId ? (db.suppliers || []).find(sp => String(sp.id) === String(supplierId)) : null;
    if (!s) {
      const title = $('supplierStatementTitle')?.textContent || '';
      s = (db.suppliers || []).find(sp => title.includes(sp.name));
    }
    if (!s && (db.suppliers || []).length === 1) s = db.suppliers[0];
    if (!s) return toast('اختر مورداً أولاً لعرض وطباعة كشف حسابه');

    const f = $('supplierLedgerFrom')?.value || $('supplierDateFrom')?.value || '';
    const t = $('supplierLedgerTo')?.value || $('supplierDateTo')?.value || '';

    const data = buildSupplierStatementData(s.id, f, t);
    if (!data) return;

    let balance = data.openingBalance;
    let periodDebit = 0;
    let periodCredit = 0;

    let rowsHtml = '';
    if (f && data.openingBalance !== 0) {
      rowsHtml += `<tr>
        <td style="border:1px solid #333;padding:3px;text-align:center">${f}</td>
        <td style="border:1px solid #333;padding:3px;text-align:right"><b>رصيد سابق منقول</b></td>
        <td style="border:1px solid #333;padding:3px;text-align:center">${data.openingBalance > 0 ? fmt(data.openingBalance) : '—'}</td>
        <td style="border:1px solid #333;padding:3px;text-align:center">${data.openingBalance < 0 ? fmt(Math.abs(data.openingBalance)) : '—'}</td>
        <td style="border:1px solid #333;padding:3px;text-align:center;font-weight:bold">${fmt(data.openingBalance)}</td>
      </tr>`;
    }

    rowsHtml += data.filteredEvents.map(x => {
      balance += (x.debit - x.credit);
      periodDebit += x.debit;
      periodCredit += x.credit;
      return `<tr>
        <td style="border:1px solid #333;padding:3px;text-align:center">${String(x.date || '').slice(0, 10)}</td>
        <td style="border:1px solid #333;padding:3px;text-align:right">${safe(x.label)}</td>
        <td style="border:1px solid #333;padding:3px;text-align:center">${x.debit > 0 ? fmt(x.debit) : '—'}</td>
        <td style="border:1px solid #333;padding:3px;text-align:center">${x.credit > 0 ? fmt(x.credit) : '—'}</td>
        <td style="border:1px solid #333;padding:3px;text-align:center;font-weight:bold">${fmt(balance)}</td>
      </tr>`;
    }).join('');

    const st = db.settings || {};
    const esc = safe;
    const finalBalance = balance;

    const html = `
      <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px">
        <h3 style="margin:2px 0;font-size:16px">${esc(st.shopName || 'EaPOS')}</h3>
        ${st.shopPhone ? `<div style="font-size:11px">هاتف: ${esc(st.shopPhone)}</div>` : ''}
        <div style="margin:6px 0;font-size:13px;font-weight:bold;background:#f1f5f9;padding:5px;border-radius:4px">كشف حساب مورد: ${esc(s.name)}</div>
        ${s.phone ? `<div style="font-size:11px">هاتف المورد: <b>${esc(s.phone)}</b></div>` : ''}
        <div style="font-size:11px">تاريخ الاستخراج: ${new Date().toLocaleString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</div>
        ${(f || t) ? `<div style="font-size:10px;color:#555">الفترة من ${f || 'البداية'} إلى ${t || 'اليوم'}</div>` : ''}
      </div>

      <table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:10px">
        <thead>
          <tr style="background:#eee">
            <th style="border:1px solid #333;padding:3px;width:55px">التاريخ</th>
            <th style="border:1px solid #333;padding:3px">البيان</th>
            <th style="border:1px solid #333;padding:3px;width:40px">مدين</th>
            <th style="border:1px solid #333;padding:3px;width:40px">دائن</th>
            <th style="border:1px solid #333;padding:3px;width:45px">الرصيد</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:8px">لا توجد حركات في الفترة</td></tr>'}
        </tbody>
      </table>

      <div style="border:1px solid #333;padding:6px;border-radius:6px;background:#f8fafc;font-size:11px;line-height:1.6;margin-top:8px">
        <div style="display:flex;justify-content:space-between"><span>مشتريات الفترة (مدين):</span><b>${fmt(periodDebit)}</b></div>
        <div style="display:flex;justify-content:space-between"><span>مسدد الفترة (دائن):</span><b>${fmt(periodCredit)}</b></div>
        <div style="display:flex;justify-content:space-between;border-top:1px dashed #777;padding-top:4px;margin-top:4px;font-size:13px">
          <span><b>صافي الرصيد المستحق:</b></span>
          <b style="color:${finalBalance > 0.01 ? '#dc2626' : finalBalance < -0.01 ? '#2563eb' : '#16a34a'}">
            ${fmt(Math.abs(finalBalance))} ${finalBalance > 0.01 ? 'ج.م (مستحق للمورد)' : finalBalance < -0.01 ? 'ج.م (رصيد دائن لصالحنا)' : 'ج.م (خالص)'}
          </b>
        </div>
      </div>
    `;
    window.eaposSilentThermalPrint(html, 'كشف حساب مورد ' + s.name);
  };

  window.printSupplierStatementA4 = function(supplierId = null) {
    let s = supplierId ? (db.suppliers || []).find(sp => String(sp.id) === String(supplierId)) : null;
    if (!s) {
      const title = $('supplierStatementTitle')?.textContent || '';
      s = (db.suppliers || []).find(sp => title.includes(sp.name));
    }
    if (!s && (db.suppliers || []).length === 1) s = db.suppliers[0];
    if (!s) return toast('اختر مورداً أولاً لعرض وطباعة كشف حسابه');

    const f = $('supplierLedgerFrom')?.value || $('supplierDateFrom')?.value || '';
    const t = $('supplierLedgerTo')?.value || $('supplierDateTo')?.value || '';

    const data = buildSupplierStatementData(s.id, f, t);
    if (!data) return;

    let balance = data.openingBalance;
    let periodDebit = 0;
    let periodCredit = 0;

    let rowsHtml = '';
    if (f && data.openingBalance !== 0) {
      rowsHtml += `<tr>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${f}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:right"><b>رصيد سابق منقول</b></td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${data.openingBalance > 0 ? fmt(data.openingBalance) : '—'}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${data.openingBalance < 0 ? fmt(Math.abs(data.openingBalance)) : '—'}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center"><b>${fmt(data.openingBalance)}</b></td>
      </tr>`;
    }

    rowsHtml += data.filteredEvents.map(x => {
      balance += (x.debit - x.credit);
      periodDebit += x.debit;
      periodCredit += x.credit;
      return `<tr>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${String(x.date || '').slice(0, 10)}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:right">${safe(x.label)}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${x.debit > 0 ? fmt(x.debit) : '—'}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center">${x.credit > 0 ? fmt(x.credit) : '—'}</td>
        <td style="border:1px solid #ccd;padding:6px;text-align:center"><b>${fmt(balance)}</b></td>
      </tr>`;
    }).join('');

    const st = db.settings || {};
    const finalBalance = balance;

    const a4Html = `
      <div style="font-family:Tahoma,Arial,sans-serif;direction:rtl;padding:15px">
        <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #333;padding-bottom:10px;margin-bottom:15px">
          <div>
            <h2 style="margin:0">${safe(st.shopName || 'EaPOS')}</h2>
            ${st.shopPhone ? `<div>هاتف: ${safe(st.shopPhone)}</div>` : ''}
            ${st.shopAddress ? `<div>عنوان: ${safe(st.shopAddress)}</div>` : ''}
          </div>
          <div style="text-align:left">
            <h3 style="margin:0;color:#2563eb">كشف حساب مورد</h3>
            <div>التاريخ: ${new Date().toLocaleDateString((db?.settings?.numberFormat==='latin')?'en-US':'ar-EG')}</div>
            ${(f || t) ? `<div>الفترة: ${f || 'البداية'} إلى ${t || 'اليوم'}</div>` : ''}
          </div>
        </div>

        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:10px;border-radius:6px;margin-bottom:15px;display:flex;gap:25px">
          <div>اسم المورد: <b>${safe(s.name)}</b></div>
          ${s.phone ? `<div>الهاتف: <b>${safe(s.phone)}</b></div>` : ''}
          ${s.person ? `<div>المسؤول: <b>${safe(s.person)}</b></div>` : ''}
        </div>

        <table style="width:100%;border-collapse:collapse;margin-bottom:20px">
          <thead>
            <tr style="background:#f1f5f9">
              <th style="border:1px solid #cbd5e1;padding:8px;text-align:center">التاريخ</th>
              <th style="border:1px solid #cbd5e1;padding:8px;text-align:right">البيان والتفاصيل</th>
              <th style="border:1px solid #cbd5e1;padding:8px;text-align:center;width:90px">مدين (+)</th>
              <th style="border:1px solid #cbd5e1;padding:8px;text-align:center;width:90px">دائن (-)</th>
              <th style="border:1px solid #cbd5e1;padding:8px;text-align:center;width:100px">الرصيد</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:12px">لا توجد حركات في الفترة</td></tr>'}
          </tbody>
        </table>

        <div style="display:flex;justify-content:flex-end">
          <div style="width:320px;border:1px solid #333;padding:10px;border-radius:6px;background:#f8fafc">
            <div style="display:flex;justify-content:space-between;margin-bottom:6px"><span>إجمالي المشتريات:</span><b>${fmt(periodDebit)} ج.م</b></div>
            <div style="display:flex;justify-content:space-between;margin-bottom:6px"><span>إجمالي المسدد والمرتجع:</span><b>${fmt(periodCredit)} ج.م</b></div>
            <div style="display:flex;justify-content:space-between;border-top:2px solid #333;padding-top:6px;font-size:15px">
              <span><b>الرصيد النهائي المستحق:</b></span>
              <b style="color:${finalBalance > 0.01 ? '#dc2626' : '#16a34a'}">${fmt(Math.abs(finalBalance))} ج.م</b>
            </div>
          </div>
        </div>
      </div>
    `;

    if (typeof printWin === 'function') printWin(a4Html);
    else window.eaposSilentThermalPrint(a4Html, 'كشف حساب مورد ' + s.name);
  };

  const oldRenderSupplierLedger = window.renderSupplierLedger;
  window.renderSupplierLedger = function() {
    if (typeof oldRenderSupplierLedger === 'function') oldRenderSupplierLedger();
    if (!$('supplierLedgerRows')) return;
    const q = normSearch($('supplierLedgerSearch')?.value || '');
    const list = (db.suppliers || []).filter(s => normSearch(s.name + ' ' + (s.phone || '')).includes(q));
    $('supplierLedgerRows').innerHTML = list.map(s => {
      const b = typeof supplierBalance === 'function' ? supplierBalance(s.id) : { gross:0, returns:0, paid:0, due:0 };
      const od = typeof getSupplierOverdueInfo === 'function' ? getSupplierOverdueInfo(s.id) : { badge: '' };
      return `<tr>
        <td><b>${safe(s.name)}</b></td>
        <td>${fmt(b.gross)}</td>
        <td>${fmt(b.returns)}</td>
        <td>${fmt(b.paid)}</td>
        <td>
          <b style="color:${b.due > 0 ? '#dc2626' : '#16a34a'}">${fmt(b.due)}</b>${b.credit ? `<small class="muted"> — رصيد مقدم ${fmt(b.credit)}</small>` : ''}
          ${od.badge ? `<div style="margin-top:3px">${od.badge}</div>` : ''}
        </td>
        <td>
          <button class="btn small primary" onclick="showSupplierStatement('${s.id}')">عرض الكشف</button>
          <button class="btn small" onclick="printSupplierStatement('${s.id}')">🖨 كشف حساب</button>
          <button class="btn small" onclick="supplierPayment('${s.id}')">دفع</button>
          <button class="btn small red" onclick="deleteSupplier('${s.id}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">لا يوجد موردون مطابقون</td></tr>';
  };

  /* ==========================================================================
     Customer, Supplier, and Cashbox Deletion & Management
     ========================================================================== */

  window.deleteCustomer = async function(id) {
    const customer = (db.customers || []).find(x => String(x.id) === String(id)) ||
      (db.customers || []).find(x => normSearch(x.name) === normSearch(id));
    if (!customer) return toast('العميل غير موجود');
    const name = customer.name;
    const balance = typeof customerDueByName === 'function' ? customerDueByName(name).due : 0;
    if (Number(balance || 0) > 0.009) return toast('لا يمكن حذف العميل قبل سداد كامل المديونية: ' + money(balance));
    const hasHistory = (db.sales || []).some(x => normSearch(x.customer) === normSearch(name)) ||
      (db.customerPayments || []).some(x => normSearch(x.customer) === normSearch(name)) ||
      (db.customerCredits || []).some(x => normSearch(x.customer) === normSearch(name)) ||
      (db.quotations || []).some(x => normSearch(x.customer) === normSearch(name)) ||
      Number(customer.openingBalance || 0) !== 0;
    if (hasHistory) {
      if (customer.archived) return toast('العميل مؤرشف بالفعل');
      if (!confirm('رصيد العميل صفر، لكن له سجلات سابقة. سيتم أرشفته مع الاحتفاظ بالفواتير والتحصيلات وكشف الحساب. هل تريد المتابعة؟')) return;
      customer.archived = true;
      customer.archivedAt = new Date().toISOString();
      audit('customer_archived', { customerId: id, customer: name, historicalRecordsPreserved: true });
    } else {
      if (!confirm(`هل تريد حذف العميل (${name}) نهائيًا؟ لا توجد له حركات مالية مرتبطة.`)) return;
      db.customers = (db.customers || []).filter(x => String(x.id) !== String(customer.id));
      audit('customer_deleted_without_history', { customerId: id, customer: name });
    }
    try {
      if (typeof persist === 'function') await persist();
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      renderCustomers();
      renderCustomerLedger();
      if (typeof renderAll === 'function') renderAll();
      toast(hasHistory ? 'تمت أرشفة العميل مع الاحتفاظ بسجلاته' : 'تم حذف العميل');
    } catch (err) {
      try { if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState()); } catch {}
      toast('تعذر حفظ إجراء العميل: ' + err.message);
    }
  };

  window.deleteCustomerByName = function(name) {
    return window.deleteCustomer(name);
  };

  window.deleteSupplier = async function(id) {
    const supplier = (db.suppliers || []).find(x => String(x.id) === String(id));
    if (!supplier) return toast('المورد غير موجود');
    const balance = typeof supplierBalance === 'function' ? supplierBalance(id).due : 0;
    if (Number(balance || 0) > 0.009) return toast('لا يمكن حذف المورد قبل تسوية كامل المديونية: ' + money(balance));
    const hasHistory = (db.purchases || []).some(x => String(x.supplierId) === String(id)) ||
      (db.purchaseReturns || []).some(x => String(x.supplierId) === String(id)) ||
      (db.supplierPayments || []).some(x => String(x.supplierId) === String(id)) ||
      (db.supplierCredits || []).some(x => String(x.supplierId) === String(id)) ||
      Number(supplier.openingBalance || 0) !== 0;
    if (hasHistory) {
      if (supplier.archived) return toast('المورد مؤرشف بالفعل');
      if (!confirm('رصيد المورد صفر، لكن له فواتير أو دفعات أو مرتجعات سابقة. سيتم أرشفته مع الاحتفاظ بكامل السجلات. هل تريد المتابعة؟')) return;
      supplier.archived = true;
      supplier.archivedAt = new Date().toISOString();
      audit('supplier_archived', { supplierId: id, supplier: supplier.name, historicalRecordsPreserved: true });
    } else {
      if (!confirm(`هل تريد حذف المورد (${supplier.name}) نهائيًا؟ لا توجد له حركات مرتبطة.`)) return;
      db.suppliers = (db.suppliers || []).filter(x => String(x.id) !== String(id));
      audit('supplier_deleted_without_history', { supplierId: id, supplier: supplier.name });
    }
    try {
      if (typeof persist === 'function') await persist();
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      renderSuppliers();
      if (typeof renderSupplierLedger === 'function') renderSupplierLedger();
      if (typeof renderAll === 'function') renderAll();
      toast(hasHistory ? 'تمت أرشفة المورد مع الاحتفاظ بسجلاته' : 'تم حذف المورد');
    } catch (err) {
      try { if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState()); } catch {}
      toast('تعذر حفظ إجراء المورد: ' + err.message);
    }
  };

  window.deleteCashMovement = async function(id) {
    const m = (db.cashMovements || []).find(x => String(x.id) === String(id));
    if (!m) return toast('حركة الخزنة غير موجودة');

    const desc = m.description || m.ref || 'حركة نقدية';
    const amt = typeof money === 'function' ? money(m.amount) : `${m.amount} ج.م`;
    if (!confirm(`هل أنت متأكد من حذف حركة الخزنة رقم (${m.id})؟\nالبيان: ${desc}\nالمبلغ: ${amt}\nسيتم حذفها نهائياً وتحديث رصيد الخزنة.`)) return;

    try {
      db.cashMovements = (db.cashMovements || []).filter(x => String(x.id) !== String(id));

      if (typeof persist === 'function') await persist();
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());
      db.cashMovements = (db.cashMovements || []).filter(x => String(x.id) !== String(id));

      renderCashbox();
      if (typeof renderAll === 'function') renderAll();
      toast('تم حذف حركة الخزنة وتحديث الرصيد بنجاح');
    } catch (err) {
      try { if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState()); } catch {}
      toast('تعذر حذف حركة الخزنة: ' + err.message);
    }
  };

  window.openEditCashMovement = function(id) {
    const m = (db.cashMovements || []).find(x => String(x.id) === String(id));
    if (!m) return toast('حركة الخزنة غير موجودة');

    const d = m.date ? String(m.date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    modal('تعديل حركة الخزنة', `
      <div class="formgrid">
        <div class="field span2">
          <label>البيان / الوصف *</label>
          <input id="editCmDesc" value="${safe(m.description || '')}" placeholder="اكتب وصف الحركة">
        </div>
        <div class="field">
          <label>المبلغ *</label>
          <input id="editCmAmount" type="number" step="any" min="0" value="${m.amount || 0}">
        </div>
        <div class="field">
          <label>النوع *</label>
          <select id="editCmDirection">
            <option value="in" ${m.direction === 'in' ? 'selected' : ''}>مقبوضات (تحصيل / توريد)</option>
            <option value="out" ${m.direction === 'out' ? 'selected' : ''}>مدفوعات (صرف)</option>
          </select>
        </div>
        <div class="field span2">
          <label>التاريخ *</label>
          <input id="editCmDate" type="date" value="${d}">
        </div>
      </div>
    `, `
      <button class="btn" type="button" onclick="closeModal()">إلغاء</button>
      <button class="btn primary" type="button" onclick="saveEditCashMovement('${safe(id)}')">حفظ التعديل</button>
    `);
  };

  window.saveEditCashMovement = async function(id) {
    const m = (db.cashMovements || []).find(x => String(x.id) === String(id));
    if (!m) return toast('حركة الخزنة غير موجودة');

    const desc = $('editCmDesc')?.value?.trim();
    const amount = Number($('editCmAmount')?.value);
    const direction = $('editCmDirection')?.value;
    const date = $('editCmDate')?.value;

    if (!desc || !Number.isFinite(amount) || amount <= 0 || !date || !['in', 'out'].includes(direction)) {
      return toast('يرجى ملء جميع الحقول المطلوبة بمبلغ صحيح');
    }

    try {
      m.description = desc;
      m.amount = amount;
      m.direction = direction;
      m.date = new Date(date + 'T12:00:00').toISOString();

      if (typeof persist === 'function') await persist();
      if (window.eaposNative?.loadState) db = normalizeDatabase(await window.eaposNative.loadState());

      closeModal();
      renderCashbox();
      if (typeof renderAll === 'function') renderAll();
      toast('تم تعديل حركة الخزنة وتحديث الرصيد بنجاح');
    } catch (err) {
      toast('تعذر تعديل حركة الخزنة: ' + err.message);
    }
  };

  renderCustomers = function() {
    const tb = $('customerRows');
    if (!tb) return;
    const q = normSearch($('customerSearch')?.value || '');
    const list = (db.customers || []).filter(x => normSearch(x.name + ' ' + (x.phone || '') + ' ' + (x.address || '')).includes(q));
    tb.innerHTML = list.map(x => {
      const od = typeof getCustomerOverdueInfo === 'function' ? getCustomerOverdueInfo(x.name) : { badge: '' };
      return `
      <tr>
        <td>
          <b>${escapeHtml(x.name)}</b>
          ${od.badge ? `<div style="margin-top:3px">${od.badge}</div>` : ''}
        </td>
        <td>${escapeHtml(x.phone || '—')}</td>
        <td>${escapeHtml(x.address || '—')}</td>
        <td>${escapeHtml(x.note || '—')}</td>
        <td>
          <button class="btn small" type="button" onclick="openCustomer(db.customers.find(a=>a.id==='${safe(x.id)}'))">تعديل</button>
          <button class="btn small red" type="button" onclick="deleteCustomer('${safe(x.id)}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="5" class="empty">لا يوجد عملاء</td></tr>';
  };

  renderCustomerLedger = function() {
    const tb = $('customerLedgerRows');
    if (!tb) return;
    const q = normSearch($('customerLedgerSearch')?.value || '');
    const names = [...new Set([...(db.customers || []).map(x => x.name), ...(db.sales || []).map(x => x.customer).filter(Boolean)])];
    const a = names.filter(n => normSearch(n).includes(q)).map(name => ({ name, ...(typeof customerDueByName === 'function' ? customerDueByName(name) : { total:0, paid:0, due:0 }) }));
    tb.innerHTML = a.map(x => {
      const od = typeof getCustomerOverdueInfo === 'function' ? getCustomerOverdueInfo(x.name) : { badge: '' };
      return `
      <tr>
        <td><b>${escapeHtml(x.name)}</b></td>
        <td>${money(x.total)}</td>
        <td>${money(x.paid)}</td>
        <td>
          <b>${money(x.due)}</b>${x.credit ? `<small class="muted"> — مقدم ${money(x.credit)}</small>` : ''}
          ${od.badge ? `<div style="margin-top:3px">${od.badge}</div>` : ''}
        </td>
        <td>
          <button class="btn small primary" type="button" onclick="customerPayment('${String(x.name).replace(/'/g, "\\'")}')">تسجيل تحصيل</button>
          <button class="btn small" type="button" onclick="showCustomerStatement('${String(x.name).replace(/'/g, "\\'")}')">كشف</button>
          <button class="btn small red" type="button" onclick="deleteCustomerByName('${String(x.name).replace(/'/g, "\\'")}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="5" class="empty">لا توجد حسابات عملاء</td></tr>';
  };

  renderSuppliers = function() {
    const tb = $('supplierRows');
    if (!tb) return;
    const q = normSearch($('supplierSearch')?.value || '');
    const list = (db.suppliers || []).filter(s => normSearch(s.name + ' ' + (s.phone || '') + ' ' + (s.person || '')).includes(q));
    tb.innerHTML = list.map(s => {
      const due = typeof supplierDue === 'function' ? supplierDue(s.id) : 0;
      const od = typeof getSupplierOverdueInfo === 'function' ? getSupplierOverdueInfo(s.id) : { badge: '' };
      return `
      <tr>
        <td><b>${escapeHtml(s.name)}</b></td>
        <td>${escapeHtml(s.person || '—')}</td>
        <td>${escapeHtml(s.phone || '—')}</td>
        <td>${money((db.purchases || []).filter(p => p.supplierId === s.id).reduce((a, p) => a + Number(p.total || 0), 0))}</td>
        <td>
          <b>${money(due)}</b>
          ${od.badge ? `<div style="margin-top:3px">${od.badge}</div>` : ''}
        </td>
        <td>
          <button class="btn small" type="button" onclick="openSupplier(db.suppliers.find(a=>a.id==='${safe(s.id)}'))">تعديل</button>
          <button class="btn small primary" type="button" onclick="supplierPayment('${safe(s.id)}')">تسجيل دفعة</button>
          <button class="btn small red" type="button" onclick="deleteSupplier('${safe(s.id)}')">حذف</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">لا يوجد موردون</td></tr>';
  };

  const proOldRenderCashbox = renderCashbox;
  renderCashbox = function() {
    const rows = db.cashMovements || [];
    const opening = Number(db.settings?.openingCash || 0);
    const totalIn = rows.filter(x => x.direction === 'in').reduce((a, x) => a + Number(x.amount || 0), 0);
    const totalOut = rows.filter(x => x.direction === 'out').reduce((a, x) => a + Number(x.amount || 0), 0);
    const continuousBalance = opening + totalIn - totalOut;

    const from = $('cashFrom')?.value || '', to = $('cashTo')?.value || '', type = $('cashType')?.value || 'all';
    const f = rows.filter(x => {
      if (type !== 'all' && x.direction !== type) return false;
      if (from && String(x.date).slice(0, 10) < from) return false;
      if (to && String(x.date).slice(0, 10) > to) return false;
      return true;
    }).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const periodIn = f.filter(x => x.direction === 'in').reduce((a, x) => a + Number(x.amount || 0), 0);
    const periodOut = f.filter(x => x.direction === 'out').reduce((a, x) => a + Number(x.amount || 0), 0);

    if ($('cashBalance')) $('cashBalance').textContent = money(continuousBalance);
    if ($('cashIn')) $('cashIn').textContent = money(from || to ? periodIn : totalIn);
    if ($('cashOut')) $('cashOut').textContent = money(from || to ? periodOut : totalOut);

    const cardRows = db.cardTransactions || [];
    const cardNet = cardRows.reduce((a, x) => a + (x.direction === 'in' ? 1 : -1) * Number(x.amount || 0), 0);
    if ($('cardNet')) $('cardNet').textContent = money(cardNet);

    const tb = $('cashRows');
    if (!tb) return;
    const hr = tb.closest('table')?.tHead?.rows?.[0];
    if (hr && !hr.dataset.cashProAct) {
      if (!hr.querySelector('.cashactth')) {
        hr.insertAdjacentHTML('beforeend', '<th class="cashactth">إجراء</th>');
      }
      hr.dataset.cashProAct = '1';
    }

    tb.innerHTML = f.map(m => `
      <tr>
        <td>${new Date(m.date).toLocaleString((db?.settings?.numberFormat === 'latin') ? 'en-US' : 'ar-EG')}</td>
        <td>${escapeHtml(m.description || '')}</td>
        <td><span class="tag ${m.direction === 'in' ? 'green' : 'orange'}">${m.direction === 'in' ? 'مقبوضات' : 'مدفوعات'}</span></td>
        <td><b>${money(m.amount)}</b></td>
        <td>${escapeHtml(m.ref || '—')}</td>
        <td class="cashactcell">
          <button class="btn small" type="button" onclick="openEditCashMovement('${safe(m.id || '')}')">تعديل</button>
          <button class="btn small red" type="button" onclick="deleteCashMovement('${safe(m.id || '')}')">حذف</button>
        </td>
      </tr>
    `).join('') || '<tr><td colspan="6" class="empty">لا توجد حركات خزنة</td></tr>';
  };

  function setupSupplierStatementPrintButton() {
    const stmtPanel = $('supplierStatement');
    if (!stmtPanel || $('btnPrintSupplierStmt')) return;
    const head = stmtPanel.querySelector('.panelhead');
    if (head) {
      const btnThermal = document.createElement('button');
      btnThermal.id = 'btnPrintSupplierStmt';
      btnThermal.className = 'btn primary small';
      btnThermal.textContent = '🖨 طباعة ريسيت';
      btnThermal.type = 'button';
      btnThermal.onclick = () => window.printSupplierStatement();

      const btnA4 = document.createElement('button');
      btnA4.id = 'btnPrintSupplierStmtA4';
      btnA4.className = 'btn small';
      btnA4.textContent = '📄 طباعة A4';
      btnA4.type = 'button';
      btnA4.onclick = () => window.printSupplierStatementA4();

      head.insertBefore(btnA4, head.lastElementChild);
      head.insertBefore(btnThermal, head.lastElementChild);
    }
  }
  setupSupplierStatementPrintButton();

  // ==========================================
  // Global Enter Key Navigation between items and fields
  // ==========================================
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter' || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (!target) return;

    // 1. Enter in saleSearch input:
    if (target.id === 'saleSearch') {
      const results = $('saleResults')?.querySelectorAll('.sale-search-item');
      if (results && results.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        results[0].click();
        return;
      }
    }

    // 2. Enter in directPSearch (purchase search):
    if (target.id === 'directPSearch') {
      const results = $('directPResults')?.querySelectorAll('.p-search-item');
      if (results && results.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        results[0].click();
        return;
      }
    }

    // 3. Enter in sales cart quantity input:
    if (target.classList?.contains('cart-qty-input') || (target.id && target.id.startsWith('cLineQty_'))) {
      e.preventDefault();
      e.stopPropagation();
      const currentIdx = parseInt(target.id.replace('cLineQty_', ''), 10);
      const nextInput = document.getElementById(`cLineQty_${currentIdx + 1}`);
      if (nextInput) {
        nextInput.focus();
        nextInput.select();
      } else {
        const search = $('saleSearch');
        if (search) { search.focus(); search.select(); }
      }
      return;
    }

    // 4. Enter in direct purchase cart quantity input:
    if (target.id && target.id.startsWith('pLineQty_')) {
      e.preventDefault();
      e.stopPropagation();
      const idx = parseInt(target.id.replace('pLineQty_', ''), 10);
      const costInput = document.getElementById(`pLineCost_${idx}`);
      if (costInput) {
        costInput.focus();
        costInput.select();
      }
      return;
    }

    // 5. Enter in direct purchase cart cost input:
    if (target.id && target.id.startsWith('pLineCost_')) {
      e.preventDefault();
      e.stopPropagation();
      const idx = parseInt(target.id.replace('pLineCost_', ''), 10);
      const nextQty = document.getElementById(`pLineQty_${idx + 1}`);
      if (nextQty) {
        nextQty.focus();
        nextQty.select();
      } else {
        const search = $('directPSearch');
        if (search) { search.focus(); search.select(); }
      }
      return;
    }
  }, true);

  // Attach wrappers for renderAll
  const baseRenderAll = renderAll;
  renderAll = function() {
    baseRenderAll();
    renderPurchases();
    renderDirectPCart();
    renderSalesHistory();
    renderItems();
    renderQuickItems();
    renderPurchaseReturns();
    renderCustomers();
    renderCustomerLedger();
    renderSuppliers();
    renderCashbox();
    setupCustomerAutocomplete();
    setupSupplierStatementPrintButton();
  };

  // Remove logout button per user request
  const removeLogoutBtn = () => {
    const b = $('eaposLogoutButton');
    if (b) b.remove();
    document.querySelectorAll('button').forEach(btn => {
      if (btn.id === 'eaposLogoutButton' || btn.textContent.trim() === 'تسجيل الخروج') {
        btn.remove();
      }
    });
  };
  removeLogoutBtn();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', removeLogoutBtn);
  }
  setInterval(removeLogoutBtn, 500);

  // --- Smart Overdue Banners on Home Screen ---
  const proOldRefreshHome = window.refreshHome;
  window.refreshHome = function() {
    if (typeof proOldRefreshHome === 'function') {
      try { proOldRefreshHome(); } catch (e) { console.warn(e); }
    }
    const home = $('home');
    if (!home) return;

    // 1. Overdue Customers Alert Banner
    const names = [...new Set([...(db.customers || []).map(x => x.name), ...(db.sales || []).map(x => x.customer).filter(Boolean)])];
    const overdueCusts = names.map(n => ({ name: n, ...getCustomerOverdueInfo(n), due: (typeof customerDueByName === 'function' ? customerDueByName(n)?.due : 0) }))
                              .filter(x => x.status === 'overdue');
    let custBanner = $('homeCustOverdueBanner');
    if (overdueCusts.length > 0) {
      const totalDue = overdueCusts.reduce((s, x) => s + Number(x.due || 0), 0);
      if (!custBanner) {
        home.insertAdjacentHTML('afterbegin', `
          <div id="homeCustOverdueBanner" style="margin-bottom:12px;background:#fef2f2;border:1px solid #ef4444;color:#991b1b;padding:12px 16px;border-radius:8px;display:flex;justify-content:space-between;align-items:center;cursor:pointer" onclick="go('customers');">
            <div>
              <span style="font-weight:bold;font-size:14px">⚠️ تنبيه مديونيات العملاء: يوجد <span id="homeCustOverdueCount">${overdueCusts.length}</span> عميل تجاوزوا مهلة السداد (إجمالي: <span id="homeCustOverdueSum">${money(totalDue)}</span>)</span>
            </div>
            <button class="btn small" style="background:#dc2626;color:white;border:none">عرض كشف العملاء</button>
          </div>
        `);
      } else {
        const cCount = $('homeCustOverdueCount');
        const cSum = $('homeCustOverdueSum');
        if (cCount) cCount.textContent = overdueCusts.length;
        if (cSum) cSum.textContent = money(totalDue);
        custBanner.style.display = 'flex';
      }
    } else if (custBanner) {
      custBanner.style.display = 'none';
    }

    // 2. Overdue Suppliers Alert Banner
    const overdueSupps = (db.suppliers || []).map(s => ({ ...s, ...getSupplierOverdueInfo(s.id), due: (typeof supplierBalance === 'function' ? supplierBalance(s.id)?.due : 0) }))
                                             .filter(x => x.status === 'overdue');
    let suppBanner = $('homeSuppOverdueBanner');
    if (overdueSupps.length > 0) {
      const totalDue = overdueSupps.reduce((s, x) => s + Number(x.due || 0), 0);
      if (!suppBanner) {
        home.insertAdjacentHTML('afterbegin', `
          <div id="homeSuppOverdueBanner" style="margin-bottom:12px;background:#fff7ed;border:1px solid #f97316;color:#9a3412;padding:12px 16px;border-radius:8px;display:flex;justify-content:space-between;align-items:center;cursor:pointer" onclick="go('suppliers');">
            <div>
              <span style="font-weight:bold;font-size:14px">⏰ تنبيه مستحقات الموردين: يوجد <span id="homeSuppOverdueCount">${overdueSupps.length}</span> مورد حان موعد سداد مستحقاتهم (إجمالي: <span id="homeSuppOverdueSum">${money(totalDue)}</span>)</span>
            </div>
            <button class="btn small" style="background:#ea580c;color:white;border:none">عرض كشف الموردين</button>
          </div>
        `);
      } else {
        const sCount = $('homeSuppOverdueCount');
        const sSum = $('homeSuppOverdueSum');
        if (sCount) sCount.textContent = overdueSupps.length;
        if (sSum) sSum.textContent = money(totalDue);
        suppBanner.style.display = 'flex';
      }
    } else if (suppBanner) {
      suppBanner.style.display = 'none';
    }
  };

  // Run initial renders
  renderPurchases();
  renderDirectPCart();
  renderSalesHistory();
  renderItems();
  renderQuickItems();
  renderPurchaseReturns();
  renderCustomers();
  renderCustomerLedger();
  renderSuppliers();
  renderCashbox();
  setupCustomerAutocomplete();
  setupSupplierStatementPrintButton();
  if (typeof refreshHome === 'function') refreshHome();
})();

// A cancelled invoice keeps its number: never hand the same S-number out again.
(function(){
  const _next = nextId;
  nextId = function(prefix, arr) {
    let id = _next(prefix, arr);
    if (prefix === 'S' && arr === db?.sales && (db.voidedSales || []).length) {
      const used = new Set(db.voidedSales.map(v => String(v.id)));
      for (let guard = 0; used.has(id) && guard < 100000; guard++) id = _next(prefix, arr);
    }
    return id;
  };
})();
