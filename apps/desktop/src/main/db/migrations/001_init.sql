-- ============================================================================
-- GroceryPOS DZ — migration 001: initial schema
-- ----------------------------------------------------------------------------
-- Conventions enforced everywhere (see docs/architecture.md §3):
--   * Money       -> INTEGER centimes            (column suffix _centimes)
--   * Quantities  -> INTEGER thousandths of unit  (column suffix _thousandths)
--   * Percentages -> INTEGER basis points         (column suffix _bp)
--   * Timestamps  -> TEXT, ISO-8601 UTC with ms   ('2026-03-14T09:15:00.123Z')
--   * Dates       -> TEXT 'YYYY-MM-DD'
--   * Booleans    -> INTEGER 0/1
--   * Primary keys-> TEXT UUID v7 (time-sortable)
-- Every business table carries id / store_id / device_id / created_at /
-- updated_at / deleted_at.  Tables marked APPEND-ONLY are protected by
-- triggers that abort any UPDATE or DELETE.
-- All tables are STRICT so SQLite rejects a value of the wrong type instead of
-- silently coercing it -- the single most important guard on money columns.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Local-only metadata (never synced, never leaves the machine)
-- ---------------------------------------------------------------------------
CREATE TABLE app_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,          -- JSON-encoded scalar or object
  updated_at TEXT NOT NULL
) STRICT;

-- Per-store monotonic counters (receipt numbers, purchase numbers, ...).
CREATE TABLE counters (
  name     TEXT NOT NULL,
  store_id TEXT NOT NULL,
  value    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (name, store_id)
) STRICT;

-- ---------------------------------------------------------------------------
-- Store
-- ---------------------------------------------------------------------------
CREATE TABLE stores (
  id              TEXT PRIMARY KEY,
  store_id        TEXT NOT NULL,      -- equals id; present so every table matches
  device_id       TEXT NOT NULL,
  name            TEXT NOT NULL,
  address_line    TEXT,
  phone           TEXT,
  tax_id          TEXT,
  receipt_footer  TEXT,
  logo_data_url   TEXT,
  currency_label  TEXT NOT NULL DEFAULT 'DA',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
) STRICT;

-- ---------------------------------------------------------------------------
-- Users (PIN login).  pin_hash / pin_salt NEVER sync to the cloud.
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id                    TEXT PRIMARY KEY,
  store_id              TEXT NOT NULL REFERENCES stores(id),
  device_id             TEXT NOT NULL,
  name                  TEXT NOT NULL,
  role                  TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  pin_hash              BLOB NOT NULL,
  pin_salt              BLOB NOT NULL,
  pin_algo              TEXT NOT NULL DEFAULT 'scrypt',
  pin_params            TEXT NOT NULL,      -- JSON {N,r,p,keylen}
  grants_json           TEXT NOT NULL DEFAULT '[]',
  revoked_json          TEXT NOT NULL DEFAULT '[]',
  active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  max_discount_bp       INTEGER,
  max_discount_centimes INTEGER,
  failed_attempts       INTEGER NOT NULL DEFAULT 0,
  locked_until          TEXT,
  last_login_at         TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  deleted_at            TEXT
) STRICT;

CREATE INDEX idx_users_store_active ON users (store_id, active, deleted_at);

-- ---------------------------------------------------------------------------
-- Audit log -- APPEND-ONLY
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  store_id     TEXT NOT NULL,
  device_id    TEXT NOT NULL,
  user_id      TEXT,
  user_name    TEXT,
  action       TEXT NOT NULL,
  entity_table TEXT,
  entity_id    TEXT,
  reason       TEXT,
  metadata     TEXT,                  -- JSON
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
) STRICT;

CREATE INDEX idx_audit_created ON audit_log (store_id, created_at DESC);
CREATE INDEX idx_audit_action ON audit_log (store_id, action, created_at DESC);
CREATE INDEX idx_audit_user ON audit_log (store_id, user_id, created_at DESC);

