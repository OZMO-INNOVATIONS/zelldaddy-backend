import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { logger } from '../common/logger';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private pool: Pool | null = null;

  onModuleInit() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      logger.warn('DATABASE_URL is not set — database queries will fail until configured');
      return;
    }

    const sslEnabled = process.env.DATABASE_SSL !== 'false';
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.DATABASE_POOL_MAX ?? 20),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: sslEnabled ? { rejectUnauthorized: false } : false,
    });

    this.pool.on('error', (err) => {
      logger.error({ err: err.message }, 'Unexpected PostgreSQL pool error');
    });

    logger.info('Supabase PostgreSQL connection pool initialized');
  }

  async onModuleDestroy() {
    if (this.pool) {
      await this.pool.end();
      logger.info('PostgreSQL connection pool closed');
    }
  }

  private getPool(): Pool {
    if (!this.pool) {
      throw new Error('DATABASE_URL is not configured');
    }
    return this.pool;
  }

  async query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>> {
    return this.getPool().query<T>(text, params);
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async healthCheck(): Promise<{ connected: boolean; latencyMs?: number; error?: string }> {
    if (!this.pool) {
      return { connected: false, error: 'DATABASE_URL not configured' };
    }
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { connected: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { connected: false, error: err instanceof Error ? err.message : 'DB unreachable' };
    }
  }
}
