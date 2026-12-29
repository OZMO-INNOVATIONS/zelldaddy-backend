import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppRole, AuthenticatedUser, IS_PUBLIC_KEY, ROLES_KEY } from '../decorators/auth.decorators';
import { SupabaseAdminService } from '../../database/supabase-admin.service';
import { DatabaseService } from '../../database/database.service';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly supabaseAdmin: SupabaseAdminService,
    private readonly db: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const authHeader: string | undefined = request.headers?.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing or invalid Authorization header');
    }

    const token = authHeader.slice(7).trim();
    const client = this.supabaseAdmin.getClient() ?? this.supabaseAdmin.getPublicClient();
    if (!client) {
      throw new UnauthorizedException('Authentication provider is not configured');
    }

    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    // Load authoritative roles strictly from database (NEVER trust JWT user_metadata)
    let roles: AppRole[] = ['user'];
    try {
      const roleRes = await this.db.query<{ role: AppRole }>(
        'SELECT role FROM public.user_roles WHERE user_id = $1',
        [data.user.id],
      );
      if (roleRes.rows.length > 0) {
        roles = roleRes.rows.map((r) => r.role);
      }
    } catch {
      roles = ['user'];
    }

    const user: AuthenticatedUser = {
      id: data.user.id,
      email: data.user.email,
      phone: data.user.phone,
      roles,
    };
    request.user = user;
    return true;
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<AppRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;
    if (!user) throw new UnauthorizedException('Authentication required');

    const allowed = requiredRoles.some((role) => user.roles.includes(role));
    if (!allowed) {
      throw new ForbiddenException('Insufficient role permissions');
    }
    return true;
  }
}
