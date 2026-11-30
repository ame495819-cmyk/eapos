# EaPOS v1.4.31 — Payment allocation integrity

## Payment allocation persistence
- `insertOperationalRecord` now persists supplier/customer payment allocations into their indexed child tables as well as the canonical JSON payload.
- Existing JSON allocations remain authoritative for guards, so older databases and legacy payment records remain protected even if their child allocation rows were never backfilled.
- Deleting or voiding a sale now checks the payment payload allocations directly and refuses to orphan a customer payment linked to that invoice.

## Tests
- Added regression coverage that verifies customer and supplier allocation rows are written and that a sale with a customer payment allocation cannot be edited, deleted, or voided.
- The complete configured suite is recorded in `TEST_REPORT_v1.4.31.md`.
