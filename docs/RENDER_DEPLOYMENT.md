# ZellDaddy — Render Backend Deployment Guide

## Architecture
- **API Hosting**: Render Web Service (`zelldaddy-backend-api`, NestJS + Fastify + Socket.IO)
- **Database**: Supabase PostgreSQL + PostGIS (pooled connection via `DATABASE_URL`)
- **Frontend Hosting**: Vercel (calls Render `/api/v1/*`)
- **Mobile**: Flutter Android & iOS (calls Render `/api/v1/*` and `/ws/chat`)

## 1. Deploy to Render
1. Push this repository to GitHub.
2. In Render Dashboard -> **New** -> **Blueprint**, select the repo (`render.yaml` is auto-detected).
3. Fill in all `sync: false` secrets:
   - `DATABASE_URL` (Supabase Transaction Pooler URI on port `6543`)
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET`
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`
4. Verify health check:
   `GET https://<your-render-service>.onrender.com/api/v1/health`
5. Open Swagger API docs:
   `https://<your-render-service>.onrender.com/docs`

## 2. Configure Razorpay Webhook
Point Razorpay webhook to:
`https://<your-render-service>.onrender.com/api/v1/payments/webhook`
Events: `payment.captured`, `order.paid`, `payment.failed`.

## 3. Local Development
```bash
cp .env.example .env
npm install
npm run dev
```
