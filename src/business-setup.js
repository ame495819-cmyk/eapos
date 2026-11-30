'use strict';

(function (root) {
  const DEFAULT_DEPARTMENTS = [
    { name: 'حديد', color: '#2563eb' },
    { name: 'بويات', color: '#f97316' },
    { name: 'كهرباء', color: '#eab308' }
  ];
  const normalizeName = value => String(value || '').trim().replace(/\s+/g, ' ');
  const validOpeningCash = value => Number.isFinite(Number(value)) && Number(value) >= 0;
  const validateOpeningStock = (quantity, unitCost) => {
    const qty = Number(quantity);
    const cost = Number(unitCost);
    if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(cost) || cost < 0) return 'أدخل كمية صحيحة وتكلفة غير سالبة';
    if (qty > 0 && cost <= 0) return 'أدخل تكلفة الوحدة قبل تسجيل رصيد افتتاحي للمخزون';
    return '';
  };
  const validateDepartments = departments => {
    if (!Array.isArray(departments) || departments.length < 1 || departments.length > 12) return 'أضف قسمًا واحدًا على الأقل (بحد أقصى 12 قسمًا)';
    const names = departments.map(x => normalizeName(x.name).toLocaleLowerCase());
    if (names.some(x => !x)) return 'اكتب اسمًا لكل قسم';
    if (new Set(names).size !== names.length) return 'أسماء الأقسام يجب أن تكون مختلفة';
    if (departments.some(x => !validOpeningCash(x.openingCash))) return 'أدخل رصيدًا افتتاحيًا صحيحًا لكل قسم';
    return '';
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = { DEFAULT_DEPARTMENTS, normalizeName, validOpeningCash, validateDepartments, validateOpeningStock };
    return;
  }

  const ctx = root.eaposBusinessSetupContext;
  if (!ctx || !root.document) return;
  const getDb = () => ctx.getDatabase();
  const setDb = value => ctx.setDatabase(value);
  const native = root.eaposNative;
  try { root.eaposLastItemDepartment ||= root.localStorage?.getItem('eapos.lastItemDepartment') || ''; } catch {}
  const rememberItemDepartment = id => {
    root.eaposLastItemDepartment = String(id || '');
    try { if (id) root.localStorage?.setItem('eapos.lastItemDepartment', String(id)); } catch {}
  };
  const safeColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : fallback;
  let setupDraft = [];
  let setupStep = 1;

  function css() {
    if (document.getElementById('eaposBusinessSetupStyles')) return;
    const style = document.createElement('style');
    style.id = 'eaposBusinessSetupStyles';
    style.textContent = `
      .eapos-wizard-progress{display:flex;gap:8px;margin:6px 0 20px;direction:rtl}
      .eapos-wizard-progress span{flex:1;padding:8px 6px;text-align:center;border-radius:9px;background:#eef2f7;color:#526176;font-size:12px;font-weight:700}
      .eapos-wizard-progress span.active{background:#dbeafe;color:#1d4ed8}
      .eapos-wizard-list{display:grid;gap:9px;margin:12px 0}
      .wzDept{display:grid;grid-template-columns:minmax(130px,1fr) 70px 40px;gap:8px;align-items:center}
      .wzDept input{min-width:0}
      .eapos-dept-cash-row{display:grid;grid-template-columns:minmax(120px,1fr) minmax(120px,180px);gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid #e2e8f0}
      .eapos-dept-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin:12px 0}
      .eapos-dept-card{border:1px solid #e2e8f0;border-inline-start:4px solid var(--dept-color,#64748b);border-radius:12px;background:#fff;padding:13px;box-shadow:0 1px 2px #0f172a0a}
      .eapos-dept-card h3{font-size:14px;margin:0 0 10px}
      .eapos-dept-card .dept-metric{display:flex;justify-content:space-between;gap:10px;padding:4px 0;font-size:12px;color:#475569}
      .eapos-dept-card .dept-metric strong{color:#0f172a}
      .eapos-dept-card .dept-result{font-size:20px;font-weight:800;margin-top:8px}
      .eapos-dept-filters{display:flex;flex-wrap:wrap;gap:7px;margin:8px 0 12px}
      .eapos-dept-chip{border:1px solid #cbd5e1;border-radius:999px;background:#fff;padding:6px 11px;font:inherit;font-size:12px;cursor:pointer}
      .eapos-dept-chip[aria-pressed=true]{border-color:#2563eb;background:#eff6ff;color:#1d4ed8;font-weight:700}
      .eapos-trial-bar{position:sticky;top:0;z-index:5000;display:flex;align-items:center;justify-content:center;gap:12px;flex-wrap:wrap;padding:8px 14px;background:#eff6ff;color:#1e3a8a;border-bottom:1px solid #bfdbfe;font-size:13px}
      .eapos-trial-bar.expired{background:#fff7ed;color:#9a3412;border-color:#fed7aa}
      .eapos-trial-bar button{border:1px solid currentColor;border-radius:7px;background:transparent;color:inherit;padding:4px 9px;cursor:pointer;font:inherit;font-weight:700}
      @media(max-width:520px){.wzDept{grid-template-columns:minmax(100px,1fr) 60px 36px}.eapos-dept-cards{grid-template-columns:1fr}}
    `;
    document.head.appendChild(style);
  }

  function stepProgress() {
    return `<div class="eapos-wizard-progress" aria-label="خطوات إعداد المحل"><span class="${setupStep === 1 ? 'active' : ''}">1. اسم المحل</span><span class="${setupStep === 2 ? 'active' : ''}">2. الأقسام</span><span class="${setupStep === 3 ? 'active' : ''}">3. أرصدة الخزنة</span></div>`;
  }

  function captureSetupDepartments() {
    setupDraft = [...document.querySelectorAll('.wzDept')].map((row, index) => ({
      ...(setupDraft[index] && setupDraft[index].id ? { id: setupDraft[index].id } : {}),
      name: normalizeName(row.querySelector('.wzDeptName')?.value),
      color: safeColor(row.querySelector('.wzDeptColor')?.value, DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color),
      openingCash: Number(setupDraft[index]?.openingCash) || 0
    }));
  }

  function renderSetupStep() {
    const db = getDb();
    const footer = setupStep === 1
      ? '<button class="btn primary" type="button" onclick="eaposSetupNext()">التالي</button>'
      : setupStep === 2
        ? '<button class="btn" type="button" onclick="eaposSetupBack()">السابق</button><button class="btn primary" type="button" onclick="eaposSetupNext()">التالي</button>'
        : '<button class="btn" type="button" onclick="eaposSetupBack()">السابق</button><button class="btn primary" type="button" onclick="eaposSetupFinish()">حفظ وبدء الاستخدام</button>';
    let body = stepProgress();
    if (setupStep === 1) {
      body += `<p class="muted" style="line-height:1.8">أدخل اسم المحل الذي سيظهر في الفواتير، ثم جهّز الأقسام وأرصدة الخزنة الافتتاحية. يمكنك تعديلها لاحقًا.</p><div class="field"><label for="setupShopName">اسم المحل</label><input id="setupShopName" maxlength="100" value="${escapeHtml(db.settings?.shopName || '')}" placeholder="مثال: محل الأمل" autocomplete="organization"></div>`;
    } else if (setupStep === 2) {
      body += `<p class="muted">الأقسام الرئيسية مثل الحديد والبويات والكهرباء. يمكن تغيير اللون وإضافة أقسام أخرى لاحقًا.</p><div class="eapos-wizard-list" id="setupDepartmentList">${setupDraft.map((dept, index) => `<div class="wzDept" data-index="${index}"><input class="wzDeptName" aria-label="اسم القسم ${index + 1}" maxlength="60" value="${escapeHtml(dept.name)}" placeholder="اسم القسم"><input class="wzDeptColor" type="color" aria-label="لون القسم ${index + 1}" value="${safeColor(dept.color, DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color)}"><button class="btn small red" type="button" aria-label="حذف القسم ${escapeHtml(dept.name || index + 1)}" onclick="eaposSetupRemoveDepartment(${index})">حذف</button></div>`).join('')}</div><button class="btn" type="button" onclick="eaposSetupAddDepartment()">إضافة قسم</button>`;
    } else {
      body += `<p class="muted" style="line-height:1.8">أدخل المبلغ النقدي الموجود حاليًا في بداية العمل لكل قسم. الأرصدة منفصلة محاسبيًا، بينما النقد الفعلي يبقى في درج الخزنة نفسه.</p><div>${setupDraft.map((dept, index) => `<label class="eapos-dept-cash-row"><span><i style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${safeColor(dept.color, '#64748b')};margin-inline-end:7px"></i><b>${escapeHtml(dept.name)}</b></span><input class="wzDeptCash" data-index="${index}" type="number" min="0" step="0.01" aria-label="الرصيد الافتتاحي لقسم ${escapeHtml(dept.name)}" value="${Number(dept.openingCash) || 0}"></label>`).join('')}</div>`;
    }
    modal('إعداد البرنامج لأول مرة', body, footer);
    root.__eaposBusinessSetupActive = true;
    const close = root.closeModal;
    if (typeof close === 'function' && !root.__eaposSetupCloseWrapped) {
      root.__eaposSetupCloseWrapped = true;
      root.__eaposSetupOriginalClose = close;
      root.closeModal = function () {
        if (root.__eaposBusinessSetupActive) return;
        return root.__eaposSetupOriginalClose.apply(this, arguments);
      };
    }
  }

  root.eaposSetupNext = function () {
    if (setupStep === 1) {
      const name = normalizeName(document.getElementById('setupShopName')?.value);
      if (!name) return toast('اكتب اسم المحل للمتابعة');
      getDb().settings.shopName = name;
      setupDraft = (getDb().categories || []).filter(x => !x.parentId).map(x => ({
        id: x.id, name: normalizeName(x.name), color: safeColor(x.color, '#2563eb'), openingCash: Number(getDb().settings?.deptOpening?.[x.id] ?? x.openingCash) || 0
      }));
      if (!setupDraft.length) setupDraft = DEFAULT_DEPARTMENTS.map(x => ({ ...x, openingCash: 0 }));
      setupStep = 2;
    } else if (setupStep === 2) {
      captureSetupDepartments();
      const error = validateDepartments(setupDraft);
      if (error) return toast(error);
      setupStep = 3;
    }
    renderSetupStep();
  };

  root.eaposSetupBack = function () {
    if (setupStep === 3) {
      document.querySelectorAll('.wzDeptCash').forEach(input => {
        const index = Number(input.dataset.index);
        if (setupDraft[index]) setupDraft[index].openingCash = Number(input.value);
      });
    }
    if (setupStep > 1) setupStep -= 1;
    renderSetupStep();
  };

  root.eaposSetupAddDepartment = function () {
    captureSetupDepartments();
    if (setupDraft.length >= 12) return toast('يمكنك إضافة 12 قسمًا كحد أقصى');
    setupDraft.push({ name: '', color: DEFAULT_DEPARTMENTS[setupDraft.length % DEFAULT_DEPARTMENTS.length].color, openingCash: 0 });
    renderSetupStep();
    document.querySelector('.wzDept:last-child .wzDeptName')?.focus();
  };

  root.eaposSetupRemoveDepartment = function (index) {
    captureSetupDepartments();
    setupDraft.splice(index, 1);
    renderSetupStep();
  };

  root.eaposSetupFinish = async function () {
    const shopName = normalizeName(document.getElementById('setupShopName')?.value || getDb().settings?.shopName);
    if (!shopName) return toast('اسم المحل مطلوب');
    document.querySelectorAll('.wzDeptCash').forEach(input => {
      const index = Number(input.dataset.index);
      if (setupDraft[index]) setupDraft[index].openingCash = Number(input.value);
    });
    const error = validateDepartments(setupDraft);
    if (error) return toast(error);
    const db = getDb();
    const categories = [...(db.categories || [])];
    const opening = { ...(db.settings?.deptOpening || {}) };
    const savedDepartments = [];
    for (const draft of setupDraft) {
      const id = draft.id || nextId('CAT', categories);
      const existing = categories.find(x => String(x.id) === String(id));
      const category = {
        ...(existing || {}), id, name: normalizeName(draft.name), color: safeColor(draft.color, '#2563eb'),
        openingCash: Number(draft.openingCash), parentId: ''
      };
      opening[id] = category.openingCash;
      savedDepartments.push(category);
      if (existing) Object.assign(existing, category);
      else categories.push(category);
    }
    const kept = categories.filter(category => category.parentId || savedDepartments.some(saved => String(saved.id) === String(category.id)));
    const settings = { ...(db.settings || {}), shopName, setupDone: true, deptOpening: opening };
    try {
      await native.saveSettings(settings);
      for (const category of savedDepartments) await native.upsertRecord('categories', category);
      const savedState = await native.loadState();
      setDb(ctx.normalizeDatabase(savedState || { ...db, categories: kept, settings }));
      root.__eaposBusinessSetupActive = false;
      if (typeof root.__eaposSetupOriginalClose === 'function') root.__eaposSetupOriginalClose();
      ctx.renderAll();
      renderSaleDepartmentFilters();
      root.renderDepartmentPanels?.();
      root.refreshTrialBar?.(root.eaposTrialLicenseStatus);
      toast('اكتمل إعداد المحل والأقسام');
    } catch (err) {
      toast('تعذر حفظ الإعداد الأولي: ' + (err.message || 'خطأ غير معروف'));
    }
  };

  root.openBusinessSetupWizard = function () {
    const db = getDb();
    setupStep = 1;
    const existing = (db.categories || []).filter(x => !x.parentId);
    setupDraft = existing.length ? existing.map(x => ({
      id: x.id, name: normalizeName(x.name), color: safeColor(x.color, '#2563eb'), openingCash: Number(db.settings?.deptOpening?.[x.id] ?? x.openingCash) || 0
    })) : DEFAULT_DEPARTMENTS.map(x => ({ ...x, openingCash: 0 }));
    renderSetupStep();
  };

  function showTrialBar(status) {
    const license = status?.license;
    if (!status || (!status.expired && (status.activated !== true || license?.type !== 'تجريبي'))) {
      document.getElementById('eaposTrialBar')?.remove();
      return;
    }
    let remaining = 0;
    if (license?.expiresAt) remaining = Math.max(0, Math.ceil((Date.parse(license.expiresAt) - Date.now()) / 86400000));
    const expired = !!status.expired || remaining <= 0;
    let bar = document.getElementById('eaposTrialBar');
    if (!bar) {
      bar = document.createElement('aside');
      bar.id = 'eaposTrialBar';
      bar.className = 'eapos-trial-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      document.body.prepend(bar);
    }
    bar.classList.toggle('expired', expired);
    bar.innerHTML = expired
      ? '<strong>انتهت الفترة التجريبية.</strong><span>البرنامج متاح الآن للعرض والتقارير والطباعة فقط.</span><button type="button" id="eaposTrialActivate">تفعيل ترخيص</button>'
      : `<strong>نسخة تجريبية</strong><span>متبقي ${remaining} ${remaining === 1 ? 'يوم' : 'أيام'}</span><button type="button" id="eaposTrialActivate">إدخال مفتاح ترخيص</button>`;
    document.getElementById('eaposTrialActivate').onclick = () => root.showEaPOSLicense?.(status);
  }
  root.refreshTrialBar = showTrialBar;

  function categories() {
    return (getDb()?.categories || []).filter(x => !x.parentId);
  }

  function ensureDepartmentCards() {
    const cashPanel = document.getElementById('deptCashPanel');
    const profitPanel = document.getElementById('deptProfitPanel');
    for (const [panel, id, label] of [[cashPanel, 'deptCashCards', 'بطاقات خزنة الأقسام'], [profitPanel, 'deptProfitCards', 'بطاقات ربح الأقسام']]) {
      if (!panel || document.getElementById(id)) continue;
      const cards = document.createElement('div');
      cards.id = id;
      cards.className = 'eapos-dept-cards';
      cards.setAttribute('aria-label', label);
      const table = panel.querySelector('.tablewrap');
      if (table) panel.insertBefore(cards, table);
      else panel.appendChild(cards);
    }
  }

  function renderDepartmentCards() {
    ensureDepartmentCards();
    const db = getDb();
    if (!db || !root.EaposDepartments) return;
    const colorFor = (id, index) => safeColor(categories().find(c => String(c.id) === String(id))?.color, DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color);
    const cashRange = root.EaposDepartments.compute(db, {
      from: document.getElementById('deptCashFrom')?.value || '',
      to: document.getElementById('deptCashTo')?.value || ''
    });
    const cashAll = root.EaposDepartments.compute(db, {});
    const allById = new Map(cashAll.rows.map(x => [String(x.id), x]));
    const cashCards = document.getElementById('deptCashCards');
    if (cashCards) cashCards.innerHTML = cashRange.rows.map((row, index) => {
      const whole = allById.get(String(row.id)) || row;
      const balance = whole.openingCash + whole.cashNet;
      const color = colorFor(row.id, index);
      return `<article class="eapos-dept-card" style="--dept-color:${color}"><h3>${escapeHtml(row.name)}</h3><div class="dept-metric"><span>رصيد افتتاحي</span><strong>${money(row.openingCash)}</strong></div><div class="dept-metric"><span>مقبوضات الفترة</span><strong>${money(row.cashIn)}</strong></div><div class="dept-metric"><span>مدفوعات الفترة</span><strong>${money(row.cashOut)}</strong></div><div class="dept-result" style="color:${balance < 0 ? '#dc2626' : '#0f766e'}">${money(balance)}</div><div class="dept-metric"><span>الرصيد الحالي</span><button type="button" class="btn small" onclick="editDepartmentOpening('${escapeHtml(row.id)}')">تعديل الافتتاحي</button></div></article>`;
    }).join('');

    const profitRange = root.EaposDepartments.compute(db, {
      from: document.getElementById('deptProfitFrom')?.value || '',
      to: document.getElementById('deptProfitTo')?.value || ''
    });
    const profitCards = document.getElementById('deptProfitCards');
    if (profitCards) profitCards.innerHTML = profitRange.rows.map((row, index) => {
      const color = colorFor(row.id, index);
      return `<article class="eapos-dept-card" style="--dept-color:${color}"><h3>${escapeHtml(row.name)}</h3><div class="dept-metric"><span>صافي المبيعات</span><strong>${money(row.netSales)}</strong></div><div class="dept-metric"><span>تكلفة البضاعة</span><strong>${money(row.cogs)}</strong></div><div class="dept-metric"><span>المصروفات</span><strong>${money(row.expenses)}</strong></div><div class="dept-result" style="color:${row.net < 0 ? '#dc2626' : '#059669'}">${money(row.net)}</div><div class="dept-metric"><span>صافي الربح</span><strong>${money(row.net)}</strong></div></article>`;
    }).join('');
  }

  const baseDepartmentRender = root.renderDepartmentPanels;
  root.renderDepartmentPanels = function () {
    const result = baseDepartmentRender?.apply(this, arguments);
    try { renderDepartmentCards(); } catch (error) { console.warn('department cards:', error); }
    return result;
  };

  root.editDepartmentOpening = function (id) {
    if (root.eaposCurrentUser?.role !== 'admin') return toast('تعديل رصيد الأقسام للمدير فقط');
    const db = getDb();
    const category = (db.categories || []).find(x => String(x.id) === String(id) && !x.parentId);
    if (!category) return toast('القسم غير موجود');
    const current = db.settings?.deptOpening && Object.prototype.hasOwnProperty.call(db.settings.deptOpening, id)
      ? db.settings.deptOpening[id] : category.openingCash || 0;
    modal('تعديل الرصيد الافتتاحي — ' + escapeHtml(category.name), `<p class="muted">يغيّر هذا المبلغ نقطة بداية حساب القسم، ولا ينشئ حركة نقدية فعلية في الدرج.</p><div class="field"><label for="deptOpeningValue">الرصيد الافتتاحي</label><input id="deptOpeningValue" type="number" min="0" step="0.01" value="${Number(current) || 0}"></div>`, '<button class="btn" type="button" onclick="closeModal()">إلغاء</button><button class="btn primary" type="button" onclick="saveDepartmentOpening(\'' + escapeHtml(id) + '\')">حفظ الرصيد</button>');
  };

  root.saveDepartmentOpening = async function (id) {
    const amount = Number(document.getElementById('deptOpeningValue')?.value);
    if (!validOpeningCash(amount)) return toast('أدخل مبلغًا صحيحًا لا يقل عن صفر');
    const db = getDb();
    const category = (db.categories || []).find(x => String(x.id) === String(id) && !x.parentId);
    if (!category) return toast('القسم غير موجود');
    const settings = { ...(db.settings || {}), deptOpening: { ...(db.settings?.deptOpening || {}), [id]: amount } };
    const updatedCategory = { ...category, openingCash: amount };
    try {
      await native.updateDepartmentOpening({ deptId: id, amount });
      const savedState = await native.loadState();
      setDb(ctx.normalizeDatabase(savedState || { ...db, settings, categories: db.categories.map(x => String(x.id) === String(id) ? updatedCategory : x) }));
      root.closeModal();
      ctx.renderAll();
      root.renderDepartmentPanels?.();
      toast('تم تحديث رصيد القسم');
    } catch (error) { toast('تعذر حفظ الرصيد: ' + error.message); }
  };

  // Keep the category screen's historical button name working.
  root.editDepartmentCash = root.editDepartmentOpening;

  root.editDepartmentName = function (id) {
    if (root.eaposCurrentUser?.role !== 'admin') return toast('تعديل الأقسام للمدير فقط');
    const category = (getDb().categories || []).find(x => String(x.id) === String(id) && !x.parentId);
    if (!category) return toast('القسم غير موجود');
    modal('تعديل القسم', `<div class="formgrid"><div class="field"><label>اسم القسم</label><input id="deptNameValue" maxlength="60" value="${escapeHtml(category.name)}"></div><div class="field"><label>لون القسم</label><input id="deptColorValue" type="color" value="${safeColor(category.color, '#64748b')}"></div></div>`, `<button class="btn" type="button" onclick="closeModal()">إلغاء</button><button class="btn primary" type="button" onclick="saveDepartmentName('${escapeHtml(id)}')">حفظ</button>`);
  };
  root.saveDepartmentName = async function (id) {
    const db = getDb();
    const category = (db.categories || []).find(x => String(x.id) === String(id) && !x.parentId);
    const name = normalizeName(document.getElementById('deptNameValue')?.value);
    if (!category || !name) return toast('اسم القسم مطلوب');
    if ((db.categories || []).some(x => String(x.id) !== String(id) && !x.parentId && normalizeName(x.name).toLocaleLowerCase() === name.toLocaleLowerCase())) return toast('يوجد قسم آخر بالاسم نفسه');
    const updated = { ...category, name, color: safeColor(document.getElementById('deptColorValue')?.value, category.color || '#64748b') };
    try {
      await native.upsertRecord('categories', updated);
      const saved = await native.loadState();
      setDb(ctx.normalizeDatabase(saved || { ...db, categories: db.categories.map(x => String(x.id) === String(id) ? updated : x) }));
      root.closeModal(); ctx.renderAll(); root.renderDepartmentPanels?.(); renderSaleDepartmentFilters();
      if (typeof root.openCategories === 'function') root.openCategories();
      toast('تم تعديل القسم');
    } catch (error) { toast('تعذر تعديل القسم: ' + error.message); }
  };

  // A new main category may start with an accounting opening balance.
  root.addCategory = async function () {
    const db = getDb();
    const name = normalizeName(document.getElementById('catName')?.value);
    const parentId = document.getElementById('catParent')?.value || '';
    if (!name) return toast('اكتب اسم القسم');
    if ((db.categories || []).some(c => String(c.parentId || '') === parentId && normalizeName(c.name).toLocaleLowerCase() === name.toLocaleLowerCase())) return toast('القسم موجود بالفعل');
    const isAdmin = root.eaposCurrentUser?.role === 'admin';
    const openingCash = parentId || !isAdmin ? 0 : Number(document.getElementById('catOpeningCash')?.value || 0);
    if (!Number.isFinite(openingCash) || openingCash < 0) return toast('أدخل رصيدًا افتتاحيًا صحيحًا');
    const index = (db.categories || []).filter(x => !x.parentId).length;
    const category = { id: nextId('CAT', db.categories || []), name, parentId, color: DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color, ...(parentId ? {} : { openingCash }) };
    try {
      if (!parentId && isAdmin) await native.saveSettings({ ...(db.settings || {}), deptOpening: { ...(db.settings?.deptOpening || {}), [category.id]: openingCash } });
      await native.upsertRecord('categories', category);
      const saved = await native.loadState();
      setDb(ctx.normalizeDatabase(saved || { ...db, categories: [...(db.categories || []), category] }));
      root.closeModal(); ctx.renderAll(); renderSaleDepartmentFilters(); root.renderDepartmentPanels?.();
      root.openCategories?.(); toast('تمت إضافة القسم');
    } catch (error) { toast('تعذر إضافة القسم: ' + error.message); }
  };

  root.setDepartmentDateRange = function (prefix, range) {
    const today = new Date();
    const localKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    let from = localKey(today), to = from;
    if (range === 'week') { const d = new Date(today); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); from = localKey(d); }
    else if (range === 'month') from = `${localKey(today).slice(0, 7)}-01`;
    else if (range === 'custom') { document.getElementById(prefix + 'From')?.focus(); return; }
    const a = document.getElementById(prefix + 'From'), b = document.getElementById(prefix + 'To');
    if (a) a.value = from; if (b) b.value = to;
    root.renderDepartmentPanels?.();
  };

  root.exportDepartmentReport = function (prefix) {
    if (root.eaposCurrentUser?.role !== 'admin') return toast('تصدير تقارير الأقسام للمدير فقط');
    const db = getDb();
    const from = document.getElementById(prefix + 'From')?.value || '', to = document.getElementById(prefix + 'To')?.value || '';
    const result = root.EaposDepartments.compute(db, { from, to });
    const cash = prefix === 'deptCash';
    const headers = cash
      ? ['القسم', 'رصيد الافتتاح', 'المقبوضات', 'المدفوعات', 'صافي الفترة', 'الرصيد الحالي']
      : ['القسم', 'صافي المبيعات', 'تكلفة البضاعة', 'مجمل الربح', 'المصروفات', 'صافي الربح', 'أصناف بدون تكلفة'];
    const all = cash ? root.EaposDepartments.compute(db, {}) : null;
    const allById = new Map((all?.rows || []).map(x => [String(x.id), x]));
    const rows = result.rows.map(row => cash
      ? [row.name, row.openingCash, row.cashIn, row.cashOut, row.cashNet, (allById.get(String(row.id)) || row).openingCash + (allById.get(String(row.id)) || row).cashNet]
      : [row.name, row.netSales, row.cogs, row.gross, row.expenses, row.net, row.missingCost]);
    const total = cash
      ? ['الإجمالي', result.rows.reduce((a, x) => a + x.openingCash, 0), result.totals.cashIn, result.totals.cashOut, result.totals.cashNet, all.rows.reduce((a, x) => a + x.openingCash + x.cashNet, 0)]
      : ['إجمالي المحل', result.totals.netSales, result.totals.cogs, result.totals.gross, result.totals.expenses, result.totals.net, result.rows.reduce((a, x) => a + x.missingCost, 0)];
    const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csv = '\ufeff' + [headers, ...rows, total].map(row => row.map(quote).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = `${cash ? 'خزنة-الأقسام' : 'أرباح-الأقسام'}_${from || 'من-البداية'}_${to || 'حتى-الآن'}.csv`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
  };

  // Add department assignment to manual cash movements and keep unassigned ones in General.
  const originalOpenCashMovement = root.openCashMovement;
  root.openCashMovement = function () {
    originalOpenCashMovement?.apply(this, arguments);
    const grid = document.querySelector('#modalBody .formgrid');
    if (!grid || document.getElementById('cmDept')) return;
    const opts = categories().map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    grid.insertAdjacentHTML('beforeend', `<div class="field"><label>القسم المحاسبي</label><select id="cmDept"><option value="__general">عام (غير موزّع)</option>${opts}</select></div>`);
  };
  const originalSaveCashMovement = root.saveCashMovement;
  root.saveCashMovement = async function () {
    const description = document.getElementById('cmDesc')?.value?.trim(), amount = Number(document.getElementById('cmAmount')?.value), date = document.getElementById('cmDate')?.value, direction = document.getElementById('cmDirection')?.value;
    if (!description || !Number.isFinite(amount) || amount <= 0 || !date || !['in', 'out'].includes(direction)) return toast('أكمل البيان والمبلغ والتاريخ بشكل صحيح');
    const movement = { id: nextId('CASH', getDb().cashMovements || []), direction, amount, description, ref: document.getElementById('cmRef')?.value || '', deptId: document.getElementById('cmDept')?.value || '__general', date: new Date(date + 'T12:00:00').toISOString() };
    try { setDb(ctx.normalizeDatabase(await native.createCashMovement(movement))); root.closeModal(); root.renderCashbox?.(); ctx.renderAll(); toast('تم تسجيل حركة الخزنة مع القسم والموظف'); }
    catch (error) { toast('لم يتم تسجيل حركة الخزنة: ' + error.message); }
  };

  // Department-to-department transfers are two linked accounting entries; the physical drawer is unchanged.
  root.openDepartmentTransfer = function () {
    if (root.eaposCurrentUser?.role !== 'admin') return toast('تحويلات خزائن الأقسام للمدير فقط');
    const opts = categories().map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    modal('تحويل بين خزائن الأقسام', `<p class="muted">تحويل محاسبي بين القسمين فقط؛ لا يغيّر النقدية الفعلية الموجودة في الدرج.</p><div class="formgrid"><div class="field"><label>من قسم</label><select id="deptTransferFrom">${opts}</select></div><div class="field"><label>إلى قسم</label><select id="deptTransferTo">${opts}</select></div><div class="field"><label>المبلغ</label><input id="deptTransferAmount" type="number" min="0.01" step="0.01" value="0"></div><div class="field"><label>التاريخ</label><input id="deptTransferDate" type="date" value="${new Date().toISOString().slice(0, 10)}"></div><div class="field full"><label>ملاحظات</label><input id="deptTransferNote" maxlength="200" placeholder="اختياري"></div></div>`, '<button class="btn" type="button" onclick="closeModal()">إلغاء</button><button class="btn primary" type="button" onclick="saveDepartmentTransfer()">تنفيذ التحويل</button>');
  };
  root.saveDepartmentTransfer = async function () {
    const fromDeptId = document.getElementById('deptTransferFrom')?.value, toDeptId = document.getElementById('deptTransferTo')?.value, amount = Number(document.getElementById('deptTransferAmount')?.value), date = document.getElementById('deptTransferDate')?.value, note = document.getElementById('deptTransferNote')?.value?.trim();
    if (!fromDeptId || !toDeptId || fromDeptId === toDeptId) return toast('اختر قسمين مختلفين');
    if (!Number.isFinite(amount) || amount <= 0 || !date) return toast('أدخل مبلغًا وتاريخًا صحيحين');
    try {
      await native.createDepartmentTransfer({ id: nextId('DTR', getDb().cashMovements || []), fromDeptId, toDeptId, amount, date: new Date(date + 'T12:00:00').toISOString(), note });
      const saved = await native.loadState(); setDb(ctx.normalizeDatabase(saved || getDb()));
      root.closeModal(); ctx.renderAll(); root.renderCashbox?.(); root.renderDepartmentPanels?.(); toast('تم التحويل وتسجيل الموظف المسؤول');
    } catch (error) { toast('تعذر تنفيذ التحويل: ' + error.message); }
  };

  // Expense edits and cancellations must preserve the department through SQLite transactions.
  const originalEditExpense = root.editExpense;
  root.editExpense = function (index) {
    originalEditExpense?.apply(this, arguments);
    const expense = getDb().expenses?.[index], grid = document.querySelector('#modalBody .formgrid');
    if (!expense || !grid || document.getElementById('eDept')) return;
    const opts = categories().map(c => `<option value="${escapeHtml(c.id)}" ${String(c.id) === String(expense.deptId || '') ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');
    grid.insertAdjacentHTML('beforeend', `<div class="field"><label>القسم</label><select id="eDept"><option value="">عام (مصاريف المحل)</option>${opts}</select></div>`);
  };
  root.saveExpenseEdit = async function (index) {
    const old = getDb().expenses?.[index]; if (!old) return;
    const desc = document.getElementById('eDesc')?.value?.trim(), amount = Number(document.getElementById('eAmount')?.value), date = document.getElementById('eDate')?.value, deptId = document.getElementById('eDept')?.value || '';
    if (!desc || !Number.isFinite(amount) || amount <= 0 || !date) return toast('أكمل بيانات المصروف بشكل صحيح');
    const updated = { ...old, desc, amount, date, ...(deptId ? { deptId } : { deptId: '' }) };
    try { setDb(ctx.normalizeDatabase(await native.updateExpense(updated))); root.closeModal(); ctx.renderAll(); root.renderCashbox?.(); toast('تم تعديل المصروف والقسم والخزنة'); }
    catch (error) { toast('تعذر تعديل المصروف: ' + error.message); }
  };
  root.deleteExpense = async function (index) {
    const expense = getDb().expenses?.[index]; if (!expense) return;
    if (!confirm('إلغاء المصروف؟ سيتم الاحتفاظ بسجله وعكس أثره في الخزنة والقسم.')) return;
    try { setDb(ctx.normalizeDatabase(await native.voidExpense(expense.id))); ctx.renderAll(); root.renderCashbox?.(); toast('تم إلغاء المصروف وعكس أثره المالي'); }
    catch (error) { toast('تعذر إلغاء المصروف: ' + error.message); }
  };

  // Manager dashboard: current department cash, today's sales, and today/month profit.
  function ensureHomeDepartmentPanel() {
    const home = document.getElementById('home');
    if (!home || document.getElementById('eaposHomeDepartmentPanel')) return;
    const panel = document.createElement('section'); panel.className = 'panel'; panel.id = 'eaposHomeDepartmentPanel'; panel.style.marginTop = '14px';
    panel.innerHTML = '<div class="panelhead"><h2>ملخص الأقسام</h2><span class="tag">للمدير فقط</span></div><div id="eaposHomeDepartmentCards" class="eapos-dept-cards"></div>';
    home.appendChild(panel);
  }
  function renderHomeDepartmentPanel() {
    ensureHomeDepartmentPanel();
    const panel = document.getElementById('eaposHomeDepartmentPanel');
    if (!panel) return;
    const admin = root.eaposCurrentUser?.role === 'admin'; panel.style.display = admin ? '' : 'none';
    if (!admin) return;
    const db = getDb(); if (!db || !root.EaposDepartments) return;
    const now = new Date(), key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`, month = key.slice(0, 7) + '-01';
    const all = root.EaposDepartments.compute(db, {}), today = root.EaposDepartments.compute(db, { from: key, to: key }), monthData = root.EaposDepartments.compute(db, { from: month, to: key });
    const map = rows => new Map(rows.map(x => [String(x.id), x]));
    const a = map(all.rows), t = map(today.rows), m = map(monthData.rows);
    const list = categories();
    const host = document.getElementById('eaposHomeDepartmentCards'); if (!host) return;
    host.innerHTML = list.map((dept, index) => {
      const x = a.get(String(dept.id)) || {}, td = t.get(String(dept.id)) || {}, md = m.get(String(dept.id)) || {};
      const balance = Number(x.openingCash || 0) + Number(x.cashNet || 0), color = safeColor(dept.color, DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color);
      return `<article class="eapos-dept-card" style="--dept-color:${color}"><h3>${escapeHtml(dept.name)}</h3><div class="dept-metric"><span>رصيد الخزنة الحالي</span><strong>${money(balance)}</strong></div><div class="dept-metric"><span>مبيعات اليوم</span><strong>${money(td.netSales || 0)}</strong></div><div class="dept-metric"><span>ربح اليوم</span><strong>${money(td.net || 0)}</strong></div><div class="dept-metric"><span>ربح الشهر</span><strong>${money(md.net || 0)}</strong></div></article>`;
    }).join('');
  }
  // Cost and profit information is manager-only, including dashboard widgets and insights.
  const originalApplyUserPermissions = root.applyUserPermissions;
  root.applyUserPermissions = function () {
    const result = originalApplyUserPermissions?.apply(this, arguments);
    const admin = root.eaposCurrentUser?.role === 'admin';
    const sensitiveSelectors = ['#todayCost', '#todayGrossProfit', '#monthCost', '#monthGrossProfit'];
    for (const selector of sensitiveSelectors) {
      const node = document.querySelector(selector);
      const card = node?.closest('.stat'); if (card) card.style.display = admin ? '' : 'none';
    }
    for (const selector of ['#homeSoldItems', '#inventoryValuationCards', '#insightPanel', '#deptProfitPanel']) {
      const node = document.querySelector(selector);
      const panel = node?.closest('.panel') || node;
      if (panel) panel.style.display = admin ? '' : 'none';
    }
    if (!admin) {
      for (const pageSelector of ['#home', '#reports', '#items', '#stock', '#cashbox']) {
        document.querySelectorAll(`${pageSelector} .panel`).forEach(panel => {
          const label = panel.innerText || '';
          if (/ربح|تكلفة|سعر الشراء|قيمة المخزون بسعر الشراء|هامش/i.test(label)) panel.style.display = 'none';
        });
      }
    }
    return result;
  };

  const originalRenderHome = root.renderAll;
  root.renderAll = function () { const result = originalRenderHome?.apply(this, arguments); renderHomeDepartmentPanel(); return result; };

  function renderSaleDepartmentFilters() {
    const input = document.getElementById('saleSearch');
    if (!input) return;
    let filters = document.getElementById('saleDepartmentFilters');
    if (!filters) {
      filters = document.createElement('div');
      filters.id = 'saleDepartmentFilters';
      filters.className = 'eapos-dept-filters';
      filters.setAttribute('aria-label', 'تصفية أصناف البيع حسب القسم');
      (input.closest('.field') || input.parentElement).insertAdjacentElement('afterend', filters);
    }
    const list = categories();
    if (root.eaposSaleDepartmentFilter && !list.some(x => String(x.id) === String(root.eaposSaleDepartmentFilter))) root.eaposSaleDepartmentFilter = '';
  filters.innerHTML = `<button type="button" class="eapos-dept-chip" aria-pressed="${!root.eaposSaleDepartmentFilter && !!root.eaposSaleBrowseOpen}" onclick="setSaleDepartmentFilter('')">كل الأقسام</button>` + list.map((category, index) => {
  const color = safeColor(category.color, DEFAULT_DEPARTMENTS[index % DEFAULT_DEPARTMENTS.length].color);
  const id = String(category.id).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `<button type="button" class="eapos-dept-chip" style="--dept-color:${color}" aria-pressed="${!!root.eaposSaleBrowseOpen && String(root.eaposSaleDepartmentFilter || '') === String(category.id)}" onclick="setSaleDepartmentFilter('${escapeHtml(id)}')"><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-inline-end:5px"></i>${escapeHtml(category.name)}</button>`;
  }).join('');
  }

  root.renderSaleDepartmentFilters = renderSaleDepartmentFilters;
  
  // Department buttons behave as toggles: first click opens that department's
  // items, a second click on the same button hides them again.
  root.eaposSaleBrowseOpen = false;
  root.setSaleDepartmentFilter = function (id) {
    const next = String(id || '');
    const current = String(root.eaposSaleDepartmentFilter || '');
    if (root.eaposSaleBrowseOpen && current === next) {
      root.eaposSaleDepartmentFilter = '';
      root.eaposSaleBrowseOpen = false;
    } else {
      root.eaposSaleDepartmentFilter = next;
      root.eaposSaleBrowseOpen = true;
    }
    renderSaleDepartmentFilters();
    root.searchSale?.();
  };

  root.searchSale = function () {
    renderSaleDepartmentFilters();
    const input = document.getElementById('saleSearch');
    const results = document.getElementById('saleResults');
    if (!input || !results) return;
    const raw = input.value.trim();
    // Nothing typed and no department opened: keep the results area empty.
    if (!raw && !root.eaposSaleDepartmentFilter && !root.eaposSaleBrowseOpen) { results.innerHTML = ''; return; }
    const query = typeof root.normSearch === 'function' ? root.normSearch(raw) : raw.toLowerCase();
    const matchesDepartment = item => !root.eaposSaleDepartmentFilter || String(item.catId || '') === String(root.eaposSaleDepartmentFilter);
    const exact = raw && (getDb().items || []).find(item => matchesDepartment(item) && (String(item.barcode || '').trim() === raw || String(item.code || '').trim() === raw));
    if (exact) { root.addCart(exact.id); return; }
    const found = (getDb().items || []).filter(item => matchesDepartment(item) && (!query || (typeof root.normSearch === 'function' ? root.normSearch(item.name + ' ' + item.code + ' ' + item.barcode) : (item.name + ' ' + item.code + ' ' + item.barcode).toLowerCase()).includes(query))).slice(0, 12);
    results.innerHTML = found.map(item => {
      const category = categories().find(x => String(x.id) === String(item.catId));
      const color = safeColor(category?.color, '#64748b');
      return `<button class="btn small" type="button" style="margin:3px;border-inline-start:3px solid ${color}" onclick="addCart('${escapeHtml(item.id)}')">${escapeHtml(item.name)} — ${money(item.price)} (متاح ${Number(item.qty) || 0}) <small>${escapeHtml(category?.name || 'غير مصنف')}</small></button>`;
    }).join('') || '<span class="muted">لا توجد نتائج في القسم المحدد</span>';
  };

  const originalItemCatChanged = root.itemCatChanged;
  root.itemCatChanged = function () { const result = originalItemCatChanged?.apply(this, arguments); const selected = document.getElementById('iCat')?.value || ''; if (selected) rememberItemDepartment(selected); return result; };
  const originalOpenItem = root.openItem;
  root.openItem = function (item) {
    const result = originalOpenItem?.apply(this, arguments);
    const existing = !!item;
    const departmentSelect = document.getElementById('iCat');
    if (!existing && departmentSelect) {
      const remembered = root.eaposLastItemDepartment || '';
      if ([...departmentSelect.options].some(option => option.value === remembered)) departmentSelect.value = remembered;
    }
    const quantity = document.getElementById('iQty');
    const cost = document.getElementById('iCost');
    const qtyLabel = quantity?.closest('.field')?.querySelector('label');
    const costLabel = cost?.closest('.field')?.querySelector('label');
    if (cost?.closest('.field')) cost.closest('.field').style.display = root.eaposCurrentUser?.role === 'admin' ? '' : 'none';
    if (qtyLabel) qtyLabel.textContent = existing ? 'المخزون الحالي (للتعديل من شاشة المخزون)' : 'الرصيد الافتتاحي';
    if (quantity) {
      quantity.readOnly = existing;
      quantity.setAttribute('aria-describedby', 'openingQuantityHelp');
    }
    if (costLabel && !existing) costLabel.textContent = 'تكلفة الوحدة الافتتاحية';
    const grid = document.querySelector('#modalBody .formgrid');
    const help = existing
      ? 'كمية الصنف لا تتغير من شاشة التعديل. استخدم حركات المخزون لتسجيل أي زيادة أو نقص.'
      : 'الكمية هنا رصيد أولي فقط. أدخل تكلفة الوحدة عند تسجيل كمية افتتاحية.';
    if (grid) {
      let hint = document.getElementById('openingQuantityHelp');
      if (!hint) {
        hint = document.createElement('p');
        hint.id = 'openingQuantityHelp';
        hint.className = 'muted';
        hint.style.cssText = 'grid-column:1/-1;font-size:12px;margin:0';
        grid.appendChild(hint);
      }
      hint.textContent = help;
    }
    return result;
  };

  root.saveItem = async function (id) {
    const db = getDb();
    const old = (db.items || []).find(x => String(x.id) === String(id));
    const name = document.getElementById('iName')?.value.trim() || '';
    if (!name) return toast('اكتب اسم الصنف');
    const codeInput = document.getElementById('iCode');
    const barcode = document.getElementById('iBarcode')?.value.trim() || '';
    const code = old?.code || codeInput?.value.trim() || root.generateUniqueItemCode?.(id || '') || '';
    if (!/^\d{1,12}$/.test(String(code))) return toast('كود الصنف يجب أن يكون أرقامًا فقط');
    if ((db.items || []).some(x => String(x.id) !== String(id || '') && String(x.code || '').trim() === String(code).trim())) return toast('كود الصنف مستخدم بالفعل؛ اختر كودًا آخر');
    const quantityField = document.getElementById('iQty');
    const quantity = old ? Number(old.qty) || 0 : Number(quantityField?.value);
    const cost = Number(document.getElementById('iCost')?.value);
    const price = Number(document.getElementById('iPrice')?.value);
    if (!Number.isFinite(price) || price <= 0) return toast('أدخل سعر بيع أكبر من صفر');
    if (!old) {
      const openingStockError = validateOpeningStock(quantity, cost);
      if (openingStockError) return toast(openingStockError);
    } else if (!Number.isFinite(cost) || cost < 0) {
      return toast('أدخل تكلفة غير سالبة');
    }
    const catId = document.getElementById('iCat')?.value || '';
    if (catId) rememberItemDepartment(catId);
    const subId = document.getElementById('iSub')?.value || '';
    const category = (db.categories || []).find(x => String(x.id) === String(subId));
    const itemId = old?.id || id || nextId('IT', db.items || []);
    const record = {
      ...(old || {}), id: itemId, name, code: String(code), barcode, cost, price, qty: quantity,
      min: Math.max(0, Number(document.getElementById('iMin')?.value) || 0), catId,
      subId: category?.parentId && String(category.parentId) === String(catId) ? subId : '',
      archived: old?.archived || false
    };
    try {
      if (native?.upsertRecord) setDb(ctx.normalizeDatabase(await native.upsertRecord('items', record)));
      else {
        const current = getDb();
        const index = (current.items || []).findIndex(x => String(x.id) === String(itemId));
        if (index >= 0) current.items[index] = record;
        else current.items.push(record);
        setDb(current);
        await ctx.persist();
      }
      if (!old && quantity > 0) {
        const movement = { id: nextId('SM', getDb().stockMovements || []), itemId, itemName: name, kind: 'رصيد افتتاحي', qty: quantity, before: 0, after: quantity, ref: itemId, date: new Date().toISOString() };
        if (native?.upsertRecord) {
          await native.upsertRecord('stockMovements', movement);
          const savedState = await native.loadState();
          if (savedState) setDb(ctx.normalizeDatabase(savedState));
        } else {
          getDb().stockMovements.push(movement);
          await ctx.persist();
        }
      }
      root.closeModal();
      ctx.renderAll();
      renderSaleDepartmentFilters();
      toast('تم حفظ الصنف');
    } catch (error) {
      toast('تعذر حفظ الصنف: ' + (error.message || 'خطأ غير معروف'));
    }
  };

  setInterval(() => {
    if (root.eaposTrialLicenseStatus) showTrialBar(root.eaposTrialLicenseStatus);
  }, 60 * 1000);

  const previousInitStorage = root.initStorage;
  if (typeof previousInitStorage === 'function') {
    ctx.wrapInitStorage(async (original, args) => {
      await original.apply(this, args);
      const db = getDb();
      if (!db || !root.eaposCurrentUser || root.eaposCurrentUser.role !== 'admin') return;
      if (root.eaposTrialLicenseStatus?.expired) {
        showTrialBar(root.eaposTrialLicenseStatus);
        return;
      }
      if (db.settings?.setupDone) return;
      const hasExistingBusinessData = (db.items || []).length || (db.sales || []).length || (db.categories || []).length;
      if (hasExistingBusinessData) {
        const settings = { ...(db.settings || {}), setupDone: true };
        try { await native.saveSettings(settings); db.settings = settings; } catch (error) { console.warn('Could not mark existing setup:', error); }
        return;
      }
      root.openBusinessSetupWizard();
    });
  }

  root.refreshTrialBar(root.eaposTrialLicenseStatus);
  css();
  document.addEventListener('DOMContentLoaded', () => {
    css();
    renderSaleDepartmentFilters();
    root.renderDepartmentPanels?.();
    root.refreshTrialBar(root.eaposTrialLicenseStatus);
  });
})(typeof window !== 'undefined' ? window : globalThis);