CREATE TRIGGER trg_audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER trg_audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
CREATE TABLE categories (
  id         TEXT PRIMARY KEY,
  store_id   TEXT NOT NULL REFERENCES stores(id),
  device_id  TEXT NOT NULL,
  name_ar    TEXT NOT NULL,
  name_fr    TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  color      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE INDEX idx_categories_store ON categories (store_id, deleted_at, sort_order);

CREATE TABLE products (
  id                        TEXT PRIMARY KEY,
  store_id                  TEXT NOT NULL REFERENCES stores(id),
  device_id                 TEXT NOT NULL,
  sku                       TEXT,
  name_ar                   TEXT NOT NULL,
  name_fr                   TEXT,
  search_key                TEXT NOT NULL,     -- normalizeSearch(name_ar + name_fr + sku)
  category_id               TEXT REFERENCES categories(id),
  unit                      TEXT NOT NULL DEFAULT 'piece'
                              CHECK (unit IN ('piece', 'kg', 'g', 'liter', 'ml', 'pack', 'carton')),
  units_per_pack            INTEGER NOT NULL DEFAULT 1 CHECK (units_per_pack >= 1),
  cost_centimes             INTEGER NOT NULL DEFAULT 0 CHECK (cost_centimes >= 0),
  avg_cost_centimes         INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost_centimes >= 0),
  price_centimes            INTEGER NOT NULL DEFAULT 0 CHECK (price_centimes >= 0),
  wholesale_price_centimes  INTEGER,
  tax_bp                    INTEGER NOT NULL DEFAULT 0 CHECK (tax_bp >= 0),
  min_stock_thousandths     INTEGER NOT NULL DEFAULT 0,
  track_stock               INTEGER NOT NULL DEFAULT 1 CHECK (track_stock IN (0, 1)),
  active                    INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  is_quick_pick             INTEGER NOT NULL DEFAULT 0 CHECK (is_quick_pick IN (0, 1)),
  quick_pick_order          INTEGER NOT NULL DEFAULT 0,
  image_path                TEXT,
  note                      TEXT,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  deleted_at                TEXT
) STRICT;

CREATE INDEX idx_products_search ON products (store_id, search_key);
CREATE INDEX idx_products_active ON products (store_id, active, deleted_at);
CREATE INDEX idx_products_category ON products (store_id, category_id, deleted_at);
CREATE INDEX idx_products_quick_pick ON products (store_id, is_quick_pick, quick_pick_order);
CREATE UNIQUE INDEX uq_products_sku ON products (store_id, sku) WHERE sku IS NOT NULL AND deleted_at IS NULL;

-- One word per row, so "حليب كان" can be answered from an index even with
-- 20 000 products: WHERE token >= 'كان' AND token < 'كانـ' (prefix scan).
CREATE TABLE product_search_tokens (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_id   TEXT NOT NULL,
  token      TEXT NOT NULL,
  PRIMARY KEY (product_id, token)
) STRICT;

CREATE INDEX idx_search_tokens_token ON product_search_tokens (store_id, token, product_id);

CREATE TABLE product_barcodes (
  id                  TEXT PRIMARY KEY,
  store_id            TEXT NOT NULL REFERENCES stores(id),
  device_id           TEXT NOT NULL,
  product_id          TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  barcode             TEXT NOT NULL,
  is_primary          INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  -- A carton barcode sells several base units at once (e.g. 12 pieces -> 12000).
  pack_qty_thousandths INTEGER NOT NULL DEFAULT 1000 CHECK (pack_qty_thousandths > 0),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  deleted_at          TEXT
) STRICT;

CREATE UNIQUE INDEX uq_barcode_per_store ON product_barcodes (store_id, barcode) WHERE deleted_at IS NULL;
CREATE INDEX idx_barcodes_product ON product_barcodes (product_id, deleted_at);

