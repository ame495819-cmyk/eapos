# EaPOS v1.4.32 test report

Command: `EAPOS_USE_NODE_SQLITE=1 npm run test:all`

Result: PASS for configured database, reset safety, license, business setup, and UI suites.

New regression coverage:
- Expense creation records cash outflow.
- Editing an expense across dates leaves exactly the revised net cash outflow.
- Voiding an edited expense reverses its full net cash effect.
- Voided expenses are excluded from detailed profit expense totals.
- Card transactions do not change cash movement balance and are tracked separately.
- Customer statement source includes allocation-date entries and outstanding advance credits.

Limitations:
- Protected build test: SKIP (`javascript-obfuscator` unavailable).
- No Windows installer build.
- Tests use Node's built-in SQLite adapter (`EAPOS_USE_NODE_SQLITE=1`), not packaged Electron with `better-sqlite3`.
- User live database was not opened or modified.
