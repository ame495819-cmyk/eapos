# EaPOS v1.4.28 — Test report

Date: 2026-11-30

## Result

`EAPOS_USE_NODE_SQLITE=1 npm run test:all` completed successfully.

Passed groups:
- Database tests, including the new financial regression test
- Reset safety
- License validation, generator, license tool, and integrity tests
- Business setup
- UI smoke, departments, units, and business setup UI tests

The UI smoke test reported no page errors.

## New financial regression coverage

- A discounted sale with two sequential partial returns refunds the correct discounted amount each time.
- The second return does not subtract the first refund twice.
- Profit report gross sales and returned sales reflect the original invoice discount.
- Supplier credit is netted once in the supplier ledger.
- Purchase discounts reduce the moving-average stock cost; edited sales retain average-cost and multi-unit conversion.
- Cashbox balance is calculated as opening cash + cash inflows - cash outflows; card transactions remain separate.
- Shift UI lifecycle and Electron bridge APIs are absent.

## Limitations

- Protected-build test was skipped because `javascript-obfuscator` is not installed in the current source environment.
- A Windows installer was not built or runtime-tested in this environment.
- The legacy `shifts` SQLite table and old records are intentionally retained for backward compatibility; shift management itself is removed.