-- ---------------------------------------------------------------------------
-- Stock: a ledger (truth) plus a cache (speed)
-- ---------------------------------------------------------------------------
CREATE TABLE product_batches (
  id                TEXT PRIMARY KEY,
  store_id          TEXT NOT NULL REFERENCES stores(id),
  device_id         TEXT NOT NULL,
  product_id        TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  batch_code        TEXT,
  expiry_date       TEXT,                -- 'YYYY-MM-DD'
  cost_centimes     INTEGER NOT NULL DEFAULT 0,
  qty_thousandths   INTEGER NOT NULL DEFAULT 0,   -- cache, rebuildable from movements
  received_at       TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  deleted_at        TEXT
) STRICT;

CREATE INDEX idx_batches_product ON product_batches (product_id, expiry_date);
CREATE INDEX idx_batches_expiry ON product_batches (store_id, expiry_date) WHERE deleted_at IS NULL;

-- APPEND-ONLY. qty_thousandths is SIGNED: SUM() over a product IS its stock.
CREATE TABLE stock_movements (
  id                  TEXT PRIMARY KEY,
  store_id            TEXT NOT NULL REFERENCES stores(id),
  device_id           TEXT NOT NULL,
  product_id          TEXT NOT NULL REFERENCES products(id),
  batch_id            TEXT REFERENCES product_batches(id),
  movement_type       TEXT NOT NULL CHECK (movement_type IN (
                        'opening', 'purchase_in', 'sale_out', 'return_in',
                        'adjustment', 'waste', 'transfer_out', 'transfer_in')),
  qty_thousandths     INTEGER NOT NULL,          -- signed: + adds stock, - removes
  unit_cost_centimes  INTEGER NOT NULL DEFAULT 0,
  ref_table           TEXT,
  ref_id              TEXT,
  reason              TEXT,
  user_id             TEXT,
  occurred_at         TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  deleted_at          TEXT
) STRICT;

CREATE INDEX idx_movements_product ON stock_movements (product_id, occurred_at DESC);
CREATE INDEX idx_movements_store_time ON stock_movements (store_id, occurred_at DESC);
CREATE INDEX idx_movements_ref ON stock_movements (ref_table, ref_id);
CREATE INDEX idx_movements_type ON stock_movements (store_id, movement_type, occurred_at DESC);

CREATE TRIGGER trg_stock_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
CREATE TRIGGER trg_stock_movements_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

-- Cache of SUM(stock_movements.qty_thousandths). Rebuildable and verifiable.
CREATE TABLE product_stock (
  product_id        TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  store_id          TEXT NOT NULL,
  qty_thousandths   INTEGER NOT NULL DEFAULT 0,
  last_movement_id  TEXT,
  updated_at        TEXT NOT NULL
) STRICT;

CREATE INDEX idx_product_stock_store ON product_stock (store_id, qty_thousandths);

-- ---------------------------------------------------------------------------
-- Shifts and cash
-- ---------------------------------------------------------------------------
CREATE TABLE shifts (
  id                      TEXT PRIMARY KEY,
  store_id                TEXT NOT NULL REFERENCES stores(id),
  device_id               TEXT NOT NULL,
  user_id                 TEXT NOT NULL REFERENCES users(id),
  opened_at               TEXT NOT NULL,
  opening_cash_centimes   INTEGER NOT NULL DEFAULT 0,
  closed_at               TEXT,
  closed_by_user_id       TEXT REFERENCES users(id),
  counted_cash_centimes   INTEGER,
  expected_cash_centimes  INTEGER,
  difference_centimes     INTEGER,
  note                    TEXT,
  status                  TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  deleted_at              TEXT
) STRICT;

CREATE INDEX idx_shifts_store_status ON shifts (store_id, status, opened_at DESC);
-- At most one open shift per device at a time.
CREATE UNIQUE INDEX uq_shift_open_per_device ON shifts (device_id) WHERE status = 'open';

-- APPEND-ONLY
CREATE TABLE cash_movements (
  id              TEXT PRIMARY KEY,
  store_id        TEXT NOT NULL REFERENCES stores(id),
  device_id       TEXT NOT NULL,
  shift_id        TEXT REFERENCES shifts(id),
  user_id         TEXT,
  direction       TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  category        TEXT NOT NULL CHECK (category IN (
                    'opening', 'sale_cash', 'refund', 'expense', 'withdrawal',
                    'deposit', 'debt_payment', 'supplier_payment', 'closing', 'correction')),
  amount_centimes INTEGER NOT NULL CHECK (amount_centimes >= 0),
  reason          TEXT,
  ref_table       TEXT,
  ref_id          TEXT,
  occurred_at     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
) STRICT;

