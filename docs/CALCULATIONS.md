# Calculation rules

All formulas live in [`shared/calc.js`](../shared/calc.js). The same file runs in the
browser (instant recalculation while you type) and on the server (authoritative
values that get saved). Every example below is an automated test in
[`tests/calc.test.js`](../tests/calc.test.js) or [`tests/acceptance.test.js`](../tests/acceptance.test.js).

**Rounding:** intermediate values keep full precision. Only outputs are rounded,
to paise (2 decimals), half away from zero on the decimal value (₹163.075 → ₹163.08).
Batch cost splits use largest-remainder rounding so the parts always add up to the total.

---

## 1. Product cost sheet

A cost sheet describes **one print job** (one plate). Some costs belong to the whole
job, others to each finished unit.

| Section | Level | Formula |
|---|---|---|
| A. Filament | per job | cost per gram = spool price ÷ spool weight (g)<br>filament cost = grams charged × cost per gram |
| B. Electricity | per job | kWh = (watts × hours) ÷ 1,000<br>cost = kWh × rate per kWh (printer + other equipment) |
| Machine depreciation | per job | per hour = (purchase price − residual value) ÷ expected productive printing hours<br>per job = per hour × print hours |
| Machine maintenance | per job | maintenance allowance per hour × print hours |
| C. Components | per unit | quantity per finished unit × cost per unit |
| D. Custom lines | per unit or per job | fixed amount · qty × unit cost · hours × rate · % of a cost base |

**Saleable units** = units per job − expected failed units (must be > 0).

**Per-unit cost** = (job-level costs ÷ saleable units) + per-unit costs.

### Avoiding double counting
- **Filament waste:** grams charged = used + waste, unless "Used g already includes
  waste" is ticked. Then waste is shown for information only.
- **Failed prints:** their filament and machine time are already in the job cost.
  Dividing by *saleable* units spreads that loss over the good units. Components are
  charged per saleable unit only, because failed prints are never assembled.
- A custom line marked **loss allowance** (e.g. "Failed prints & QC losses 8%") triggers
  a warning if the sheet *also* records failed units or filament waste.

### Classifications
- **Direct** lines plus all built-in sections make up the **manufacturing cost**.
- **Overhead** lines (rent share, design recovery) are shown separately as
  **allocated overhead**. Full cost = manufacturing cost + overhead.
- **Selling** lines are added to the fixed selling costs in pricing.

Percentage lines are calculated after all non-percentage lines. Their base is one of:
filament, electricity, components, machine (depreciation + maintenance), or the direct
subtotal before percentage lines.

### Worked example: lamp
Spool ₹1,200 / 1,000 g, 180 g used + 20 g waste, 6 h at 120 W, ₹8/kWh, printer
₹30,000 with ₹5,000 residual over 5,000 h, maintenance ₹1/h, holder ₹45, 1.5 m
wire at ₹20/m, plug ₹25, 0.5 h labour at ₹200/h, box ₹35, QC 5% of direct subtotal,
rent allocation ₹15 (overhead).

| Line | Calculation | ₹ |
|---|---|---|
| Filament | 200 g × 1.20 | 240.00 |
| Electricity | 0.72 kWh × 8 | 5.76 |
| Depreciation | ₹5/h × 6 h | 30.00 |
| Maintenance | ₹1/h × 6 h | 6.00 |
| Components | 45 + 30 + 25 | 100.00 |
| Labour | 0.5 × 200 | 100.00 |
| Box | fixed | 35.00 |
| QC | 5% × 516.76 | 25.84 |
| **Manufacturing cost** | | **542.60** |
| Overhead | rent | 15.00 |
| **Full cost** | | **557.60** |

### Worked example: multi-unit plate with failures
4 units per plate, 1 expected to fail, 400 g at ₹1/g, 1 kWh at ₹10, ₹60 labour per
job, 2 magnets at ₹5 per unit → (400 + 10 + 60) ÷ 3 + 10 = **₹166.67 per saleable unit**.
The job cost is ₹500.

---

## 2. Selling price

Definitions for a listed price **P** on a channel:

| Symbol | Meaning |
|---|---|
| d | typical discount % |
| g | GST % (0 when tax treatment is "none") |
| n | share of P that becomes net revenue: inclusive tax → (1 − d) ÷ (1 + g); otherwise (1 − d) |
| b | share of P that percentage fees are charged on: "gross" base → amount the customer pays; "net" base → n |
| f | (commission % + payment fee %) × (1 + tax-on-fees %) |
| F | manufacturing cost + overhead (if the target covers overhead) + fixed selling costs per unit |

Fixed selling costs per unit = extra packaging + promotion + selling lines from the sheet
+ (fixed fee per order + shipping per order) ÷ average units per order.

| Method | Formula |
|---|---|
| 1. Markup on cost | price before selling fees = cost × (1 + markup) |
| 2. Target gross margin | price before selling fees = cost ÷ (1 − margin) |
| 3. Channel, target margin m on net revenue | **P = F ÷ (n − f·b − m·n)** |
| 3. Channel, target profit T per unit | P = (F + T) ÷ (n − f·b) |

For methods 1 and 2, the recommended listed price is grossed up so the business still
keeps the pre-fee price after channel fees: P = (pre-fee price + fixed selling costs) ÷ (n − f·b).

With no tax and no discount (n = b = 1), method 3 reduces to the formula in the brief:
**P = (cost + fixed selling costs) ÷ (1 − fee% − margin%)**. The fee is *solved for*, not
added on top of cost.

If the fees plus the margin reach 100% of revenue, no price works and the app says so.

