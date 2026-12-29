import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';

export interface AuditEventInput {
  actorId?: string | null;
  actorRole?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async log(event: AuditEventInput): Promise<void> {
    await this.db.query(
      `INSERT INTO public.audit_logs
         (actor_id, actor_role, action, resource_type, resource_id, old_values, new_values, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        event.actorId ?? null,
        event.actorRole ?? null,
        event.action,
        event.resourceType,
        event.resourceId ?? null,
        event.oldValues ? JSON.stringify(event.oldValues) : null,
        event.newValues ? JSON.stringify(event.newValues) : null,
        event.ipAddress ?? null,
        event.userAgent ?? null,
      ],
    );
  }

  async list(limit = 50, offset = 0) {
    const res = await this.db.query(
      `SELECT id, actor_id, actor_role, action, resource_type, resource_id, old_values, new_values, created_at
       FROM public.audit_logs
       ORDER BY created_at DESC
       LIMIT $1 OFFSET $2`,
      [Math.min(limit, 100), Math.max(offset, 0)],
    );
    return res.rows;
  }
}