CREATE INDEX idx_cash_shift ON cash_movements (shift_id, occurred_at);
CREATE INDEX idx_cash_store_time ON cash_movements (store_id, occurred_at DESC);

CREATE TRIGGER trg_cash_movements_no_update BEFORE UPDATE ON cash_movements
BEGIN SELECT RAISE(ABORT, 'cash_movements is append-only'); END;
CREATE TRIGGER trg_cash_movements_no_delete BEFORE DELETE ON cash_movements
BEGIN SELECT RAISE(ABORT, 'cash_movements is append-only'); END;

-- ---------------------------------------------------------------------------
-- Partners
-- ---------------------------------------------------------------------------
CREATE TABLE suppliers (
  id               TEXT PRIMARY KEY,
  store_id         TEXT NOT NULL REFERENCES stores(id),
  device_id        TEXT NOT NULL,
  name             TEXT NOT NULL,
  search_key       TEXT NOT NULL,
  phone            TEXT,
  address_line     TEXT,
  note             TEXT,
  balance_centimes INTEGER NOT NULL DEFAULT 0,   -- cache; + means we owe them
  active           INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  deleted_at       TEXT
) STRICT;

CREATE INDEX idx_suppliers_store ON suppliers (store_id, active, deleted_at);
CREATE INDEX idx_suppliers_search ON suppliers (store_id, search_key);

CREATE TABLE customers (
  id                     TEXT PRIMARY KEY,
  store_id               TEXT NOT NULL REFERENCES stores(id),
  device_id              TEXT NOT NULL,
  name                   TEXT NOT NULL,
  search_key             TEXT NOT NULL,
  phone                  TEXT,
  address_line           TEXT,
  note                   TEXT,
  credit_limit_centimes  INTEGER NOT NULL DEFAULT 0,   -- 0 = no credit allowed
  balance_centimes       INTEGER NOT NULL DEFAULT 0,   -- cache; + means they owe us
  active                 INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  deleted_at             TEXT
) STRICT;

CREATE INDEX idx_customers_store ON customers (store_id, active, deleted_at);
CREATE INDEX idx_customers_search ON customers (store_id, search_key);
CREATE INDEX idx_customers_balance ON customers (store_id, balance_centimes DESC);
CREATE UNIQUE INDEX uq_customer_phone ON customers (store_id, phone) WHERE phone IS NOT NULL AND deleted_at IS NULL;

-- APPEND-ONLY debt ledgers. Balance = SUM(amount_centimes).
CREATE TABLE customer_ledger (
  id              TEXT PRIMARY KEY,
  store_id        TEXT NOT NULL REFERENCES stores(id),
  device_id       TEXT NOT NULL,
  customer_id     TEXT NOT NULL REFERENCES customers(id),
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('opening', 'credit_sale', 'payment', 'refund', 'adjustment', 'write_off')),
  amount_centimes INTEGER NOT NULL,              -- signed: + increases their debt
  ref_table       TEXT,
  ref_id          TEXT,
  user_id         TEXT,
  note            TEXT,
  occurred_at     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
) STRICT;

CREATE INDEX idx_customer_ledger_customer ON customer_ledger (customer_id, occurred_at DESC);
CREATE INDEX idx_customer_ledger_store ON customer_ledger (store_id, occurred_at DESC);

CREATE TRIGGER trg_customer_ledger_no_update BEFORE UPDATE ON customer_ledger
BEGIN SELECT RAISE(ABORT, 'customer_ledger is append-only'); END;
CREATE TRIGGER trg_customer_ledger_no_delete BEFORE DELETE ON customer_ledger
BEGIN SELECT RAISE(ABORT, 'customer_ledger is append-only'); END;

