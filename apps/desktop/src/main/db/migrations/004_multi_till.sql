-- P2-M2: several tills in one store.
-- Receipt and purchase numbers are per-till counters, so uniqueness is per (store, till).
DROP INDEX uq_sales_receipt;
CREATE UNIQUE INDEX uq_sales_receipt ON sales (store_id, device_id, receipt_no);
DROP INDEX uq_purchases_no;
CREATE UNIQUE INDEX uq_purchases_no ON purchases (store_id, device_id, purchase_no);
