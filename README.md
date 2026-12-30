# ZellDaddy Backend v2

Production hyperlocal C2C and verified business marketplace API (**Buy. Sell. Deal.**) for Thiruvananthapuram, Kerala.

## Stack
- **Runtime:** Node.js 22.x on Vercel Functions (`bom1` Mumbai)
- **Framework:** Hono + TypeScript strict mode (zero `any`, zero NestJS/Fastify/`path-to-regexp`)
- **Validation & Contract:** Zod + OpenAPI 3.1 served at `/api/v1/openapi.json`
- **Database:** Supabase PostgreSQL (`ap-south-1`) + PostGIS + RLS + `pg_cron`
- **Auth:** Supabase Auth (Phone OTP via Send SMS Hook → MSG91 DLT, Google, Apple, email login for Super Admin)
- **Rate Limiting:** Upstash Redis
- **Payments:** Razorpay (HMAC-SHA256 verified checkout + raw-body webhook)
- **Tests:** Vitest

## Quick Start
```bash
cp .env.example .env    # Fill in SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, etc.
npm install
npm run typecheck
npm run build
npm test
npm run dev             # http://localhost:3000/api/v1/health
```

## API Contract
- Base path: `/api/v1` (JSON keys strictly `camelCase`, money in integer paise)
- Success: `{ "success": true, "message": "OK", "data": {} }`
- Error: `{ "success": false, "errorCode": "VALIDATION_ERROR", "message": "...", "requestId": "req-...", "details": {} }`
- OpenAPI spec: `GET /api/v1/openapi.json`
- Live URL: `https://zelldaddy-backend.vercel.app/api/v1`

## Supabase Migrations
Run additive migration `supabase/migrations/20261230000011_hono_v2_extensions.sql` after migrations `01..10` using `supabase db push`.
See [docs/DECISIONS.md](docs/DECISIONS.md) for architecture notes.