CREATE TABLE supplier_ledger (
  id              TEXT PRIMARY KEY,
  store_id        TEXT NOT NULL REFERENCES stores(id),
  device_id       TEXT NOT NULL,
  supplier_id     TEXT NOT NULL REFERENCES suppliers(id),
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('opening', 'purchase', 'payment', 'return', 'adjustment', 'write_off')),
  amount_centimes INTEGER NOT NULL,              -- signed: + increases what we owe
  ref_table       TEXT,
  ref_id          TEXT,
  user_id         TEXT,
  note            TEXT,
  occurred_at     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
) STRICT;

CREATE INDEX idx_supplier_ledger_supplier ON supplier_ledger (supplier_id, occurred_at DESC);
CREATE INDEX idx_supplier_ledger_store ON supplier_ledger (store_id, occurred_at DESC);

CREATE TRIGGER trg_supplier_ledger_no_update BEFORE UPDATE ON supplier_ledger
BEGIN SELECT RAISE(ABORT, 'supplier_ledger is append-only'); END;
CREATE TRIGGER trg_supplier_ledger_no_delete BEFORE DELETE ON supplier_ledger
BEGIN SELECT RAISE(ABORT, 'supplier_ledger is append-only'); END;

-- ---------------------------------------------------------------------------
-- Sales -- APPEND-ONLY.  A void or a return is a NEW document that points at
-- the original through original_sale_id.  A finalized sale is never touched.
-- ---------------------------------------------------------------------------
CREATE TABLE sales (
  id                  TEXT PRIMARY KEY,
  store_id            TEXT NOT NULL REFERENCES stores(id),
  device_id           TEXT NOT NULL,
  receipt_no          INTEGER NOT NULL,
  doc_type            TEXT NOT NULL DEFAULT 'sale' CHECK (doc_type IN ('sale', 'return', 'void')),
  original_sale_id    TEXT REFERENCES sales(id),
  customer_id         TEXT REFERENCES customers(id),
  user_id             TEXT NOT NULL REFERENCES users(id),
  shift_id            TEXT REFERENCES shifts(id),
  subtotal_centimes   INTEGER NOT NULL DEFAULT 0,
  line_discount_centimes INTEGER NOT NULL DEFAULT 0,
  discount_centimes   INTEGER NOT NULL DEFAULT 0,
  discount_bp         INTEGER NOT NULL DEFAULT 0,
  tax_centimes        INTEGER NOT NULL DEFAULT 0,
  rounding_centimes   INTEGER NOT NULL DEFAULT 0,
  total_centimes      INTEGER NOT NULL DEFAULT 0,
  paid_centimes       INTEGER NOT NULL DEFAULT 0,
  change_centimes     INTEGER NOT NULL DEFAULT 0,
  credit_centimes     INTEGER NOT NULL DEFAULT 0,
  cost_centimes       INTEGER NOT NULL DEFAULT 0,   -- cost of goods, for profit
  item_count          INTEGER NOT NULL DEFAULT 0,
  note                TEXT,
  reason              TEXT,                         -- required for void / return
  occurred_at         TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  deleted_at          TEXT
) STRICT;

CREATE UNIQUE INDEX uq_sales_receipt ON sales (store_id, receipt_no);
CREATE INDEX idx_sales_time ON sales (store_id, occurred_at DESC);
CREATE INDEX idx_sales_shift ON sales (shift_id, occurred_at);
CREATE INDEX idx_sales_user ON sales (store_id, user_id, occurred_at DESC);
CREATE INDEX idx_sales_customer ON sales (customer_id, occurred_at DESC);
CREATE INDEX idx_sales_original ON sales (original_sale_id) WHERE original_sale_id IS NOT NULL;
CREATE INDEX idx_sales_type ON sales (store_id, doc_type, occurred_at DESC);

CREATE TRIGGER trg_sales_no_update BEFORE UPDATE ON sales
BEGIN SELECT RAISE(ABORT, 'sales is append-only: issue a void or return document instead'); END;
CREATE TRIGGER trg_sales_no_delete BEFORE DELETE ON sales
BEGIN SELECT RAISE(ABORT, 'sales is append-only: issue a void or return document instead'); END;

