<img src="docs/media/banner.jpg" alt="Voyagi: the company dashboard and the traveller app" width="100%">

# Voyagi

Voyagi is a ticketing platform for intercity bus companies in Mauritania. Travellers choose a trip and a seat and receive a QR ticket. Each company manages its own trips, counter sales, buses and staff.

This repository holds the **API and the database**. The dashboard and the mobile app shown above are separate codebases, and the screens use demo data. Voyagi is not launched yet.

## The problem it solves

Two people tap seat 14 at the same moment. Checking in the application first is not enough: both checks can pass before either booking is saved. So the rule lives in PostgreSQL.

```mermaid
sequenceDiagram
    participant A as Phone A
    participant API
    participant DB as PostgreSQL
    participant B as Phone B
    A->>API: Book seat 14
    B->>API: Book seat 14
    API->>DB: Insert seat (A)
    API->>DB: Insert seat (B)
    DB-->>API: Saved
    DB-->>API: Unique index violation
    API-->>A: 201 Created
    API-->>B: 409 Conflict
```

| Rule | Where it is enforced |
|---|---|
| One active booking per seat and trip | [Unique index on active seats](supabase/migrations/20260716192600_007_bookings.sql) |
| One bus is never on two overlapping trips | [Exclusion constraint on time ranges](supabase/migrations/20260722120000_014_trip_schedule_exclusion.sql) |
| Retrying a booking does not create a second one | [Idempotency key in the same transaction](supabase/migrations/20260716192600_007_bookings.sql) |
| One successful payment per booking | [Unique index on payments](supabase/migrations/20260716192700_008_financials_tickets.sql) |
| A company sees only its own data | Row Level Security, checked again by API permissions |

## What the API covers

- **Travel:** cities, stations, routes, price history, trips and seat layouts
- **Sales:** search, seat availability, bookings, payments and QR tickets
- **Company:** branches, staff roles, buses, maintenance and agent commissions
- **Operations:** audit log, payment webhooks and health checks

## Stack

NestJS 11, TypeScript, PostgreSQL with plain SQL through `pg`, Supabase Auth, Jest, pgTAP, Docker and GitHub Actions.

## Run it locally

You need Node.js 22.13 or later, pnpm 11, Docker and the Supabase CLI.

```bash
pnpm install
cp .env.example apps/backend/.env
supabase start
supabase db reset
pnpm start:dev
```

The API starts on `http://localhost:3000/api/v1`. Set `SWAGGER_ENABLED=true` to open the documentation at `/api/docs`.

> `supabase db reset` erases the local database. Run it only against your local stack.

## Test it

```bash
pnpm lint && pnpm typecheck
pnpm test               # unit tests
pnpm test:integration   # real PostgreSQL schema, including concurrent bookings
pnpm test:e2e           # HTTP tests
```

## Find your way

| Path | Contents |
|---|---|
| [`apps/backend`](apps/backend) | The NestJS API |
| [`supabase`](supabase) | Migrations, security policies and database tests |
| [`architecture`](architecture) | Business rules, state machines, security and API standards |
| [`docs/backend-reference.md`](docs/backend-reference.md) | Endpoint and behaviour notes for each phase |
| [`docs/operations`](docs/operations) | Release, rollback, backup and incident procedures |

---

Built by [Ammar El Maghevry](https://ammar-el-maghevry.vercel.app), full-stack developer in Nouakchott.
