# EaPOS v1.4.36 — Flexible selling + opening balances for customers/suppliers

## Added
- Shop setting «البيع عند نقص الكمية» (Settings page): either block the sale when stock is short (default, unchanged behaviour) or allow selling with a confirmation warning until the purchase invoice is entered.
- Enforced on the server (`createSale`, `updateSale`) and in the sale screen, so the policy cannot be bypassed from the UI alone.
- Test: `tests/test_negative_stock.cjs` (`npm run test:negative-stock`, included in `test:all`).

## Not changed
- Maintenance screen/navigation were already removed in v1.4.35; old maintenance records and tables are kept for compatibility.
- Opening stock with unit cost, department opening cash, items CSV import and internal+external backups already exist in v1.4.35.
- UI test `tests/ui_business_setup.py` now also checks that the setting is saved and re-displayed.

## Opening balances for customers and suppliers
- New optional field on the customer/supplier form: «رصيد سابق» (debt that existed before using EaPOS). It is stored on the party record, never as a sale/purchase, so it does not touch revenue, profit or stock.
- Collections and supplier payments settle the opening balance first (it is the oldest debt) unless one specific invoice is chosen; any excess collection still becomes an advance credit.
- Server guards: `openingPaid` can only be changed by payment operations; the opening balance cannot be lowered below what was already paid; every change is written to the audit log (`party_opening_balance`).
- Customer and supplier statements show a «رصيد سابق» row (and customer collections applied to it).
- Tests: `tests/test_opening_balances.cjs` (`npm run test:opening-balances`) and extended `tests/ui_business_setup.py`.

## Known limits
- The shop-wide debtors/creditors lists use the same balance functions, so they include opening balances; the profit and sales reports intentionally do not.
- Windows installer, printers and DPAPI were not exercised in this session.

## الربح غير المكتمل عند جهل التكلفة
- بند البيع اللي تكلفته مش معروفة (صفر / لم تُسجَّل) بقى يتعلّم «غير محددة»، والربح بتاعه يظهر «غير مكتمل» بدل ما يتعرض كأنه ربح كامل.
- تقرير الأرباح: بطاقتا مجمل وصافي الربح عليهم «(غير مكتمل)» + تنبيه بعدد البنود وأسماء الأصناف، والطباعة بنفس العلامة.
- الرئيسية (ربح اليوم والشهر وتفاصيل الأصناف المباعة) وتحليل الطلب في الأصناف وتنبيه الأقسام اتحدّثوا بنفس القاعدة.
- الأرقام نفسها ما اتغيرتش؛ التعديل في العلامة والتنبيه فقط، فمفيش أثر على الحسابات القديمة.
- السيرفر بيرجع كمان: profitComplete, unknownCostLines, unknownCostRevenue, unknownCostItems، وعلامة costUnknown لكل بند.
- اختبار جديد: tests/test_unknown_cost.cjs (ضمن test:all).

## الفواتير المعلّقة + إصلاح أزرار الأقسام في شاشة البيع
- زر «⏸ تعليق الفاتورة» يحفظ السلة (الأصناف والعميل والخصم) ويفضّي الشاشة. زر «📋 المعلّقة (n)» يعرض القايمة: استكمال أو إلغاء.
- التعليق مالوش أي أثر على المخزون ولا الخزنة ولا حساب العميل ولا الأرباح؛ الفاتورة الحقيقية بتتسجل فقط لما تتدفع.
- بتتخزن في جدول مستقل في قاعدة البيانات (تفضل بعد غلق البرنامج)، حد أقصى 50، وتتعلّم «قديمة» بعد 7 أيام، وتتمسح مع تصفير البيانات.
- الاستكمال يحتفظ بالسعر وقت التعليق ويتخطى أي صنف اتحذف/اتأرشف مع تنبيه؛ لو سعر الصنف اتغير يظهر تنبيه. أي مستخدم عنده صلاحية البيع يقدر يعلّق ويستكمل ويلغي.
- كل تعليق/استكمال/إلغاء بيتسجل في سجل العمليات (بدون أثر مالي).
- أزرار الأقسام في شاشة البيع بقت تفتح/تقفل بالضغط: الضغط على القسم يعرض أصنافه، والضغط عليه تاني يخفيها (وكذلك «كل الأقسام»). ومنطقة النتائج بتبدأ فاضية.
- اختبارات جديدة: tests/test_held_sales.cjs و tests/ui_held_sales.py.