| Output | Formula |
|---|---|
| Minimum viable price | covers manufacturing + variable selling costs (contribution = 0): (mfg + fixed selling) ÷ (n − f·b) |
| Break-even price | also covers allocated overhead (net profit = 0) |
| Target price | method 3 |
| Recommended price | chosen method, rounded **up** to the configured step |
| Gross profit | net revenue − manufacturing cost |
| Contribution | gross profit − percentage fees − fixed selling costs |
| Est. net profit | contribution − allocated overhead |
| Margin % | net profit ÷ net revenue |
| Markup % | (net revenue − mfg cost) ÷ mfg cost |
| Order profit (q units) | q × (net revenue − mfg − overhead − % fees − per-unit selling) − per-order costs (charged once) |

### Worked example: marketplace
Cost ₹500, commission 15%, payment fee 2%, fixed fee ₹40 and shipping ₹60 per order,
target margin 20%: P = 600 ÷ (1 − 0.17 − 0.20) = **₹952.38** (recommended ₹953).
Check: fees 161.90, profit = 952.38 − 500 − 100 − 161.90 = 190.48 = 20.0% of 952.38 ✓.
Break-even = 600 ÷ 0.83 = ₹722.89. (A naive "cost × 1.17 × 1.2" would give ₹842.40,
which is too low.)

### Worked example: GST-inclusive
Cost ₹300, 18% GST inside the price, 10% commission on the gross amount, target profit
₹100: n = 1/1.18, P = 400 ÷ (0.84746 − 0.10) = **₹535.15**. GST inside = ₹81.63.

> Marketplace fees, GST rates and discounts are **never assumed**. Channels start with zero
> fees, marked "estimate / not set". Results on unverified channels carry an *Estimate* tag.

---

## 3. Production batches (actual cost)

| Shared batch cost | Formula |
|---|---|
| Electricity | (printer W × actual h ÷ 1,000 + other kWh) × rate |
| Depreciation | depreciation per hour × actual productive hours |
| Maintenance | allowance per hour × actual hours |
| Labour / post-processing | hours × rate |
| Shared materials | actual quantity × stock cost at completion (weighted average or FIFO) |

Shared costs are split across product lines by accepted units (default), units started,
weight, or equally. Materials can also be charged to a single line.

**Cost per accepted unit** = (line's share + its own materials + rework) ÷ accepted units.

Failed and rejected units are **not charged again**. Their material is already in the
actual consumption. The "loss in failed/rejected units" figure is informational only.

Validation: failed ≤ started, accepted ≤ completed (started − failed), reworked ≤
completed, all whole numbers.

Example (test): 10 h, ₹8/kWh, 120 W printer (₹5/h depreciation, ₹1/h maintenance),
1 h labour at ₹200, 450 g shared PLA at ₹1.20, 10 parts at ₹5 for line 1. Lines:
6 started / 1 failed / 4 accepted and 4/0/4. Shared ₹809.60 → ₹404.80 each.
Line 1 = ₹454.80 ÷ 4 = **₹113.70**. Line 2 = **₹101.20**.

---

## 4. Inventory valuation

Stock is a ledger of signed movements in each material's base unit (g, m, ml, pcs).
Purchases in kg, cm, l… are converted. You choose the method in Settings:

- **Weighted-average (default):** each issue is valued at the running average:
  (value on hand ÷ quantity on hand).
- **FIFO:** each issue uses the oldest purchase lots first.

Example: buy 1,000 g at ₹1.20, then 1,000 g at ₹1.50, then use 500 g →
WAC issue ₹675 (avg ₹1.35), stock value ₹2,025. FIFO issue ₹600, stock value ₹2,100.

Stock changes **only** when you record a purchase, opening stock, adjustment or wastage,
or complete a production batch. Editing cost sheets never moves stock. Finished goods
enter stock at the batch's cost per accepted unit and leave at their valued cost when
an order is dispatched.

**Live product costing** uses the latest purchase price (replacement cost) by default,
or the average stock cost if chosen in Settings. Saved cost sheet versions keep the
prices they were saved with.

---

## 5. Orders, revenue and profit (actual)

| Figure | Formula |
|---|---|
| Customer pays | items − line discounts − order discount + shipping charged (+ tax if prices exclude tax) |
| Net revenue | customer pays − tax − (refund − tax portion of refund) |
| COGS | Σ qty × unit cost − restocked returns × unit cost |
| Gross profit | net revenue − COGS |
| Selling expenses | commission + payment fees + shipping paid + packaging + other (actual amounts) |
| Contribution | gross profit − selling expenses |

- **Revenue recognition:** an order counts only when it is *delivered* (default),
  *dispatched* or *paid*, as set in Settings. Creating an order is never revenue.
- **Cancelled** orders: revenue and COGS are zero. Fees already charged still count as costs.
- **Unit cost** comes from finished-goods stock when it is dispatched (*actual*). If no
  production was recorded, the cost-sheet estimate is used and flagged as such.
- **Design version & cost sheet** in force at order time are stored on every order line.

### Business P&L (actual records only)
Operating expenses = expenses in the period (spread expenses contribute
amount ÷ months for each month inside the period), **excluding** expenses marked
"already included in product costing". Operating profit = contribution − operating expenses.
Business profit is never derived from list prices.

---

## 6. Machine metrics
- Depreciation per productive hour = (purchase price − residual) ÷ expected productive hours.
- Accumulated hours = hours before this system + actual hours of completed batches.
- Utilisation = productive printing hours ÷ (days in period × available hours per day).
- Service due = interval − printing hours since the last event marked "counts as a completed service".