CREATE TABLE sale_lines (
  id                   TEXT PRIMARY KEY,
  store_id             TEXT NOT NULL REFERENCES stores(id),
  device_id            TEXT NOT NULL,
  sale_id              TEXT NOT NULL REFERENCES sales(id),
  line_no              INTEGER NOT NULL,
  product_id           TEXT NOT NULL REFERENCES products(id),
  batch_id             TEXT REFERENCES product_batches(id),
  product_name         TEXT NOT NULL,            -- snapshot: the receipt must not change
  unit                 TEXT NOT NULL,
  barcode_used         TEXT,
  qty_thousandths      INTEGER NOT NULL,
  unit_price_centimes  INTEGER NOT NULL,
  unit_cost_centimes   INTEGER NOT NULL DEFAULT 0,
  gross_centimes       INTEGER NOT NULL,         -- qty x unit_price, rounded
  discount_centimes    INTEGER NOT NULL DEFAULT 0,
  discount_bp          INTEGER NOT NULL DEFAULT 0,
  tax_bp               INTEGER NOT NULL DEFAULT 0,
  tax_centimes         INTEGER NOT NULL DEFAULT 0,
  line_total_centimes  INTEGER NOT NULL,
  price_overridden     INTEGER NOT NULL DEFAULT 0 CHECK (price_overridden IN (0, 1)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  deleted_at           TEXT
) STRICT;

CREATE UNIQUE INDEX uq_sale_lines_no ON sale_lines (sale_id, line_no);
CREATE INDEX idx_sale_lines_product ON sale_lines (product_id, created_at DESC);
CREATE INDEX idx_sale_lines_store ON sale_lines (store_id, created_at DESC);

CREATE TRIGGER trg_sale_lines_no_update BEFORE UPDATE ON sale_lines
BEGIN SELECT RAISE(ABORT, 'sale_lines is append-only'); END;
CREATE TRIGGER trg_sale_lines_no_delete BEFORE DELETE ON sale_lines
BEGIN SELECT RAISE(ABORT, 'sale_lines is append-only'); END;

CREATE TABLE sale_payments (
  id                 TEXT PRIMARY KEY,
  store_id           TEXT NOT NULL REFERENCES stores(id),
  device_id          TEXT NOT NULL,
  sale_id            TEXT NOT NULL REFERENCES sales(id),
  method             TEXT NOT NULL CHECK (method IN ('cash', 'card', 'credit', 'voucher', 'other')),
  amount_centimes    INTEGER NOT NULL,
  received_centimes  INTEGER NOT NULL DEFAULT 0,  -- cash handed over
  change_centimes    INTEGER NOT NULL DEFAULT 0,
  reference          TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  deleted_at         TEXT
) STRICT;

CREATE INDEX idx_sale_payments_sale ON sale_payments (sale_id);
CREATE INDEX idx_sale_payments_method ON sale_payments (store_id, method, created_at DESC);

CREATE TRIGGER trg_sale_payments_no_update BEFORE UPDATE ON sale_payments
BEGIN SELECT RAISE(ABORT, 'sale_payments is append-only'); END;
CREATE TRIGGER trg_sale_payments_no_delete BEFORE DELETE ON sale_payments
BEGIN SELECT RAISE(ABORT, 'sale_payments is append-only'); END;

-- ---------------------------------------------------------------------------
-- Purchases (receiving stock)
-- ---------------------------------------------------------------------------
CREATE TABLE purchases (
  id                 TEXT PRIMARY KEY,
  store_id           TEXT NOT NULL REFERENCES stores(id),
  device_id          TEXT NOT NULL,
  purchase_no        INTEGER NOT NULL,
  supplier_id        TEXT REFERENCES suppliers(id),
  invoice_no         TEXT,
  user_id            TEXT NOT NULL REFERENCES users(id),
  subtotal_centimes  INTEGER NOT NULL DEFAULT 0,
  discount_centimes  INTEGER NOT NULL DEFAULT 0,
  tax_centimes       INTEGER NOT NULL DEFAULT 0,
  total_centimes     INTEGER NOT NULL DEFAULT 0,
  paid_centimes      INTEGER NOT NULL DEFAULT 0,
  item_count         INTEGER NOT NULL DEFAULT 0,
  note               TEXT,
  occurred_at        TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  deleted_at         TEXT
) STRICT;

CREATE UNIQUE INDEX uq_purchases_no ON purchases (store_id, purchase_no);
CREATE INDEX idx_purchases_supplier ON purchases (supplier_id, occurred_at DESC);
CREATE INDEX idx_purchases_time ON purchases (store_id, occurred_at DESC);

CREATE TABLE purchase_lines (
  id                   TEXT PRIMARY KEY,
  store_id             TEXT NOT NULL REFERENCES stores(id),
  device_id            TEXT NOT NULL,
  purchase_id          TEXT NOT NULL REFERENCES purchases(id),
  line_no              INTEGER NOT NULL,
  product_id           TEXT NOT NULL REFERENCES products(id),
  batch_id             TEXT REFERENCES product_batches(id),
  qty_thousandths      INTEGER NOT NULL,
  unit_cost_centimes   INTEGER NOT NULL,
  discount_centimes    INTEGER NOT NULL DEFAULT 0,
  line_total_centimes  INTEGER NOT NULL,
  batch_code           TEXT,
  expiry_date          TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  deleted_at           TEXT
) STRICT;

CREATE UNIQUE INDEX uq_purchase_lines_no ON purchase_lines (purchase_id, line_no);
CREATE INDEX idx_purchase_lines_product ON purchase_lines (product_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Stock-take sessions
-- ---------------------------------------------------------------------------
CREATE TABLE stocktakes (
  id           TEXT PRIMARY KEY,
  store_id     TEXT NOT NULL REFERENCES stores(id),
  device_id    TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id),
  label        TEXT,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'cancelled')),
  started_at   TEXT NOT NULL,
  applied_at   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
) STRICT;

