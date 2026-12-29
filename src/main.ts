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

async function bootstrap() {
  const fastifyAdapter = new FastifyAdapter({
    logger: false,
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });

  // NestJS built-in rawBody: true populates req.rawBody for Razorpay webhook HMAC verification
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, fastifyAdapter, {
    rawBody: true,
  });

  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:3000,http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  await app.register(helmet as any, { contentSecurityPolicy: false });
  await app.register(compress as any);
  await app.register(cors as any, {
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('ZellDaddy Marketplace API')
    .setDescription('Production REST & WebSocket API hosted on Render with Supabase PostgreSQL + PostGIS')
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document);

  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  logger.info({ port, docs: `/docs`, health: `/api/v1/health` }, 'ZellDaddy backend started');
}

bootstrap().catch((err) => {
  logger.error({ err: String(err) }, 'Fatal startup error');
  process.exit(1);
});
