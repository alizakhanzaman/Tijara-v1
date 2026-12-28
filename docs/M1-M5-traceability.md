# Modules 1–5 traceability

The 68 requirements marked "Implemented, verified" for Modules 1–5 in SRS-SDS v1.2, each with its main source file and the check that covers it.

- Source paths are relative to `backend/src/modules/` unless they start with `mobile/`, `ai-service/`, `lib/` or `utils/` (the last two are under `backend/src/`).
- Test names are files in `backend/scripts/`; `scenarios` means `test-module5-scenarios.ts`, with the scenario number.
- **Manual** means no automated test covers it, or only part of it; do the check by hand.

## Module 1 — Administration Control

| ID | Requirement | Main source | Test or check |
|---|---|---|---|
| FR-01 | Administrator secure login | `auth/auth.service.ts` | `test-admin.sh` |
| FR-02 | Retailer sign-up | `auth/auth.service.ts` | `test-auth.sh`, `test-admin.sh` |
| FR-03 | Central retailer database | `admin/admin.service.ts` | `test-admin.sh` |
| FR-04 | View all retailers | `admin/admin.service.ts` | `test-admin.sh`; Manual: console, Retailers tab |
| FR-05 | Approve, reject, suspend or reinstate accounts | `admin/admin.service.ts` | `test-admin.sh`, `test-account-order-controls.ts` [A] [B] |
| FR-06 | System usage tracking | `admin/admin.service.ts` | `test-module1-stats.ts`; Manual: console, Overview tab |
| FR-07 | Unique retailer identifiers | `auth/auth.service.ts` | `test-module1-2.sh` |
| FR-08 | No access to another retailer's data | `utils/tenant.ts` | `test-module3.sh`, `test-module4.sh` |
| FR-09 | Entities identified by retailer | `backend/prisma/schema.prisma` | `test-module3.sh`, `test-module4.sh`, `test-module5.ts` [4] |
| FR-10 | Global knowledge base | `knowledge/knowledge.service.ts`, `knowledge/knowledge.matching.ts` | `test-module1-2.sh`, `test-module5.ts` [1] [5] |

## Module 2 — Retailer Account & Context Management

| ID | Requirement | Main source | Test or check |
|---|---|---|---|
| FR-11 | Account registration | `auth/auth.service.ts` | `test-auth.sh` |
| FR-12 | Secure login | `auth/auth.service.ts` | `test-auth.sh`, `test-admin.sh` |
| FR-13 | Update profile | `retailer/retailer.service.ts` | `test-module2-account.ts`, `test-module1-2.sh` |
| FR-14 | Password reset by email OTP | `auth/auth.service.ts`, `lib/mailer.ts` | Manual: `test-auth-reset.sh` sends a real email |
| FR-15 | Account deletion | `retailer/retailer.service.ts` | `test-module2-account.ts` |
| FR-16 | Business context given to the agent | `agent/agent.service.ts` (`buildContextPrompt`) | Manual: ask the agent the shop's hours |
| FR-17 | Retailer sees only own data | `utils/tenant.ts` | `test-module3.sh`, `test-module4.sh` |
| FR-91 | Guided onboarding | `mobile/lib/screens/onboarding/` | Manual: More → Setup guide, six steps |

## Module 3 — Shop Profiling & Vendor Intelligence

| ID | Requirement | Main source | Test or check |
|---|---|---|---|
| FR-18 | Shop profile | `shop/shop.service.ts` | `test-module3.sh` |
| FR-19 | Vendor profiles | `vendor/vendor.service.ts` | `test-module3.sh` |
| FR-20 | Vendor–product offers | `vendor/vendorProduct.service.ts` | `test-module3.sh` |
| FR-21 | Evaluation weights | `vendor/evaluationConfig.service.ts` | `test-module3.sh` |
| FR-22 | Weighted vendor score | `vendor/scoring.service.ts` | `test-module3.sh` |
| FR-23 | AI vendor recommendation | `vendor/vendorRecommendation.service.ts`, `ai-service/vendors.py` | `test-module3-vendor-rec.ts` [A] [D] [E] |
| FR-24 | Override a recommendation | `vendor/vendorRecommendation.service.ts` | `test-module3-vendor-rec.ts` [C] |
| FR-25 | Shop and vendor data per retailer | `vendor/vendor.service.ts` | `test-module3.sh` |
| FR-26 | Vendor operations limited to owner | `vendor/vendor.service.ts` | `test-module3.sh`, `test-module3-vendor-rec.ts` [B] |

## Module 4 — AI-Powered Catalog & Inventory Control

| ID | Requirement | Main source | Test or check |
|---|---|---|---|
| FR-27 | Product records with cloud images | `product/product.service.ts`, `lib/storage/` | `test-module4.sh` (records); Manual: photo upload |
| FR-28 | Automatic keywords and synonyms | `product/keyword.service.ts` | `test-module-variants.ts` [G]; Manual: product → keywords → Regenerate |
| FR-29 | Update product | `product/product.service.ts` | `test-module4.sh` |
| FR-30 | Delete product (deactivate) | `product/product.service.ts` | `test-module4.sh` |
| FR-31 | Browse, search, filter | `product/product.service.ts` | `test-module4.sh` |
| FR-32 | Stock updated by all orders | `product/stock.service.ts` | `test-module4-manual-order.ts`, `test-module5-phaseD.ts` [C], `test-module5-race.ts` |
| FR-33 | Low-stock notifications | `notification/notification.service.ts` | `test-module4.sh`, `test-module4-low-stock.ts` |
| FR-34 | Two-tier product matching | `agent/matching.service.ts` | `test-module5-phaseC.ts` [A] [B] |
| FR-35 | Real-time stock validation | `agent/order.service.ts` | `test-module5-phaseD.ts` [B], `test-module5-race.ts` |
| FR-36 | Insufficient-stock notification | `notification/notification.service.ts` | `test-module4-oos-notification.ts`, scenarios 5 |
| FR-37 | Inventory per retailer | `product/product.service.ts` | `test-module4.sh` |
| FR-38 | FAISS index saved to disk | `ai-service/semantic.py` | `test-module5-phaseC.ts` [B] |
| FR-83 | Out-of-stock demand notification | `notification/notification.service.ts` | `test-module4-oos-notification.ts`, scenarios 5 |
| FR-92 | Product variants | `product/product.service.ts` | `test-module-variants.ts` [A] [B] |

