import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'password',
      'token',
      'secret',
      'razorpay_signature',
      'SUPABASE_SERVICE_ROLE_KEY',
      'DATABASE_URL',
    ],
    censor: '[REDACTED]',
  },
  base: { service: 'zelldaddy-backend' },
});
