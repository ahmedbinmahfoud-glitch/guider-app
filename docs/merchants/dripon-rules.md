# Drip On — merchant rules for the bot

Decided by Ahmed (owner). Block 1 moves these into Drip On's store config and product
`metadata`; until then this file is the source of truth. Every rule must give the same
answer every time: the regression set checks consistency, not just correctness.

## Brewing: grind and water temperature (decided 2026-10-06)
- Grind and water temperature are tuned together to reach the target acidity, fruitiness and aroma.
- Default starting point for V60 (hot or iced): **grind 5, water 92 °C**.
- Steps (Ahmed, 2026-12-03): **one step, then taste; add another step if there is no difference.** Two steps at once only when the customer describes a big problem (very sour, or the brew drains very fast); with very sour also raise the water 2 °C.
- Sour or sharp (under-extracted): grind finer. Bitter, astringent or dry (over-extracted): grind coarser.
- Taste after each change; change one thing at a time if the customer is still unsure.
- Device settings (Ahmed, 2026-12-03, all stores): no number for any grinder or machine unless it comes from approved data (this file, the playbook, a product's `brew_tip`) for that device and that brew method; otherwise direction only (finer/coarser) with a description. "Grind 5" is approved only for V60 on the Fellow Ode Gen 2.
- Grinder scales differ. "Grind 5" is the Fellow Ode Gen 2 scale. For any other grinder (Comandante, Kingrinder, Timemore, machine grinders), describe the target ("medium-fine, like table salt") and do not invent a number for that grinder.

## Discount codes (decided 2026-10-06)
- If a code is active, give it.
- If no code is active, decline warmly, without promising future codes.
- If the customer insists, hand off to customer service on WhatsApp: +966 54 911 1266 (`https://wa.me/966549111266`).
- Status 2026-10-08: no code is active. D10, EID25 and EID20 have all ended. The kilo discount ended too.

## Contacts (confirmed by Ahmed 2026-10-07, both shown in the store)
- Customer service WhatsApp: +966 54 911 1266 (`https://wa.me/966549111266`).
- Wholesale sales WhatsApp: +966 54 414 1466 (`https://wa.me/966544141466`). Qualified wholesale leads go here, never to customer service.
- The bot never invents a code. Active codes come from the store config (later from Salla's coupons API, which needs the Marketing read scope the private app doesn't have yet).

## Price objections (from Ahmed's rating, 2026-10-06)
- Explain why a premium lot costs more before switching (e.g. Caldas: Colombian, extended-drying processing, high fruitiness).
- Then offer several classic, economical lots: Colombian Hacienda, Ugandan Rwenzori, El Salvador, Ethiopian Hambela. Only in-stock ones.

## "I liked X, what else?" (from Ahmed's rating, 2026-10-06)
- Name the pattern (Cotton Candy → anaerobic lots), say how many the store carries (~10), list the in-stock ones.
