# Billing: owner decisions (binding)

Read this before SPEC.md and CONTRACTS.md. These come straight from the owner and override
any assumption elsewhere.

## 1. Pricing model: per product

Signup and billing charge per product, matching the marketing site catalog. Prices as reset on
2026-12-07 (section 6):

| Product  | Price                           | Basis                          |
| -------- | ------------------------------- | ------------------------------ |
| CRM      | $49 per user per month          | seats                          |
| Projects | $22 per user per month          | seats (shared count with CRM)  |
| WMS      | $1,329 per warehouse per month  | warehouses                     |
| Pulse    | $169 per organization per month | flat, up to 5 seats            |
| Crew     | $7 per person per month         | people on the floor, 5 minimum |
| Ledger   | $169 per organization per month | flat, up to 5 seats            |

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
