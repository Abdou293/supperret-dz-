-- P1-M3: point of sale.
--
-- request_id makes "finalize sale" idempotent: the till stamps each attempt with
-- a UUID, and a retry (double click, crash mid-print, sync replay) finds the
-- sale that already exists instead of recording a second one.
ALTER TABLE sales ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX uq_sales_request ON sales (store_id, request_id) WHERE request_id IS NOT NULL;

-- A sale can be voided exactly once.
CREATE UNIQUE INDEX uq_sales_one_void ON sales (original_sale_id) WHERE doc_type = 'void';

-- A return line points at the line it returns, so "how much is left to return" is a query.
ALTER TABLE sale_lines ADD COLUMN original_line_id TEXT;
CREATE INDEX idx_sale_lines_original ON sale_lines (original_line_id) WHERE original_line_id IS NOT NULL;
