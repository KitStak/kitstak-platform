# Billing: owner decisions (binding)

Read this before SPEC.md and CONTRACTS.md. These come straight from the owner and override
any assumption elsewhere.

## 1. Pricing model: per product

Signup and billing charge per product, matching the marketing site catalog. Prices as reset on
2026-12-07 (section 6):

| Product  | Price                          | Basis                          |
| -------- | ------------------------------ | ------------------------------ |
| CRM      | $49 per user per month         | seats                          |
| Projects | $22 per user per month         | seats (shared count with CRM)  |
| WMS      | $1,329 per warehouse per month | warehouses                     |
| Pulse    | $169 per organization per month| flat, up to 5 seats            |
| Crew     | $7 per person per month        | people on the floor, 5 minimum |
| Ledger   | $169 per organization per month| flat, up to 5 seats            |

Two or more products: 20% bundle discount on every product but the largest (section 6). Billed
yearly: 15% off. The owner chose this model for self serve signup, so these prices are not
placeholders.

## 2. Stripe account state (KitStak LLC, live mode, read on 2026-11-23)

- Old tier products exist and stay untouched: Starter ($800/mo, $8,160/yr), Professional
  ($1,800/mo, $18,360/yr), Enterprise ($3,500/mo, $35,700/yr), plus an inactive $1 smoke test.
  The new flow must never match or reuse them. Find prices by `lookup_key` only, never by name.
- No paying customers. One canceled internal test subscription with metadata
  `org_id` and `plan_key`.
- Only the live account is connected. There is no sandbox.

## 3. New products are created in the live account

The orchestrating session creates the new products and prices in live mode through the Stripe
connector, straight from the mapping in CONTRACTS.md. So CONTRACTS.md must define, exactly:

- product names, and a `kitstak_module` metadata value per product
- one `lookup_key` per price (monthly and yearly for each product)
- how the 20% bundle discount and the 15% yearly discount are modeled in Stripe (coupon ids or
  yearly prices), with integer cent amounts that match the shared quote function to the cent
- tax code and tax behavior

The setup script in the lifecycle lane must be idempotent against these same lookup keys, so
running it after the connector has created them changes nothing.

## 4. Old webhook is replaced at go live

A live webhook endpoint sends `checkout.session.completed` and
`customer.subscription.created|updated|deleted` to a Supabase Edge Function
(`.../functions/v1/stripe-webhook`), described as the only writer of billing state. The Portal
webhook replaces it at go live, not before. GO-LIVE.md must include the step: enable the Portal
endpoint, confirm events flow, then disable the Supabase endpoint. Nothing in this build may
disable it earlier.

## 5. Unchanged

- Free trial, no card (14 days; 30 days with the WMS since section 6).
- The test gateway is for local and non production only.

## 6. Price reset (owner, 2026-12-07)

The owner judged the November prices far under the value of the apps (the WMS was about 6x
cheaper than Logiwa, which it was modeled on) and set these rules:

- **Level.** Every price sits about 39% under the stack a buyer would assemble from other vendors
  (Logiwa Growth for the WMS, Pipedrive for the CRM, Asana for Projects, Deputy for Crew, BILL for
  Ledger). The reference team (5 users, 1 warehouse, 10 people on the floor, every app, monthly)
  pays $1,939.40 per month against about $3,180 for that stack.
- **Bundle.** 20% off every app in the plan except the anchor: the app with the largest monthly
  list amount (unit price x units), ties to the first in PRODUCT_IDS order. Before, every app got
  20% off, so adding a $4 app took $70 off the WMS. Modeled in Stripe with the same `_bundle`
  prices: the anchor item uses its list price, the others their bundle price. When the anchor
  changes (seats grow past the WMS line, for example), both items swap prices in one update.
- **Crew minimum.** Crew charges for at least 5 people ($35 per month).
- **WMS trial.** A trial with the WMS in it lasts 30 days. Without it, 14.
- **Warehouse staff.** A member whose org role is only `warehouse` signs in to the WMS and Crew and
  uses no seat, so a warehouse that adds the CRM does not pay CRM seats for its floor staff.
- **Later, not now.** WMS volume tiers (by orders per month) once the WMS is stable, a price per
  extra seat for Pulse and Ledger, and seats counted per app. The old Starter, Professional and
  Enterprise prices in Stripe are to be archived (no subscription uses them).

## 7. Tiered pricing (owner, 2026-12-07)

The owner replaced the per user prices with tiers the same day as section 6. Section 6 still holds
for the bundle rule, the WMS trial and warehouse staff; its Crew minimum and its "later" list are
replaced by this section.

- **Tiers.** Every app priced by count has three tiers and a price per unit past a tier:

  | App | Starter | Team | Business | Each extra |
  |---|---|---|---|---|
  | CRM | 5 users, $49 | 15 users, $100 | 35 users, $200 | $6 per user |
  | Projects | 5 users, $49 | 15 users, $100 | 35 users, $200 | $6 per user |
  | Pulse | 5 users, $179 | 15 users, $250 | 35 users, $375 | $9 per user |
  | Ledger | 5 users, $179 | 15 users, $250 | 35 users, $375 | $9 per user |
  | Crew | 10 people, $35 | 50 people, $150 | 150 people, $300 | $3 per person |

  The owner proposed Projects at $250 for 35 and Pulse and Ledger topping out at 30 users; they were
  aligned to the other apps (35 users, Projects $200) so every per user app has the same ladder.
- **Always the cheapest.** A count pays the cheapest of "tier price + extra units x unit price" over
  the three tiers (`tierFit`), so adding one person never jumps the bill and a team is moved up a
  tier as soon as that is cheaper. Above Business the unit price keeps adding. Above 100 users (or
  500 Crew people) the screens add "Talk to us"; self serve still works up to the old maximums.
- **Pulse and Ledger are per user.** No longer a flat price for 5 seats. They use the plan's seat
  count like the CRM.
- **WMS.** Still $1,329 per warehouse. Each warehouse includes 10,000 shipped orders a month, pooled
  across the org's warehouses. Every started block of 10,000 more is $500, added to the next bill and
  never discounted. The owner gets an email at 80% of the allowance.
- **Stripe.** A tiered app's 4 prices (monthly, yearly, each with a bundle twin) are graduated tier
  prices. `listPriceSteps` turns the tiers into the steps Stripe bills, and `stripe:setup check`
  compares them step by step, so Stripe and the quote cannot differ. The yearly (15% off) and bundle
  (20% off) prices scale every step; every step is whole dollars, so every amount is whole cents.
- **Reference team.** 5 users, 1 warehouse, 10 people, every app, monthly: $1,820 list, $1,721.80
  with the bundle (the WMS is the anchor).
- **CRM Starter.** The recommendation was $99 for 5 users; the owner's $49 stands until they change it.