CREATE TABLE stocktake_lines (
  id                      TEXT PRIMARY KEY,
  store_id                TEXT NOT NULL REFERENCES stores(id),
  device_id               TEXT NOT NULL,
  stocktake_id            TEXT NOT NULL REFERENCES stocktakes(id) ON DELETE CASCADE,
  product_id              TEXT NOT NULL REFERENCES products(id),
  system_qty_thousandths  INTEGER NOT NULL,
  counted_qty_thousandths INTEGER,
  variance_thousandths    INTEGER,
  unit_cost_centimes      INTEGER NOT NULL DEFAULT 0,
  note                    TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  deleted_at              TEXT
) STRICT;

CREATE UNIQUE INDEX uq_stocktake_product ON stocktake_lines (stocktake_id, product_id);

-- ---------------------------------------------------------------------------
-- Held carts (local only: a parked basket is not a business document yet)
-- ---------------------------------------------------------------------------
CREATE TABLE held_carts (
  id         TEXT PRIMARY KEY,
  store_id   TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  label      TEXT NOT NULL,
  user_id    TEXT,
  payload    TEXT NOT NULL,            -- JSON cart snapshot
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE INDEX idx_held_carts_store ON held_carts (store_id, deleted_at, created_at DESC);

-- ---------------------------------------------------------------------------
-- Sync outbox: written inside the SAME transaction as the change it describes.
-- `seq` gives strict per-device ordering; `id` makes retries idempotent.
-- ---------------------------------------------------------------------------
CREATE TABLE sync_outbox (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL UNIQUE,
  store_id    TEXT NOT NULL,
  device_id   TEXT NOT NULL,
  table_name  TEXT NOT NULL,
  row_id      TEXT NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('insert', 'update', 'delete')),
  payload     TEXT NOT NULL,           -- JSON row snapshot
  status      TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'sending', 'synced', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  sent_at     TEXT
) STRICT;

CREATE INDEX idx_outbox_pending ON sync_outbox (status, seq);
CREATE INDEX idx_outbox_row ON sync_outbox (table_name, row_id);

CREATE TABLE sync_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
