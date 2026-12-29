# ZellDaddy — Deployment Guide

## 1. Prerequisites
- Supabase CLI (`supabase >= 2.x`)
- Docker (for local dev & `supabase test db`)
- Razorpay account (Test & Live keys + webhook secret)
- Firebase project (for FCM HTTP v1 push notifications)

## 2. Commands
```bash
# 1. Link project
supabase login
supabase link --project-ref <your-project-ref>

# 2. Push versioned migrations
supabase db push

# 3. Seed 12 categories, subcategories, admin roles, and platform settings
psql "<DATABASE_URL>" -f supabase/seed.sql

# 4. Set Edge Function secrets
supabase secrets set \
  RAZORPAY_KEY_ID=rzp_test_xxx \
  RAZORPAY_KEY_SECRET=xxx \
  RAZORPAY_WEBHOOK_SECRET=xxx \
  ALLOWED_ORIGINS=https://zelldaddy.com,https://admin.zelldaddy.com

# 5. Deploy Edge Functions
supabase functions deploy create-payment-order
supabase functions deploy verify-payment
supabase functions deploy razorpay-webhook --no-verify-jwt
supabase functions deploy process-refund
supabase functions deploy send-notification
supabase functions deploy admin-actions
supabase functions deploy delete-account
```

## 3. Razorpay Webhook Setup
Configure webhook URL in Razorpay Dashboard:
`https://<your-project-ref>.supabase.co/functions/v1/razorpay-webhook`
Events: `payment.captured`, `order.paid`, `payment.failed`.

## 4. Bootstrap First Super Admin
Run once in Supabase SQL Editor for your verified admin user UUID:
```sql
insert into public.user_roles (user_id, role)
values ('<your-auth-user-uuid>', 'super_admin')
on conflict (user_id, role) do nothing;
```
