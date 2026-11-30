# EaPOS v1.4.29 test report

- Database regression suite: PASS
- Reset safety: PASS
- License and activation suites: PASS
- Business setup: PASS
- UI smoke, departments, units, and business setup UI: PASS
- JavaScript syntax checks: PASS (see command below)
- Protected-build packaging: SKIP — `javascript-obfuscator` is not installed
- Windows installer build: NOT RUN
- Native packaged Electron/`better-sqlite3` runtime: NOT TESTED in this environment

Command: `EAPOS_USE_NODE_SQLITE=1 npm run test:all`

Regression coverage added for preventing invoice edits/deletions that would orphan allocated customer/supplier payments, and for preventing purchase deletion from concealing a stock shortfall. Tests use an isolated temporary SQLite database; the user's live database is not opened or modified.