## Module 5 — AI-Driven Autonomous Order Processing

| ID | Requirement | Main source | Test or check |
|---|---|---|---|
| FR-39 | WhatsApp and Instagram connection | `webhook/webhook.service.ts`, `agent/agent.outbound.ts` | scenarios 12 (inbound); Manual: real chats on both channels |
| FR-40 | Multi-turn sessions | `agent/agent.service.ts` | `test-module5.ts` [3], scenarios 6 |
| FR-41 | Multilingual entity recognition | `ai-service/main.py` | `test-module5-phaseC.ts` [C], scenarios 2, `eval-ai-accuracy.ts` |
| FR-42 | Semantic product search | `agent/matching.service.ts`, `ai-service/semantic.py` | `test-module5-phaseC.ts` [B], `eval-ai-accuracy.ts` |
| FR-43 | Stock check before drafting | `agent/order.service.ts` | `test-module5-phaseD.ts` [B], scenarios 5 |
| FR-44 | Insufficient stock while drafting | `agent/order.service.ts`, `agent/crosssell/copurchase.service.ts` | `test-module5-phaseD.ts` [B], `test-module5-crosssell-upsell.ts` |
| FR-45 | Draft order sent for confirmation | `agent/order.service.ts` | `test-module5-phaseD.ts` [A], scenarios 2 |
| FR-46 | Reply classification | `ai-service/main.py`, `agent/agent.service.ts` | `test-module5-phaseD.ts` [L], scenarios 3 and 4 |
| FR-47 | Order finalised on confirmation | `agent/order.service.ts` | `test-module5-phaseD.ts` [C] [D] [E], scenarios 3 |
| FR-48 | Automatic stock deduction | `product/stock.service.ts` | `test-module5-phaseD.ts` [C], `test-module5-race.ts`, scenarios 3 |
| FR-49 | Confirmation message | `agent/order.service.ts` | `test-module5-phaseD.ts` [H]; Manual: arrives on the phone |
| FR-50 | Cancellation intent | `agent/agent.service.ts` | `test-module5-phaseD.ts` [F] [I], scenarios 4 and 9 |
| FR-51 | Order status lifecycle | `agent/order.service.ts` | `test-module5-phaseD.ts`, scenarios 3 and 9 |
| FR-52 | Order channel recorded | `agent/order.service.ts` | `test-module4-manual-order.ts`, `test-module5-phaseD.ts` [C] |
| FR-53 | Interaction log and order history | `conversation/conversation.service.ts`, `order/order.read.service.ts` | `test-module5.ts` [1] [2] (logs), `test-module4-manual-order.ts` (history), `test-account-order-controls.ts` [E] (search and filters) |
| FR-54 | Orders and sessions per retailer | `agent/agent.service.ts` | `test-module5.ts` [4], `test-module5-phaseD.ts` [G], scenarios 11 |
| FR-55 | Stay on the shop's business | `agent/agent.service.ts` (`buildContextPrompt`) | Manual: send an off-topic message |
| FR-56 | Recognise returning customers | `agent/agent.service.ts` | `test-module5.ts` [3] |
| FR-57 | Draft expiry | `agent/order.service.ts`, `agent/timings.ts` | `test-module5-phaseD.ts` [K] |
| FR-58 | One active session per customer | `agent/agent.service.ts` | `test-module5.ts` [3] |
| FR-84 | Cancellation window after ordering | `agent/order.service.ts`, `retailer/retailer.service.ts` | scenarios 9; Manual: More → Agent settings |
| FR-85 | Self-service channel connection | `channel/channel.service.ts` | Manual: needs real Meta credentials |
| FR-86 | Manual order | `order/order.write.service.ts` | `test-module4-manual-order.ts` |
| FR-93 | Variant resolution | `agent/matching.service.ts` | `test-module-variants.ts` [C]–[F], scenarios 6 |
| FR-94 | Image orders | `agent/agent.media.ts`, `ai-service/main.py` | `test-module5.ts` [8] [9], scenarios 8; Manual: real photo on WhatsApp |
| FR-95 | Unit-aware orders | `agent/units.ts` | `test-module5-units.ts`, scenarios 7 |
| FR-96 | Share the catalogue | `agent/catalog.service.ts`, `agent/crosssell/offers.service.ts` | `test-module5-catalog.ts`, scenarios 10 |

## Notes

1. The two gaps recorded earlier are closed (26 December 2026): order search and filters (FR-53) and reinstating a suspended retailer (FR-05). Added with them: cancelling an order or draft from the app (UC-31), "Remember me" and the failed-login limit (UC-02), and recording the approver and emailing the retailer (UC-08). All are covered by `test-account-order-controls.ts`. The full project at `D:\Tijara` has the same changes.
