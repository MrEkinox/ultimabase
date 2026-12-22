---
'@ultimabase/stripe': patch
---

Two syncs of one payment at once no longer give its credits twice: the credit history has two
unique indexes on `payment` and `credit`, and the later sync fails and runs again. The application
needs a migration for the new indexes: run `ultimabase migrate create`. It fails while the history
already holds a payment's credit given twice: remove the extra row, and its credits from the
balance, first.
