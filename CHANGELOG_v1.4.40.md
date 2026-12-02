# EaPOS v1.4.40

## Fixed
- **Login screen / startup:** the app shell used to be visible before the login layer was built, and the license check ran powershell.exe/reg.exe synchronously on every call. Now the app stays hidden behind a loading splash until license + login + data load finish; the machine id and DPAPI result are cached; the whole-database quick_check no longer blocks first paint. A failed load shows an error with a retry button.
- **Adding a supplier:** the purchase screen's supplier list was no longer filled since v1.4.38 (renderPurchases was replaced), so a new supplier never appeared there. Saving a supplier/customer now refreshes all screens, ignores double clicks, and a render error is never reported as a save failure.
- **Invoice lists (regression in v1.4.38):** sales list regained edit / void / return, purchase list regained edit / return / delete next to view / print and the previous/next arrows.

## Included from v1.4.39
- Cashbox = general opening + department openings; department opening frozen after movements.

## Tests
New: tests/ui_startup_party.py, tests/test_license_cache.cjs. All DB, UI and license suites pass. Not run: protected build, packaged Electron, Windows installer.
