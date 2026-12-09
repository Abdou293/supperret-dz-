-- 002 — catalogue constraints and indexes added in P1-M2.
--
-- Forward-only: 001 is already shipped and checksummed, so every schema change
-- from here on is a new file. Nothing here rewrites data.

-- A category name is unique per shop (case differences are the UI's problem:
-- the service compares normalised names before inserting).
CREATE UNIQUE INDEX uq_categories_name ON categories (store_id, name_ar) WHERE deleted_at IS NULL;

-- Receiving the same batch twice must top up one batch, not create a twin.
CREATE UNIQUE INDEX uq_batches_identity
  ON product_batches (product_id, COALESCE(batch_code, ''), COALESCE(expiry_date, ''))
  WHERE deleted_at IS NULL;

-- Stock-take lists and the "open stock-take" lookup.
CREATE INDEX idx_stocktakes_status ON stocktakes (store_id, status, started_at DESC);

-- One open stock-take at a time per shop: two people counting into two
-- sheets and applying both would double-adjust every product.
CREATE UNIQUE INDEX uq_stocktake_one_open ON stocktakes (store_id) WHERE status = 'open' AND deleted_at IS NULL;

-- Low-stock / negative-stock scans read product_stock joined to products.
CREATE INDEX idx_products_track ON products (store_id, track_stock, active, deleted_at);
