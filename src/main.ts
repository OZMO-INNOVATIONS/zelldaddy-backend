import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from '@fastify/helmet';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import { AppModule } from './app.module';
import { logger } from './common/logger';

let cachedServer: any = null;
let initPromise: Promise<any> | null = null;

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const envOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (envOrigins.includes('*') || envOrigins.includes(origin)) return true;

  // Always allow local dev, official ZellDaddy domains, and Vercel previews
  if (
    /^https?:\/\/localhost(:\d+)?$/.test(origin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin) ||
    /^https:\/\/([a-z0-9-]+\.)?zelldaddy\.com$/.test(origin) ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin)
  ) {
    return true;
  }
  return false;
}

function applyCorsHeaders(req: any, res: any): void {
  const origin = req.headers?.origin as string | undefined;
  const allowOrigin = origin && isOriginAllowed(origin) ? origin : '*';
  res.setHeader('Access-Control-Allow-Origin', allowOrigin);
  res.setHeader('Access-Control-Allow-Credentials', allowOrigin === '*' ? 'false' : 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Requested-With, X-Idempotency-Key, X-Razorpay-Signature',
  );
  res.setHeader('Vary', 'Origin');
}

export async function createApp(): Promise<NestFastifyApplication> {
  const fastifyAdapter = new FastifyAdapter({
    logger: false,
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });

  // NestJS `{ rawBody: true }` automatically captures req.rawBody for Razorpay webhook verification.
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, fastifyAdapter, {
    rawBody: true,
  });

  try {
    await app.register(helmet as any, { contentSecurityPolicy: false });
  } catch (err) {
    logger.warn({ err: String(err) }, 'Helmet registration skipped');
  }

  // Only register @fastify/compress & @fastify/cors on persistent servers;
  // Vercel handles compression at edge and handler() sets CORS headers directly.
  if (!process.env.VERCEL) {
    await app.register(compress as any);
    await app.register(cors as any, {
      origin: (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => {
        cb(null, isOriginAllowed(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'X-Idempotency-Key',
        'X-Razorpay-Signature',
      ],
    });
  }

  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Guard Swagger setup so static asset differences on serverless never crash the API
  try {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('ZellDaddy Marketplace API')
      .setDescription('Production REST & WebSocket API backed by Supabase PostgreSQL + PostGIS')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document);
  } catch (err) {
    logger.warn({ err: String(err) }, 'Swagger UI setup skipped');
  }

  app.enableShutdownHooks();
  return app;
}

async function getServer() {
  if (cachedServer) return cachedServer;
  if (!initPromise) {
    initPromise = (async () => {
      const app = await createApp();
      await app.init();
      const instance = app.getHttpAdapter().getInstance();
      await instance.ready();
      cachedServer = instance;
      return instance;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// Vercel Serverless Function entrypoint
export default async function handler(req: any, res: any) {
  applyCorsHeaders(req, res);

  // Answer CORS preflight immediately without cold-start failure risk
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const server = await getServer();
    const rawBody =
      req.body !== undefined
        ? typeof req.body === 'string' || Buffer.isBuffer(req.body)
          ? req.body
          : JSON.stringify(req.body)
        : undefined;

    // Fastify inject works reliably with any Vercel/Node req/res wrapper
    const response = await server.inject({
      method: req.method,
      url: req.url,
      headers: req.headers,
      payload: rawBody,
    });

    res.statusCode = response.statusCode;
    for (const [key, value] of Object.entries(response.headers)) {
      if (value !== undefined && key.toLowerCase() !== 'transfer-encoding') {
        res.setHeader(key, value as any);
      }
    }
    applyCorsHeaders(req, res);
    res.end(response.rawPayload);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ err: errMsg, url: req.url }, 'Vercel handler bootstrap error');
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: false,
        message: `Backend initialization failed: ${errMsg}`,
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          details: [{ message: errMsg }],
        },
        meta: {
          request_id: String(req.headers?.['x-vercel-id'] ?? 'init-error'),
          timestamp: new Date().toISOString(),
        },
      }),
    );
  }
}

// Local / Render persistent server startup
if (!process.env.VERCEL) {
  createApp()
    .then(async (app) => {
      const port = Number(process.env.PORT ?? 3000);
      await app.listen(port, '0.0.0.0');
      logger.info({ port, docs: `/docs`, health: `/api/v1/health` }, 'ZellDaddy backend started');
    })
    .catch((err) => {
      logger.error({ err: String(err) }, 'Fatal startup error');
      process.exit(1);
    });
}
