# Taksa Studios — Product Costing & Business Records

A local web application for costing 3D-printed products and keeping business records:
products with versioned cost sheets, pricing by sales channel, materials and suppliers,
inventory, production batches, orders and returns, expenses, machines, dashboards,
reports, an audit trail and backups.

- **Runs on your own computer.** Data is stored in a SQLite database file. Nothing is sent online.
- **No installation step.** It only needs Node.js and has no third-party packages.

## Requirements
- **Node.js 22.13 or newer** (tested on Node 24). Download it from nodejs.org (LTS version).

## Start the app
**Windows:** double-click `start.bat`. It starts the server and opens your browser at http://localhost:4317.

**Any system:** open a terminal in this folder and run:

```bash
npm start
```

Then open http://localhost:4317. To stop it, press `Ctrl+C` in the terminal.

**First run:** to explore with sample data, go to *Settings → Backup & data → Load demo data*.
Every sample record is named "DEMO …". Remove them all from the same screen
(type `REMOVE`) before entering real data.

### Options
| Setting | How | Default |
|---|---|---|
| Port | `PORT=5000 npm start` or `--port 5000` | 4317 |
| Data folder | `TAKSA_DATA_DIR=D:\taksa-data npm start` or `--data <folder>` | `./data` |
| Password | `TAKSA_PASSWORD=yourpassword npm start` | none |
| Network access | `HOST=0.0.0.0` (only together with a password) | this computer only |

On Windows `cmd`, set variables first: `set TAKSA_PASSWORD=...` then `npm start`.

## Run the tests
```bash
npm test
```
39 automated tests: 26 check calculations against hand-worked examples, and 13 run the
acceptance criteria end to end through the API with a real database on disk.

```
✔ 1. two products with different cost structures saved independently
✔ 2. filament price change updates cost without deleting earlier records
✔ 3. new cost category without code changes
✔ 4. batch with successful units and failed prints
✔ 5. marketplace % fees and target margin
✔ 6. save, close, reopen and retrieve
✔ 7. history of cost and selling-price changes
✔ 8. export and restore
✔ 9. dashboard separates estimates from actuals
✔ orders: revenue only when recognized, stock + COGS, returns
✔ scenario is kept separate until explicitly applied
✔ demo data loads, is labelled, and can be removed
ℹ tests 39 · pass 39 · fail 0
```
Acceptance criterion 10 ("all calculations tested against manually verified examples") is covered by
`tests/calc.test.js`. The hand calculations are in its comments and in [docs/CALCULATIONS.md](docs/CALCULATIONS.md).

## Using it day to day
1. **Settings → Costing defaults:** set your printer, electricity tariff, labour rate and target margin.
   Values marked *placeholder* are generic starting points. Replace them with your own.
2. **Machines:** add each printer (price, residual value, expected printing hours, wattage, maintenance allowance) and your tariff.
3. **Inventory → New material:** add filaments (spool price and weight) and components/packaging. Record purchases as you buy.
4. **Pricing → Sales channels:** enter the real commission, payment fees, shipping, GST treatment and target margin for
   Direct, Instagram, Website, Amazon, Flipkart, Wholesale and Bulk. Tick *Fees verified* once checked.
5. **Products → New product → Costing:** fill in the cost sheet. Totals update as you type. Set an actual price for each channel, then **Save as new version** with a reason.
6. **Production:** record what you printed. *Complete batch* deducts materials and adds finished goods in one transaction.
7. **Orders:** record sales. Dispatching deducts stock. Revenue counts only once the order is delivered (configurable).
8. **Expenses:** record rent, internet, software and similar costs. Tick *already included in product costing* for costs your cost sheets already recover.

When a material price changes, products show **"cost at current prices"** next to their saved cost.
The saved version is never overwritten. Open the product's Costing tab, click **Refresh prices**,
review the highlighted fields, and save a new version.

## Backup and restore
- **Settings → Backup & data → Download backup** saves a single `.json` file with every record,
  row counts and a SHA-256 checksum.
- **Save backup on this computer** writes the same file to `data/backups/`.
- **Restore:** choose a backup file. It is verified first (format, checksum, row counts and references),
  you confirm by typing `RESTORE`, and a safety backup of the current data is saved automatically before anything is replaced.
- **Exports:** the full database as one Excel workbook (`.xlsx`, one sheet per table), any single table as CSV,
  and every report in *Reports* as CSV or Excel.
- **Copying the data folder:** while the app is stopped, `data/taksa.db` is the complete database.
- **Data integrity** checks (SQLite integrity, references, readable snapshots, no negative stock, consistent orders)
  are shown on the same page.

Back up regularly, and keep copies off this computer (cloud drive or USB).

## How records are protected
- **Cost sheets are immutable.** Every save creates a new version with its date and time, your reason,
  and a list of every changed field (before/after). Restoring an old version creates a new version.
- **Changing defaults** (settings, material prices, tariffs, channel fees) never rewrites saved versions or past orders.
  Each order line keeps the design version, cost sheet version and unit cost in force at that time.
- **Financial records** (orders, expenses, stock movements, batches, machine events) cannot be deleted.
  They are *voided* with a reason, stay visible, and are excluded from totals.
- Products can be deleted (type the SKU to confirm) only when they have no production, stock or orders. Otherwise archive them.
- Multi-table operations (completing a batch, dispatching or returning an order, restore) run in a single database transaction.
- The **audit log** records every important change.
- **Security:** listens only on this computer by default. Optional password with an HttpOnly session cookie.
  Requests that change data need a custom header (blocks cross-site requests). Content-Security-Policy is set.
  All SQL is parameterised. CSV exports neutralise spreadsheet formulas.

## Project layout
```
shared/calc.js          calculation engine (pure functions, used by server and browser)
server/schema.sql       database schema (documented tables)
server/db.js            SQLite access + transactions (node:sqlite)
server/services.js      validation, persistence, versioning, inventory/production/orders, audit
server/analytics.js     dashboard, alerts, reports, global search
server/exporter.js      CSV, .xlsx writer, backup/restore, integrity checks
server/demo.js          base configuration + removable demo data
server/app.js           HTTP routes, static files, security
public/                 user interface (plain ES modules, no build step)
tests/                  calc.test.js (formulas) + acceptance.test.js (end to end)
docs/CALCULATIONS.md    every formula with worked examples
```

## Database
SQLite, schema in [`server/schema.sql`](server/schema.sql). Main tables:

| Table | Holds |
|---|---|
| `products`, `product_revisions` | permanent product identity, design versions |
| `cost_sheets` | immutable costing snapshots: inputs, results, per-channel pricing, changes from previous |
| `cost_categories`, `sales_channels`, `settings` | configuration (add your own categories and channels) |
| `materials`, `material_prices`, `suppliers`, `inventory_txns` | catalogue, price history, stock ledger |
| `printers`, `machine_events`, `tariffs` | machine register, maintenance log, electricity rates |
| `production_batches`, `batch_items`, `batch_materials`, `finished_txns` | production and finished-goods stock |
| `orders`, `order_items`, `expenses` | sales, returns, refunds, business expenses |
| `scenarios`, `audit_log`, `backup_log` | what-if scenarios, change history, backups |

## Notes and limits
- **Not assumed anywhere:** fees, GST rates, electricity rate, labour rate and target margin.
  The few starting defaults (₹8/kWh fallback rate, 30% target margin, 50% markup) are labelled as placeholders and raise a reminder until you change them.
- Estimated figures (from cost sheets) always carry an **Estimate** tag. Actual figures come only from recorded orders, batches and expenses.
- This is a single-user local app. Use one browser at a time to avoid two people editing the same cost sheet.
