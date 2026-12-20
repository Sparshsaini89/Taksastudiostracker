-- Taksa Studios database schema (SQLite).
-- Conventions: dates are ISO 'YYYY-MM-DD', timestamps ISO-8601 UTC, money is INR
-- stored as REAL rounded to paise by the application. Rows flagged is_demo = 1
-- are demonstration data and can be removed from Settings → Demo data.
-- Financial rows are never hard-deleted: they are voided with a reason and the
-- audit_log keeps the before/after values.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,              -- JSON
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  contact_person TEXT, phone TEXT, email TEXT, address TEXT, notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS printers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  model TEXT,
  purchase_price REAL NOT NULL DEFAULT 0,
  purchase_date TEXT,
  residual_value REAL NOT NULL DEFAULT 0,
  useful_hours REAL NOT NULL DEFAULT 0,       -- expected productive printing hours
  power_watts REAL NOT NULL DEFAULT 0,        -- average draw while printing
  maintenance_per_hour REAL NOT NULL DEFAULT 0,
  opening_hours REAL NOT NULL DEFAULT 0,      -- printing hours before this system
  maintenance_interval_hours REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',      -- active | maintenance | retired
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS machine_events (
  id INTEGER PRIMARY KEY,
  printer_id INTEGER NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type TEXT NOT NULL,                         -- maintenance | repair | downtime | failure | note
  cost REAL NOT NULL DEFAULT 0,
  downtime_hours REAL NOT NULL DEFAULT 0,
  resets_maintenance INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tariffs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  rate_per_kwh REAL NOT NULL,
  effective_from TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,        -- 0 = estimate, 1 = verified from a bill
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- Filament colour library. Entries are kept per brand + material + colour name, so the same
-- colour name from two brands stays two entries. verified = 1: colour reference published by
-- the manufacturer; 0: approximate screen colour or user entry.
CREATE TABLE IF NOT EXISTS filament_colours (
  id INTEGER PRIMARY KEY,
  brand TEXT NOT NULL,
  material TEXT NOT NULL,                     -- PLA Basic, PETG HF, PLA+ …
  name TEXT NOT NULL,                         -- colour name as the brand writes it
  hex TEXT,                                   -- #RRGGBB
  family TEXT NOT NULL DEFAULT 'specialty',   -- black | white | grey | red | … | multicolour | specialty
  finish TEXT NOT NULL DEFAULT 'standard',    -- standard | matte | silk | glossy | metallic | translucent | …
  verified INTEGER NOT NULL DEFAULT 0,
  source TEXT,                                -- where the colour reference came from
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_filament_colour ON filament_colours(brand COLLATE NOCASE, material COLLATE NOCASE, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'component',     -- filament | component | packaging | other
  unit TEXT NOT NULL,                         -- base unit: g | m | ml | pcs
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  current_cost REAL NOT NULL DEFAULT 0,       -- latest purchase cost per base unit
  material_type TEXT, brand TEXT, colour TEXT, -- filament details
  spool_weight_g REAL, spool_price REAL,
  colour_id INTEGER REFERENCES filament_colours(id) ON DELETE SET NULL, -- filament: library colour
  min_stock REAL NOT NULL DEFAULT 0,
  notes TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS material_prices (
  id INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  cost_per_unit REAL NOT NULL,
  spool_price REAL,
  source TEXT NOT NULL,                       -- manual | purchase | initial
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_txns (
  id INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type TEXT NOT NULL,                         -- opening | purchase | consumption | wastage | adjustment
  qty REAL NOT NULL,                          -- signed, in the material's base unit
  entered_qty REAL, entered_unit TEXT,        -- as typed, before conversion
  unit_cost REAL,                             -- receipts only
  total_cost REAL,                            -- receipts: purchase value; issues: valued at posting
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  batch_id INTEGER REFERENCES production_batches(id) ON DELETE SET NULL,
  reference TEXT, notes TEXT,
  voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_inv_mat ON inventory_txns(material_id, date, id);

CREATE TABLE IF NOT EXISTS cost_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  method TEXT NOT NULL,                       -- fixed | qty_unit | hourly | percent
  classification TEXT NOT NULL DEFAULT 'direct', -- direct | overhead | selling
  basis TEXT NOT NULL DEFAULT 'per_unit',     -- per_unit | per_batch
  pct_base TEXT,
  default_amount REAL, default_qty REAL, default_unit_cost REAL,
  default_hours REAL, default_rate REAL, default_pct REAL,
  is_loss_allowance INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  apply_by_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales_channels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct',        -- direct | instagram | website | marketplace | wholesale | custom
  commission_pct REAL NOT NULL DEFAULT 0,
  payment_fee_pct REAL NOT NULL DEFAULT 0,
  fee_tax_pct REAL NOT NULL DEFAULT 0,        -- tax charged on platform fees
  fixed_fee_per_order REAL NOT NULL DEFAULT 0,
  shipping_per_order REAL NOT NULL DEFAULT 0, -- shipping paid by the business
  packaging_per_unit REAL NOT NULL DEFAULT 0, -- packaging not in manufacturing cost
  promo_per_unit REAL NOT NULL DEFAULT 0,
  discount_pct REAL NOT NULL DEFAULT 0,
  tax_mode TEXT NOT NULL DEFAULT 'none',      -- none | inclusive | exclusive
  gst_pct REAL NOT NULL DEFAULT 0,
  fee_base TEXT NOT NULL DEFAULT 'gross',     -- gross | net
  units_per_order REAL NOT NULL DEFAULT 1,
  target_margin_pct REAL,
  verified INTEGER NOT NULL DEFAULT 0,        -- 0 = estimate, 1 = verified fee schedule
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  mrp REAL,
  colours TEXT,
  variants TEXT,
  lead_days INTEGER,
  availability TEXT NOT NULL DEFAULT 'ready',
  website_id TEXT,
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  description TEXT,
  image TEXT,                                 -- data URL (resized in the browser)
  status TEXT NOT NULL DEFAULT 'designing',   -- designing | testing | ready | active | archived
  created_date TEXT NOT NULL,
  current_revision_id INTEGER,
  target_margin_pct REAL,
  selling_price REAL,                         -- default selling price (₹); blank = use the cost sheet's actual price
  min_stock INTEGER NOT NULL DEFAULT 0,       -- low-stock threshold for finished units
  archived INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- Extra product photos (the main photo stays in products.image).
CREATE TABLE IF NOT EXISTS product_images (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  image TEXT NOT NULL,                        -- data URL (resized in the browser)
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_product_images ON product_images(product_id, sort_order, id);

CREATE TABLE IF NOT EXISTS product_revisions (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  date TEXT NOT NULL,
  print_settings TEXT,                        -- layer height, infill, nozzle, etc.
  notes TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(product_id, version)
);

-- Cost sheets are immutable snapshots. Editing creates a new row.
CREATE TABLE IF NOT EXISTS cost_sheets (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  revision_id INTEGER REFERENCES product_revisions(id) ON DELETE SET NULL,
  version_no INTEGER NOT NULL,
  saved_at TEXT NOT NULL,
  note TEXT,
  sheet TEXT NOT NULL,                        -- JSON inputs, prices copied in at save time
  result TEXT NOT NULL,                       -- JSON computed cost
  pricing TEXT NOT NULL,                      -- JSON per-channel snapshot + pricing result
  changes TEXT,                               -- JSON list of changed fields vs. previous
  restored_from INTEGER,
  UNIQUE(product_id, version_no)
);

CREATE TABLE IF NOT EXISTS production_batches (
  id INTEGER PRIMARY KEY,
  batch_code TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  printer_id INTEGER REFERENCES printers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft',       -- draft | completed | voided
  planned_hours REAL NOT NULL DEFAULT 0,
  actual_hours REAL NOT NULL DEFAULT 0,       -- productive printing hours
  rate_per_kwh REAL NOT NULL DEFAULT 0,
  extra_kwh REAL NOT NULL DEFAULT 0,
  labour_hours REAL NOT NULL DEFAULT 0, labour_rate REAL NOT NULL DEFAULT 0,
  post_hours REAL NOT NULL DEFAULT 0, post_rate REAL NOT NULL DEFAULT 0,
  other_costs REAL NOT NULL DEFAULT 0,
  allocation_method TEXT NOT NULL DEFAULT 'accepted_units',
  qc_notes TEXT,
  printer_snapshot TEXT,                      -- JSON printer economics used
  result TEXT,                                -- JSON computeBatch output (on completion)
  total_cost REAL,
  completed_at TEXT,
  void_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS batch_items (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES production_batches(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  revision_id INTEGER, cost_sheet_id INTEGER,
  units_started INTEGER NOT NULL DEFAULT 0,
  units_failed INTEGER NOT NULL DEFAULT 0,
  units_reworked INTEGER NOT NULL DEFAULT 0,
  units_accepted INTEGER NOT NULL DEFAULT 0,
  rework_cost REAL NOT NULL DEFAULT 0,
  alloc_weight REAL NOT NULL DEFAULT 0,
  estimated_unit_cost REAL,                   -- from the cost sheet, for comparison
  total_cost REAL, cost_per_unit REAL
);

CREATE TABLE IF NOT EXISTS batch_materials (
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES production_batches(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES materials(id),
  item_line INTEGER,                          -- NULL = shared across the batch
  estimated_qty REAL,                         -- from cost sheets (planning only)
  qty REAL NOT NULL,                          -- actual consumption, base unit
  waste_qty REAL NOT NULL DEFAULT 0,          -- part of qty that was waste (for reporting)
  unit_cost REAL,                             -- valued on completion
  notes TEXT
);

CREATE TABLE IF NOT EXISTS finished_txns (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  type TEXT NOT NULL,                         -- production | sale | return | adjustment | opening
  qty INTEGER NOT NULL,
  unit_cost REAL,
  total_cost REAL,
  batch_id INTEGER REFERENCES production_batches(id) ON DELETE SET NULL,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  notes TEXT,
  voided INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  hold_seq INTEGER,
  phone TEXT,
  address TEXT,
  pincode TEXT,
  courier TEXT,
  tracking TEXT,
  instructions TEXT,
  payment_method TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  id INTEGER PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  customer_ref TEXT,                          -- customer name
  customer_contact TEXT,                      -- phone / email / address (optional)
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | confirmed | processing | shipped | delivered | cancelled | returned
  shipped_date TEXT, delivered_date TEXT, paid_date TEXT,
  channel_id INTEGER REFERENCES sales_channels(id) ON DELETE SET NULL,
  order_type TEXT NOT NULL DEFAULT 'retail',  -- retail | wholesale | custom
  prices_include_tax INTEGER NOT NULL DEFAULT 1,
  order_discount REAL NOT NULL DEFAULT 0,
  shipping_charged REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  commission REAL NOT NULL DEFAULT 0,
  payment_fee REAL NOT NULL DEFAULT 0,
  shipping_expense REAL NOT NULL DEFAULT 0,
  packaging_expense REAL NOT NULL DEFAULT 0,
  other_expense REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'unpaid', -- unpaid | partial | paid | refunded
  amount_paid REAL NOT NULL DEFAULT 0,
  payment_due_date TEXT,
  dispatch_status TEXT NOT NULL DEFAULT 'pending', -- pending | dispatched
  delivery_status TEXT NOT NULL DEFAULT 'pending', -- pending | delivered | returned
  cancelled INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT,
  refund_amount REAL NOT NULL DEFAULT 0, refund_tax REAL NOT NULL DEFAULT 0, refund_date TEXT,
  stock_deducted INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS zoho_checkouts (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id),
  reference TEXT NOT NULL UNIQUE,
  snapshot TEXT NOT NULL,
  expires INTEGER NOT NULL,
  session_id TEXT UNIQUE,
  checkout_url TEXT,
  payment_id TEXT UNIQUE,
  stage TEXT NOT NULL DEFAULT 'pending',
  contact_id TEXT, invoice_id TEXT UNIQUE, invoice_number TEXT,
  next_check INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS order_items (
  colour TEXT,
  variant TEXT,
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  revision_id INTEGER, cost_sheet_id INTEGER, -- design + costing in force at order time
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  cost_source TEXT NOT NULL DEFAULT 'estimate', -- estimate (cost sheet) | actual (finished-goods stock)
  returned_qty INTEGER NOT NULL DEFAULT 0,
  restocked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY,
  title TEXT,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'paid',
  payment_method TEXT,
  supplier TEXT, reference TEXT, notes TEXT,
  receipt TEXT, receipt_name TEXT,            -- optional attachment as a data URL
  recurring INTEGER NOT NULL DEFAULT 0, recurrence TEXT,
  allocation TEXT NOT NULL DEFAULT 'period',  -- period | spread | product
  spread_months INTEGER NOT NULL DEFAULT 1,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  included_in_costing INTEGER NOT NULL DEFAULT 0, -- already recovered via cost sheets → excluded from opex
  voided INTEGER NOT NULL DEFAULT 0, void_reason TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scenarios (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel_id INTEGER,
  base_sheet_id INTEGER,
  overrides TEXT NOT NULL,                    -- JSON
  summary TEXT,                               -- JSON current vs proposed headline numbers
  notes TEXT,
  applied_sheet_id INTEGER,                   -- set only when explicitly saved as a new version
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  changes TEXT,                               -- JSON [{field, before, after}] or full record
  note TEXT
);
CREATE INDEX IF NOT EXISTS ix_audit_entity ON audit_log(entity, entity_id);

CREATE TABLE IF NOT EXISTS backup_log (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,                         -- backup | restore | auto-before-restore
  file TEXT,
  checksum TEXT,
  counts TEXT,
  note TEXT
);
