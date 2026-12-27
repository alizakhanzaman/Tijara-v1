# Tijara SRS/SDS diagrams – v2

Open any file in draw.io with **File → Open from → Device**. Multi-page files have one tab per page.
Every file passed the quality gates: the XML parses, IDs are unique, every edge's source and target exist, no box is outside its page, and no two boxes partly overlap (full containment, such as packages and swimlanes, is allowed).

**Verification source.** The first version was checked against `CLAUDE.md`. The update of 2026-12-26 checked the changed parts against the code.

## Update of 2026-12-27 (password reset codes)

A reset code now stops working after 5 wrong tries. SEQ-13 counts each try before the code is checked, STATE-Password-Reset-OTP ends the code after 5 wrong tries, and Class-Whole and ERD-Whole show the new `attempts` field. The pictures were exported again for the SRS/SDS (Figures 9, 10, 18, 35 and 39).

## Update of 2026-12-26 (matches the code and SRS/SDS v1.3)

All note boxes were removed, and every page was checked against the code of the Modules 1–5 edition and exported again for the SRS/SDS (Figures 1–42, 50 and 51).

| Diagram | What changed |
|---|---|
| All | Note boxes removed. Action boxes in the sequence diagrams are now grey, so they do not look like notes. |
| CTX, ARCH, CMP, DEP, UseCase, SEQ-01, SEQ-13 | Email service is Gmail SMTP; SendGrid is only the fallback. |
| UseCase | Reinstate Retailer Account, Send Account Email, and Cancel Order or Draft (retailer) added. |
| Class-Whole, ERD-Whole | LoginThrottle / login_throttles and Retailer.approvedByAdminId / approved_by_admin_id added. |
| SSD-System-Sequence | Remember Me, change of account status, and retailer cancellation added. |
| SEQ-01 | Reinstate, recorded approver, account emails. |
| SEQ-02 | Failed-login limit (429) and Remember Me (30-day session). |
| SEQ-13 | Wrong, expired, used and replaced codes give one message; the reset ends sessions and clears the login lock. |
| ACT-Order-Lifecycle, ACT-Retailer-Onboarding, STATE-Draft-Order, STATE-Retailer-Account | Retailer cancellation, SUSPENDED → APPROVED, account emails. |
| NAV-Retailer, NAV-Admin | Welcome screen, Remember me, order search and cancel, Reinstate. |

## Update of 2026-10-22 (readability pass, inserted into SRS-SDS v1.1)

All diagrams now use the same style as the context diagram: box text 14–16 px, edge labels 13 px, lines 1.6–2 px. Every page was rendered and checked for lines that cross boxes and for overlapping text.

| Diagram | What changed |
|---|---|
| ERD-Whole (5 pages) | Redrawn with routed lines (no line passes through a table). Missing links added: orders → retailers, orders → agent_sessions, draft_orders → customers, retailers → bundles / orders, the second vendor link (overridden_vendor_id, dashed) and style_templates → marketing_content (dashed). No table is left unlinked. |
| Class-Whole (4 pages) | Redrawn. Every class is linked (Shop, VendorEvaluationConfig, ProductVectorIndex, AuthSession, OTPVerification, ProductPerformance, ForecastModel, Bundle, StyleTemplate, AnalyticsService were unlinked). Multiplicities on every association; composition and generalization kept; two broken edges removed. |
| UseCase (5 pages) | Redrawn so that no actor line crosses an ellipse. New helper use cases where a system actor needs its own end point: Send OTP Email (Gmail SMTP), Generate Recommendation Justification, Generate AI Captions & Images, Generate Restocking Justification (Gemini). |
| ARCH, CMP, DEP | Redrawn with routed lines; FAISS link in the component diagram fixed; planned production linked to the development host. |
| SSD-System-Sequence | Split into 3 pages (onboarding and shop setup, customer ordering, insights and administration) and re-spaced so labels do not collide. |
| ACT-Retailer-Onboarding-and-Approval | Rebuilt: the earlier file had no arrows at all. |
| ACT-Customer-Message-to-Order, ACT-Demand-Forecasting | Overlapping labels and shared line segments fixed; empty second page removed. |
| STATE-* (4) | More space between states so labels do not touch arrows; developer notes ("confirm it", "check the enum") removed from the diagrams (the assumptions stay listed below). |
| NAV-Retailer-Navigation | Redrawn; lines no longer cross the account boxes or the More-tab group. |
| SEQ-01 … SEQ-13 | Font and line-weight pass only. |

## Diagram list

