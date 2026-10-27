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
| Network access | `HOST=0.0.0.0` (requires a password of at least 12 characters) | this computer only |

On Windows `cmd`, set variables first: `set TAKSA_PASSWORD=...` then `npm start`.

## Deploy online for free (Render + Turso)
Render's free plan runs the app but has no disk: its files are wiped whenever it restarts, redeploys,
or sleeps after 15 minutes without visitors. So the app keeps a copy of its database in a free
[Turso](https://turso.tech) database. A few seconds after every change it uploads the latest copy, and on start-up it
downloads it again. Neither service needs a payment card on the free plan.
(Vercel isn't suitable: it doesn't run a server that stays on.)

**1. Create the Turso database**
1. Sign up at [turso.tech](https://turso.tech) (you can use GitHub).
2. Create a database, for example `taksa`, in the region closest to you (e.g. Mumbai).
3. On the database page, copy the **URL** (`libsql://taksa-<your-name>.turso.io`).
4. Create a **token** with read and write access and no expiry. Copy it now, because it is shown only once.

**2. Create the Render web service**
1. Sign in to [render.com](https://render.com) with GitHub. Choose **New → Web Service** and pick this repository.
2. Set these values:
   - **Language:** Node
   - **Build command:** `npm install`
   - **Start command:** `npm start`
   - **Instance type:** Free
3. Under **Environment variables**, add:

   | Key | Value |
   |---|---|
   | `NODE_VERSION` | `24` |
   | `HOST` | `0.0.0.0` |
   | `TAKSA_PASSWORD` | your sign-in password, at least 12 characters |
   | `TURSO_DATABASE_URL` | the Turso URL from step 1 |
   | `TURSO_AUTH_TOKEN` | the Turso token from step 1 |
4. Optionally, under **Advanced**, set the **Health check path** to `/healthz`.
5. Click **Deploy**. You get a link like `https://taksa-studios.onrender.com`.

You can use **New → Blueprint** instead: the included [`render.yaml`](render.yaml) contains the same settings
and asks for the three secret values.

**How it behaves**
- **Waking up:** after 15 minutes without visitors the app sleeps. The next visit takes about a minute while it
  wakes up and loads your data.
- **Cloud save status:** the bottom of the sidebar shows *Saved to cloud hh:mm*. If it says *Cloud save failing*,
  download a backup straight away (*Settings → Backup & data*).
- **When changes could be lost:** changes are uploaded about 3 seconds after you save, and again before the app
  sleeps or redeploys. Only a crash within those few seconds could lose the latest change.
- **Safe start-up:** if Turso can't be reached, the app refuses to start rather than starting empty. Render retries
  automatically. Turso keeps the current copy and the one before it.
- **Backups:** *Save backup on this computer* writes to the server's temporary files, which are wiped on Render.
  Use **Download backup** instead, and keep the file on your computer or in cloud storage.
- **Moving your local data online:** on your computer, use *Download backup*. Then, on the hosted app, use *Restore*
  and choose that file.
- **Redeploys and passwords:** every push to `main` redeploys automatically, and you are signed out. To change the password, edit
  `TAKSA_PASSWORD` in the service's **Environment** tab.
- **Sign-in protection:** the app won't start online without a password of at least 12 characters. Ten wrong attempts from one address
  lock that address out for 15 minutes. Sessions last 30 days, and the cookie is HTTPS-only.
- **Free plan limits:** Render gives 750 free hours a month, which is enough for one app. Turso's free plan includes
  5 GB of storage. Each save writes the whole database (usually well under 1 MB), so it stays far inside the
  10 million monthly row-write limit.

**Paid option:** to use a Render persistent disk instead of Turso, choose a paid instance, attach a disk at
`/var/data`, set `TAKSA_DATA_DIR=/var/data`, and leave out the Turso variables.

## Run the tests
```bash
npm test
```
62 automated tests: 26 check calculations against hand-worked examples, 13 run the
acceptance criteria end to end through the API with a real database on disk, 3 check password protection,
5 check the cloud copy, and 13 check the connected workflows (orders, stock reservation, sales, returns,
direct sales, expenses, reports, filament purchases, the colour library and upgrading an older database).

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
ℹ tests 62 · pass 62 · fail 0
```
Acceptance criterion 10 ("all calculations tested against manually verified examples") is covered by
`tests/calc.test.js`. The hand calculations are in its comments and in [docs/CALCULATIONS.md](docs/CALCULATIONS.md).

## Using it day to day
The menu at the top has the everyday sections; the round buttons next to it open Machines, Production, Costing, Pricing and Settings.

| Section | What it does |
|---|---|
| **Home** | Products, orders (total, pending, completed), sales, expenses and profit for the chosen dates, low stock, recent orders, sales and expenses. Quick buttons for the common jobs. |
| **Product Catalogue** | Product cards with photo, SKU, category, price, available stock and status. Each product page has a photo gallery, selling price, cost from costing, stock, and the costing tabs. |
| **Orders** | Customer, several products per order, discounts, payment status and order status: Pending → Confirmed → Processing → Shipped → Delivered (or Cancelled / Returned). *Record direct sale* for walk-in sales. |
| **Inventory** | Finished products (on hand, reserved, available, low-stock level, movement history), materials, material movements and suppliers. |
| **Filament** | Record each spool bought (colour, weight, price, supplier). The colour library has brand, material, colour name, HEX swatch, family and finish. |
| **Sales** | Orders that count as sales, with discounts, refunds, cost of goods and profit, filtered by date, product, payment and channel. |
| **Expenses** | Title, category, amount, payment status and method, supplier, notes and an optional receipt (image or PDF). |
| **Reports** | Business summary plus sales, orders, expenses, inventory, product-wise sales, product profitability and monthly summary; CSV / Excel export. |

### How stock and sales move
- Adding a product or creating a **Pending** order never touches stock.
- **Confirmed** and **Processing** orders *reserve* stock: on hand stays the same, available goes down. Cancelling releases it.
- **Shipped** deducts finished stock once (saving or changing the status again never deducts twice). Cancelling a shipped order puts it back.
- An order becomes a **sale** when it is *delivered* (change the rule in Settings → Inventory, sales & tax). A sale is the order itself, so one order can never become two sales. Being paid does not make a pending order a sale.
- **Returns:** *Record return / refund* on a shipped or delivered order. Units marked *back in stock* return once; the refund reduces the sale.
- **Production batches** deduct the materials actually used and add accepted units to finished stock.
- Expenses ticked *already included in product costs* stay recorded but are left out of profit so they are not counted twice. Profit is labelled *incomplete* when costs are missing (no expenses in the period, or items sold with no production recorded).

### Filament colour library
- Bambu Lab colours (PLA Basic, PLA Matte, PLA Silk, PLA Silk+, PETG HF, PETG Basic, ABS, TPU 95A HF) come from the colour table published in Bambu Studio and are marked **Verified**.
- **Numakers:** every colour in all 18 filament lines (211 colours). PLA+ colours use the HEX codes Numakers publishes on its PLA+ page and are **Verified**; other lines reuse the PLA+ code for the same colour name or an approximate swatch, marked **Approximate**.
- eSUN, SUNLU, Creality, Polymaker, Hatchbox, Prusament, Elegoo and Overture start with basic PLA colours marked **Approximate**: the swatch is a screen colour, so check it against your spool.
- Colours you add are marked **Custom**. The same colour name from two brands is always two entries.
- Every filament purchase is stored as one material per colour, so the colour shows in Inventory, product costing and production.

### First-time setup
1. **Settings → Costing defaults:** your printer, electricity tariff, labour rate and target margin.
2. **Machines:** each printer (price, residual value, expected printing hours, wattage, maintenance allowance).
3. **Filament / Inventory:** record filament spools and other materials as you buy them.
4. **Pricing → Sales channels:** real fees for each channel; tick *Fees verified* once checked.
5. **Product Catalogue → Add product:** name and price are enough; fill in costing later on the product's Costing tab.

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
server/cloudstore.js    cloud copy of the database in Turso (for hosts without a disk)
server/filament-colours.js  starter filament colour library
server/demo.js          base configuration + removable demo data
server/app.js           HTTP routes, static files, security
public/                 user interface (plain ES modules, no build step)
tests/                  calc.test.js (formulas), acceptance.test.js (end to end), auth.test.js, cloud.test.js, workflow.test.js
render.yaml             Render deploy config (free web service)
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
