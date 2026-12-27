# Tijara — Modules 1–5 edition

Multi-tenant, AI-powered retail management for small retailers in Pakistan. Customers order on WhatsApp or Instagram in English, Urdu or Roman Urdu; the AI agent understands the message, checks stock, drafts the order, and confirms it.

**This repository contains Modules 1–5 of Tijara. Modules 6–9 are not part of this repository.**

| Module | What it covers |
|---|---|
| 1 Administration Control | Retailer approval, platform stats, knowledge base (web console) |
| 2 Retailer Account & Context | Sign-up, login, password reset, profile, onboarding |
| 3 Shop & Vendor Intelligence | Shop profile, vendors, scoring, AI vendor recommendation |
| 4 Catalog & Inventory | Products, variants, stock ledger, alerts, manual orders |
| 5 AI Order Processing | WhatsApp and Instagram order agent |

## Parts

| Folder | Technology | Address |
|---|---|---|
| `backend/` | Node.js, Express, Prisma, MySQL 8 | `http://localhost:4000` |
| `ai-service/` | Python 3.12, FastAPI, Gemini, FAISS | `http://127.0.0.1:8001` |
| `admin-dashboard/` | Static page served by the backend | `http://localhost:4000/console/` |
| `mobile/` | Flutter (Android app "Tijara M1-M5") | – |

Databases: `tijara_m1_m5` for the app and `tijara_m1_m5_test` for automated tests.

## First-time setup

```powershell
cd backend
npm ci
npx prisma generate

cd ..\ai-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -c constraints.txt

cd ..\mobile
flutter pub get
```

`backend/.env` and `ai-service/.env` hold the settings and keys and are not in git.

Daily start-up: see `how to run.txt`.

## More

- `docs/M1-M5-traceability.md`: each requirement, its code and its test
- `docx/`: scope, SRS, ERD and diagrams of the full system
