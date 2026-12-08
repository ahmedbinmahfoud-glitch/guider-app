# Drip On holdout — design (started 2026-12-08, Ahmed's decision)

## What runs
- Unit: visitor (device). Each device keeps a fixed random bucket 0–99 (`localStorage guider_hb`) and a visitor id (`guider_vid`).
- Env `HOLDOUT=676367158:20:h1` → test `h1`, **20% control**: bucket < 20 never sees the widget; 80% treatment sees it as today.
- A device keeps its first arm for the whole test. Devices that opened `?guider=test` are `forced` (always shown, left out).
- Control is still identified on every page (buyers log in at checkout, the thank-you page carries the customer id), so its orders join.
- Table `holdout_visitors` (one row per visitor + session). Readout: `select * from holdout_report('676367158','h1');`
  - conversion = visitors linked to a customer with an order after the visitor's first exposure / visitors
  - basket value = average order amount; revenue per visitor = the two combined
  - dropped: canceled/restored orders, the owner's orders, customers seen in both arms (two devices)
- Stop: remove `HOLDOUT` from production env and redeploy; everyone sees the widget again.

## Why 20% and how long (November 2026 numbers)
519 orders, 468 buyers, ≈ 25K visits (Ahmed's figure; the test measures it in week 1), 285 chat sessions, 37 orders attributed to the bot, AOV 230 SAR (SD 185).

Visitor conversion ≈ 1.9%. The most the bot can move store conversion is if every attributed order were caused by it: +7.1%. For 80% power at 5%:

| Control share | Visitors needed (bot effect = all 37 orders) | Months | If half of them are caused |
|---|---|---|---|
| 50% | 326K | ≈ 13 | ≈ 52 |
| 20% | 510K | ≈ 20 | ≈ 82 |
| 10% | 906K | ≈ 36 | — |

Smallest effect the 20% test can see: after 3 months ≈ +18% conversion, after 6 ≈ +13%, after 12 ≈ +9%. Basket value: after 6 months ≈ ±24 SAR (10%), while the bot touches ~7% of orders.

Conclusion: at Drip On's traffic no visitor-level ratio gives a meaningful conversion number within a year. 20% was chosen over 50% because both are long; 20% withholds the bot from fewer people (upper bound lost: ≈ 7 orders/month) and still catches a large effect or harm.

## Readings
- 2026-12-15: health only (split ≈ 20/80, visitors per arm, buyers linked to an arm, real monthly visitors → recompute duration).
- Monthly from 2027-01-08: per-arm numbers with a 95% interval; no decision unless the interval excludes zero.
- 2027-03-08: first read that can show something (only a ≥ 18% effect or harm).

## The design that answers in months (decision for Ahmed)
Holdout among shoppers who open the chat: 285 openers/month, 13% of them buy after chatting. If half of that is caused by the bot (13% vs 6.5%), ≈ 300 openers per arm are enough: ≈ 2 months at 50/50, ≈ 3 months at 20% control. Cost: those control shoppers ask and get a "contact the store" answer instead of the bot.
