# University Attendance & Internal Assessment Management System

A production-oriented, modular monolith university ERP built with **Node.js + Fastify + TypeScript + Prisma (PostgreSQL / SQLite)** and **React + TypeScript + Vite + Tailwind CSS + shadcn/ui**.

## Repository Structure

```text
e:\attadance\
├── backend-node/        # Fastify 5 + TypeScript + Prisma API, RBAC, session/JWT auth & exports
│   ├── prisma/          # SQLite dev schema + generated PostgreSQL schema
│   ├── scripts/         # PostgreSQL schema sync helper
│   ├── src/
│   │   ├── common/      # Pagination, error handler, IST timezone, request context
│   │   ├── config/      # Typed environment & cookie/CORS/CSRF configuration
│   │   ├── db/          # Prisma client & partial unique index bootstrap
│   │   ├── modules/     # Modular monolith domain modules (accounts, attendance, etc.)
│   │   └── cli/         # createsuperuser & E2E seed CLI scripts
│   └── tests/           # Vitest integration & security test suites
├── frontend/
│   ├── e2e/             # Playwright desktop & mobile responsiveness/E2E specs
│   └── src/             # React + TS + Vite + Tailwind + TanStack Query + RHF + Zod
├── docs/                # Production deployment, backup & recovery guide
├── scripts/             # PostgreSQL backup/restore scripts (.ps1 / .sh)
├── docker-compose.yml   # PostgreSQL 16 + Node.js Fastify Backend + Nginx Frontend
└── .env.example
```

## Local Setup

### 1. Environment Variables
```powershell
Copy-Item .env.example .env
Copy-Item backend-node\.env.example backend-node\.env
Copy-Item frontend\.env.example frontend\.env
```

### 2. Backend (Node.js + Fastify + Prisma)
```powershell
cd backend-node
npm.cmd install
npm.cmd run prisma:generate
npm.cmd run prisma:push
npm.cmd run seed:superuser
npm.cmd run dev
```

### 3. Frontend (React + Vite)
```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```

## Docker Deployment (PostgreSQL 16 + Node.js + Nginx)
```powershell
docker compose up --build -d
```

## Running Tests

- **Backend (`Vitest` integration & security suites):**
  ```powershell
  cd backend-node
  npm.cmd test
  npm.cmd run typecheck
  ```

- **Frontend (`Vitest` + React Testing Library):**
  ```powershell
  cd frontend
  npm.cmd test
  npm.cmd run build
  ```

- **End-to-End (`Playwright` desktop + mobile Chrome):**
  ```powershell
  cd backend-node
  npm.cmd run build
  npx.cmd tsx src/cli/seed_e2e.ts
  # Start Node backend (node dist/server.js) and frontend preview (npm.cmd run preview -- --port 5173)
  cd ..\frontend
  npx.cmd playwright test
  ```
