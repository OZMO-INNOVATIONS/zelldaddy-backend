import { serve } from '@hono/node-server';
import { app } from './index.js';
import { logger } from './lib/logger.js';

const port = Number(process.env.PORT ?? 3000);

serve({ fetch: app.fetch, port }, (info) => {
  logger.info('server_started', {
    url: `http://localhost:${info.port}`,
    health: `http://localhost:${info.port}/api/v1/health`,
    openapi: `http://localhost:${info.port}/api/v1/openapi.json`,
  });
});
