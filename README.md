# University Attendance & Internal Assessment Management System

A production-oriented, modular monolith university ERP built with **Django 5 + DRF + PostgreSQL** and **React + TypeScript + Vite + Tailwind CSS + shadcn/ui**.

## Repository Structure

```text
e:\attadance\
├── backend/
│   ├── config/          # Settings (base, dev, prod, test), URLs, WSGI
│   ├── common/          # Base models, timezone (Asia/Kolkata), error handler, health probes
│   ├── apps/            # Modular monolith Django apps (accounts, academics, students, etc.)
│   └── requirements/    # base.txt, dev.txt
├── frontend/
│   └── src/             # React + TS + Vite + Tailwind + React Query + RHF + Zod
├── docker-compose.yml   # PostgreSQL 16 + Backend + Frontend
└── .env.example
```

## Local Setup

### 1. Environment Variables
```powershell
Copy-Item .env.example .env
Copy-Item frontend\.env.example frontend\.env
```

### 2. Backend (Django + PostgreSQL)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements\dev.txt
python manage.py migrate
python manage.py createsuperuser
python manage.py runserver 8000
```

### 3. Frontend (React + Vite)
```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

## Running Tests

- **Backend (`pytest`):**
  ```powershell
  cd backend
  .\.venv\Scripts\pytest.exe
  ```
  *(Set `TEST_USE_POSTGRES=true` to run the test suite against PostgreSQL instead of the in-memory SQLite fallback.)*

- **Frontend (`Vitest` + React Testing Library):**
  ```powershell
  cd frontend
  npm.cmd test
  ```