| File | Pages | Template section (SRS-SDS v1.1) | Actors / participants | Flows shown | Modules | Proof (code files per CLAUDE.md) |
|---|---|---|---|---|---|---|
| CTX-Context-Diagram | 1 | 2.1 Product Perspective (Figure 1) | Admin, Retailer, Customer, Meta, Gemini, Cloudinary, Email service (Gmail SMTP) | Level-0 data flows | All | webhook.controller.ts, lib/storage, mailer |
| UseCase | 5 | 3.2.1 Use Case Specification (Figure 2 = page 0; pages 1–4 follow) | Administrator, Retailer, Customer, AI Agent, Meta, Gemini, Email service (Gmail SMTP) | Overview + include/extend per module group | M1–M9 | modules/* routes |
| ARCH-Architecture | 1 | 4.2 Architectural Design (box-and-line) | Retailer app, Admin Console, Core API, AI service, data tier, externals | REST, internal REST, Prisma, webhooks | All | src/app.ts, admin-dashboard/index.html, ai-service/main.py |
| DEP-Deployment | 1 | 4.2 Deployment view / 5.5 Deployment | Customer phone, Meta, ngrok, Android phone, Admin browser, dev host, externals | Ports 4000 / 8001 / 3306, adb reverse, tunnel | All | backend/.env (AI_SERVICE_URL :8001), app.ts static mounts |
| CMP-Component | 1 | 4.3.6 Component Diagram | Components with IRestAPI, IWebhook, IAIService | Provided / required interfaces | All | modules/*, lib/storage, agent.aiClient.ts |
| Class-Whole | 4 | 4.3.2 Class Diagram (page 1 overview; pages 2–4 detail) | Domain classes + «service» classes | Associations, composition, generalization | Overview M1–M9; detail M1–M5 | modules/auth, admin, knowledge, retailer, vendor, product, agent, order |
| ERD-Whole | 5 | 4.4 Data Design (page 1 in the chapter; pages 2–4 detail; page 5 appendix) | All tables | PK/FK, crow's foot | Overview M1–M9; detail M1–M5 | prisma/schema.prisma, migrations |
| SSD-System-Sequence | 3 | 4.3.3 Sequence Diagrams (system sequence) | Administrator, Retailer, Customer, Tijara | Black-box interactions | All | – |
| SEQ-01 … SEQ-13 | 1 each | 4.3.3 Sequence Diagrams (design level) | See each title | See each title | See table below | See table below |
| ACT-Customer-Message-to-Order | 1 | 4.3.4 Activity Diagrams | Customer, System, Retailer | Message → draft → confirm | M4, M5 | agent.service.ts, order.service.ts |
| ACT-Retailer-Onboarding-and-Approval | 1 | 4.3.4 Activity Diagrams | Retailer, System, Administrator | Register → approve/reject → onboarding | M1, M2, M5 | auth, admin, onboarding_wizard_screen.dart |
| ACT-Order-Lifecycle | 1 | 4.3.4 Activity Diagrams | Customer, System, Retailer | Confirm, manual order, cancellation window | M4, M5 | order.service.ts, order.write.service.ts |
| ACT-Demand-Forecasting | 1 | 4.3.4 Activity Diagrams | Retailer, Core API, AI service | Open → stale → retrain; Refresh; restock advice | M9 | modules/forecasting, ai-service/forecasting.py |
| STATE-Draft-Order-and-Order | 1 | 4.3.5 State Diagrams | Draft / Order | PENDING → CONFIRMED / CANCELLED / EXPIRED | M5 | order.service.ts |
| STATE-Retailer-Account | 1 | 4.3.5 State Diagrams | Retailer account | PENDING → APPROVED / REJECTED / SUSPENDED / deactivated | M1, M2 | admin routes, retailer.service.ts |
| STATE-Password-Reset-OTP | 1 | 4.3.5 State Diagrams | OTP | issued → used / expired | M2 | auth.service.ts, lib/otp |
| STATE-Product-Bundle | 1 | 4.3.5 State Diagrams | Bundle | pending → active ↔ inactive; reject = delete | M8 | modules/bundle |
| NAV-Retailer-Navigation | 1 | 4.5 Human Interface Design (navigation flow) | Retailer | Login → onboarding → 5-tab shell → details | All retailer screens | mobile/lib/router.dart, screens/app_shell.dart, more_screen.dart |
| NAV-Admin-Console-Navigation | 1 | 4.5 Human Interface Design (navigation flow) | Administrator | Login → Overview / Retailers / Knowledge base | M1 | admin-dashboard/index.html |

### Sequence diagrams

| File | Use cases / FRs | Participants | Proof |
|---|---|---|---|
| SEQ-01 Registration and Approval | UC-01, UC-08; FR-02, FR-05, FR-11 | Retailer, Administrator, Flutter App, Admin Console, Gateway, Auth & Admin service, MySQL | POST /auth/register/retailer; PATCH /admin/retailers/:id/{approve,reject,suspend,reinstate} |
| SEQ-02 Login | UC-02; FR-01, FR-12 | Retailer/Admin, client, Gateway, Auth service, MySQL | POST /auth/login |
| SEQ-03 Customer Order: Draft | UC-35; FR-39–45 | Customer, Meta, Webhook handler, AI Agent module, AI service, Gemini, MySQL | webhook.service.ts (ack first), agent.service.ts, matching.service.ts, /extract-order-intent, /match-product |
| SEQ-04 Confirm / Modify / Reject | UC-33, UC-34; FR-46–51, FR-57 | same as SEQ-03 | order.service.ts finalizeDraft, addMatchesToExistingDraft, removeLinesFromDraft |
| SEQ-05 Cancel after confirmation | FR-84 | Customer, Meta, Webhook handler, AI Agent module, MySQL | isOrderCancellationRequest, cancelConfirmedOrder |
| SEQ-06 Vendor recommendation | UC-21; FR-22–24 | Retailer, App, Gateway, Vendor service, AI service, Gemini, MySQL | vendorRecommendation.*, /recommend-vendor |
| SEQ-07 Marketing content generation | UC-56; FR-63–65 | Retailer, App, Gateway, Marketing service, AI service, Gemini, Cloudinary, MySQL | marketing.service.ts, /generate-caption, /generate-image, IMAGE_GEN_MODE |
| SEQ-08 Bundle generation and approval | UC-63; FR-70, FR-89 | Retailer, App, Gateway, Bundling service, AI service, MySQL | suggestion.service.ts, POST /bundles/:id/{approve,reject,reactivate} |
| SEQ-09 Demand forecast | UC-66, UC-70; FR-78, FR-79 | Retailer, App, Gateway, Forecasting service, AI service, MySQL | GET /forecasting/:id (is_stale), POST /forecasting/train/:id |
| SEQ-10 Admin knowledge-base update | UC-11; FR-10 | Administrator, Admin Console, Gateway, KB service, MySQL, AI Agent module | /admin/knowledge-base, knowledge.matching.ts |
| SEQ-11 Restocking recommendation | UC-76; FR-80, FR-81 | Retailer, App, Gateway, Forecasting service, AI service, Gemini, MySQL | POST /forecasting/:id/recommend, /interpret-forecast |
| SEQ-12 Manage and share marketing content | FR-65–68, FR-88 | Retailer, App, Gateway, Marketing service, Cloudinary, MySQL, phone OS | PATCH/GET/DELETE /marketing/content/:id, instagram_story.dart |
| SEQ-13 Password reset (OTP) | UC-05; FR-14 | Retailer, App, Gateway, Auth service, MySQL, Email service (Gmail SMTP) | POST /auth/forgot-password, /auth/reset-password |

## What changed from the earlier diagrams (Diagram.txt)

| Diagram | Change |
|---|---|
| Architecture | Admin screens removed from the Flutter app; separate **Admin Console (web, /console)**. AI Agent moved into the Core API (M5). The AI tier is shown as stateless endpoints. **Job Scheduler removed**, replaced by lazy checks (described in the SRS text). Email → Gmail SMTP (SendGrid fallback). Ports added. |
| Component | Agent Orchestrator and the IToolAPI callback removed from the AI service. AI Agent (M5) inside Core API. Single IAIService interface. Webhook Handler provides IWebhook. Admin Console component added. "Notification & Scheduler" removed. |
| Deployment | "Hosting Environment (to be confirmed)" → **Development host** with Node :4000 (also /console, /uploads), Python :8001, MySQL :3306, FAISS files. ngrok tunnel, adb reverse, admin browser and the email service added. Scheduler artifact removed. Production shown dashed as "Planned production". |
| Retailer navigation | 8-box dashboard hub replaced by the **5-tab bottom bar** (Home, Catalog, Orders, Chats, More). The rest sits under More. 6-page onboarding wizard. |
| Admin navigation | Now Login → Overview / Retailers / Knowledge base. AI Agent Settings, My Account and the forgot-password chain removed (they do not exist in the console). |
| Account state | REVOKED → **REJECTED** (approve / reject / suspend routes). Deletion shown as DEACTIVATED (is_active = false, PII anonymised). |
| Bundle state | REJECTED state removed: rejecting an AI suggestion **deletes** it. INACTIVE → ACTIVE (reactivate) added. |
| Order state | "no reply for 30 min" → "expiry passed – checked on the customer's next message"; modify = add / remove items in the same draft. |
| Forecast activity | Scheduler start removed. Starts when the retailer opens the forecast (stale → auto-retrain) or taps Refresh (always retrains). |
| SEQ-01 Registration/Approval | Admin uses the Admin Console lifeline. Routes POST /auth/register/retailer and PATCH …/approve \| /reject. Approval email added on 2026-12-26. |
| SEQ-02 Login | Client = Flutter App or Admin Console. Failed-attempt count and Remember Me are shown (built on 2026-12-26). |
| SEQ-03/04/05 Customer order | Orchestrator, Order/Inventory service and NER lifelines merged into one **AI Agent module (Core API)** that writes to MySQL itself. NER/intent and semantic match are calls to the AI service, which calls Gemini. Webhook acks 200 first. Order replies are templated, not Gemini. Draft saved as DraftOrder. Cancellation detection is deterministic (no AI call). |
| SEQ-06 Vendor recommendation | Vendor service calls AI service /recommend-vendor for the justification only. Real routes. Relative 0–100 score note. |
| SEQ-07 Marketing | Reference-image upload branch removed. Catalog photo, brand colour and logo are loaded. Captions via Gemini. Images = Pillow composite; Gemini only when IMAGE_GEN_MODE = gemini. PENDING → PROCESSING → COMPLETED / FAILED. |
| SEQ-08 Bundles | "set REJECTED" → delete bundle. Real routes. Part 3 deactivate / reactivate added. |
| SEQ-09 Forecast | Replaces "Run forecast" + "Scheduled Model Retraining" with **open → stale → auto-retrain** plus manual Refresh. |
| ACT-Customer-Message-to-Order, SSD | "30-min timer" wording replaced by the lazy expiry check. |
| ACT-Onboarding | Revoke / REVOKED → Reject / REJECTED. |
| SEQ-13 Password reset | Email Service = Gmail SMTP; actor User → Retailer. |
| Use case | Scheduler actor removed (expiry = include of Process Customer Order; retrain = extend of Run Demand Forecast). User generalization removed (admin console has no password reset). Email → Gmail SMTP. |
| ERD | Single whole-system keys-only page (A3) plus 3 core detail pages and an appendix page. Removed tables that are not in the system: ai_agent_configs, sales_analytics, vendor_analytics. |
| Class | Whole-system overview with packages plus 3 detail pages with operations taken from the backend service methods. |

Unchanged apart from wording: SSD, password-reset OTP state, order lifecycle activity.

## Scope rule (ERD and class detail pages)

Structure is 100 % (every table and class appears on the overview pages); detail pages show about 65 % of the columns. Left out of the detail pages (see the data dictionary, Table 146): product variants (parent_product_id, is_variant_parent, variant_*), live discounts (discount_*), retailer branding (brand_*), image orders (message_type, media_ref), the promotion lifecycle and the onboarding-wizard internals.

## Assumptions (check against the code)

1. **AccountStatus enum** is PENDING / APPROVED / REJECTED / SUSPENDED (from CLAUDE.md routes and the admin status filter). Check `schema.prisma`.
2. **SUSPENDED → APPROVED** is confirmed in the code (`PATCH /admin/retailers/:id/reinstate`).
3. **Account deletion** leaves account_status unchanged and sets User.is_active = false. The DEACTIVATED box is drawn as a state for clarity.
4. The admin console has **no password reset** (CLAUDE.md: it reuses /auth/login and /admin/*).
5. Column names and types in the ERD come from the CLAUDE.md descriptions and the earlier ERD. Exact Prisma field names (for example `recorded_at` vs `created_at`) may differ.
6. Service and method names on the class detail pages come from CLAUDE.md (e.g. registerRetailer, finalizeDraft, cancelConfirmedOrder, matchMention, applyStockChangeTx). Private helper names are representative.
7. The `ai_knowledge_base` header table is kept from the earlier ERD (CLAUDE.md mentions a single global KB with a version counter and updated_by).
8. On login the retailer app lands on the Home tab and the admin console on the Overview tab.
9. The FORECAST_ALERT threshold is 5 days (FORECAST_ALERT_WINDOW_DAYS default).

## CLAUDE.md versus code

Two places where CLAUDE.md itself is inconsistent:
- The Phase B description says outbound sending is a log-only stub, but the Phase D section says the real WhatsApp and Instagram send is live. The diagrams follow Phase D.
- The old SRS use cases UC-50 and UC-70 had a Scheduler actor, but CLAUDE.md says there is no scheduler. The diagrams follow CLAUDE.md.
