# Entity-relationship diagram

Tables marked **(append-only)** are protected by database triggers that abort
any `UPDATE` or `DELETE`. Tables marked **(cache)** are derived and can be
rebuilt from their ledger at any time.

```mermaid
erDiagram
    stores ||--o{ users : "staff"
    stores ||--o{ categories : ""
    stores ||--o{ products : ""
    stores ||--o{ suppliers : ""
    stores ||--o{ customers : ""
    stores ||--o{ shifts : ""
    stores ||--o{ sales : ""
    stores ||--o{ purchases : ""

    categories ||--o{ products : "groups"
    products ||--o{ product_barcodes : "scanned as"
    products ||--o{ product_search_tokens : "indexed by"
    products ||--o{ product_batches : "expiry lots"
    products ||--|| product_stock : "cached qty"
    products ||--o{ stock_movements : "ledger"

    product_batches ||--o{ stock_movements : "lot"
    product_batches ||--o{ sale_lines : "sold from"

    users ||--o{ sales : "rang up"
    users ||--o{ shifts : "opened"
    users ||--o{ purchases : "received"
    users ||--o{ audit_log : "acted"

    shifts ||--o{ sales : "during"
    shifts ||--o{ cash_movements : "drawer"

    customers ||--o{ sales : "on account"
    customers ||--o{ customer_ledger : "debt"
    suppliers ||--o{ purchases : "from"
    suppliers ||--o{ supplier_ledger : "owed"

    sales ||--o{ sale_lines : "items"
    sales ||--o{ sale_payments : "tendered"
    sales ||--o{ stock_movements : "sale_out"
    sales ||--o| sales : "void/return of"

    purchases ||--o{ purchase_lines : "items"
    purchase_lines ||--o{ stock_movements : "purchase_in"

    stocktakes ||--o{ stocktake_lines : "counted"
    stocktake_lines ||--o{ stock_movements : "adjustment"

    stores {
        TEXT id PK "UUID v7"
        TEXT name
        TEXT address_line
        TEXT phone
        TEXT receipt_footer
        TEXT currency_label "DA"
    }

    users {
        TEXT id PK
        TEXT store_id FK
        TEXT name
        TEXT role "owner|manager|cashier"
        BLOB pin_hash "scrypt — NEVER synced"
        BLOB pin_salt "NEVER synced"
        TEXT grants_json
        TEXT revoked_json
        INTEGER active
        INTEGER failed_attempts
        TEXT locked_until
    }

    products {
        TEXT id PK
        TEXT sku
        TEXT name_ar
        TEXT name_fr
        TEXT search_key "normalised, indexed"
        TEXT unit "piece|kg|g|liter|ml|pack|carton"
        INTEGER units_per_pack
        INTEGER cost_centimes
        INTEGER avg_cost_centimes
        INTEGER price_centimes
        INTEGER tax_bp
        INTEGER min_stock_thousandths
        INTEGER track_stock
        INTEGER active
    }

    product_barcodes {
        TEXT id PK
        TEXT product_id FK
        TEXT barcode "UNIQUE per store"
        INTEGER pack_qty_thousandths "carton = 12000"
    }

    product_search_tokens {
        TEXT product_id FK
        TEXT token "one word; prefix-indexed"
    }

    product_batches {
        TEXT id PK
        TEXT product_id FK
        TEXT batch_code
        TEXT expiry_date "YYYY-MM-DD"
        INTEGER cost_centimes
        INTEGER qty_thousandths "cache"
    }

    product_stock {
        TEXT product_id PK "(cache)"
        INTEGER qty_thousandths "= SUM(stock_movements)"
        TEXT last_movement_id
    }

    stock_movements {
        TEXT id PK "(append-only)"
        TEXT product_id FK
        TEXT batch_id FK
        TEXT movement_type "opening|purchase_in|sale_out|return_in|adjustment|waste|transfer_out|transfer_in"
        INTEGER qty_thousandths "SIGNED: + in, - out"
        INTEGER unit_cost_centimes
        TEXT ref_table
        TEXT ref_id
        TEXT reason
        TEXT occurred_at
    }

    sales {
        TEXT id PK "(append-only)"
        INTEGER receipt_no "UNIQUE per store"
        TEXT doc_type "sale|return|void"
        TEXT original_sale_id FK "the voided/returned sale"
        TEXT customer_id FK
        TEXT user_id FK
        TEXT shift_id FK
        INTEGER subtotal_centimes
        INTEGER discount_centimes
        INTEGER tax_centimes
        INTEGER rounding_centimes
        INTEGER total_centimes
        INTEGER paid_centimes
        INTEGER change_centimes
        INTEGER credit_centimes
        INTEGER cost_centimes "for profit"
        TEXT reason "required for void/return"
        TEXT occurred_at
    }

    sale_lines {
        TEXT id PK "(append-only)"
        TEXT sale_id FK
        INTEGER line_no
        TEXT product_id FK
        TEXT product_name "snapshot"
        INTEGER qty_thousandths
        INTEGER unit_price_centimes
        INTEGER unit_cost_centimes
        INTEGER discount_centimes
        INTEGER line_total_centimes
        INTEGER price_overridden
    }

    sale_payments {
        TEXT id PK "(append-only)"
        TEXT sale_id FK
        TEXT method "cash|card|credit|voucher|other"
        INTEGER amount_centimes
        INTEGER received_centimes
        INTEGER change_centimes
    }

    shifts {
        TEXT id PK
        TEXT user_id FK
        TEXT opened_at
        INTEGER opening_cash_centimes
        TEXT closed_at
        INTEGER counted_cash_centimes
        INTEGER expected_cash_centimes
        INTEGER difference_centimes
        TEXT status "open|closed"
    }

    cash_movements {
        TEXT id PK "(append-only)"
        TEXT shift_id FK
        TEXT direction "in|out"
        TEXT category "opening|sale_cash|refund|expense|withdrawal|deposit|debt_payment|supplier_payment|closing|correction"
        INTEGER amount_centimes
        TEXT reason
    }

    customers {
        TEXT id PK
        TEXT name
        TEXT phone "UNIQUE per store"
        INTEGER credit_limit_centimes
        INTEGER balance_centimes "(cache) = SUM(customer_ledger)"
    }

    customer_ledger {
        TEXT id PK "(append-only)"
        TEXT customer_id FK
        TEXT entry_type "opening|credit_sale|payment|refund|adjustment|write_off"
        INTEGER amount_centimes "SIGNED: + increases debt"
        TEXT ref_table
        TEXT ref_id
    }

    suppliers {
        TEXT id PK
        TEXT name
        TEXT phone
        INTEGER balance_centimes "(cache) = SUM(supplier_ledger)"
    }

    supplier_ledger {
        TEXT id PK "(append-only)"
        TEXT supplier_id FK
        TEXT entry_type "opening|purchase|payment|return|adjustment|write_off"
        INTEGER amount_centimes "SIGNED: + increases what we owe"
    }

    purchases {
        TEXT id PK
        INTEGER purchase_no "UNIQUE per store"
        TEXT supplier_id FK
        TEXT invoice_no
        INTEGER total_centimes
        INTEGER paid_centimes
    }

    purchase_lines {
        TEXT id PK
        TEXT purchase_id FK
        TEXT product_id FK
        TEXT batch_id FK
        INTEGER qty_thousandths
        INTEGER unit_cost_centimes
        TEXT expiry_date
    }

    stocktakes {
        TEXT id PK
        TEXT status "open|applied|cancelled"
        TEXT started_at
        TEXT applied_at
    }

    stocktake_lines {
        TEXT id PK
        TEXT stocktake_id FK
        TEXT product_id FK
        INTEGER system_qty_thousandths
        INTEGER counted_qty_thousandths
        INTEGER variance_thousandths
    }

    audit_log {
        TEXT id PK "(append-only)"
        TEXT user_id
        TEXT user_name
        TEXT action "e.g. sale.voided"
        TEXT entity_table
        TEXT entity_id
        TEXT reason
        TEXT metadata "JSON before/after"
        TEXT created_at
    }
```

## Local-only tables (never synced)

| Table | Purpose |
|---|---|
| `app_meta` | device id, machine id, licence key, install date, shutdown marker |
| `settings` | one JSON value per key |
| `counters` | per-store receipt / purchase numbers |
| `schema_migrations` | applied migrations + their SHA-256 |
| `held_carts` | parked baskets (not a business document yet) |
| `sync_outbox` | the upload queue itself |
| `sync_state` | cursors and tokens for the sync engine |

## The one unusual choice: `product_search_tokens`

A grocery catalogue is 5 000–20 000 rows and the cashier types two or three
letters. `LIKE '%حلي%'` cannot use an index, and FTS5 tokenisation of mixed
Arabic/French/digit product names is hard to make predictable.

So each product's normalised name is split into words and stored one word per
row. `WHERE token >= 'حلي' AND token < 'حلي￿'` is an index range scan, and
multi-word queries intersect the per-token sets. Predictable, index-backed and
easy to test — which the 100 ms / 20 000 products requirement needs.
