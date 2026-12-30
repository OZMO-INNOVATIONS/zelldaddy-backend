export type AppRole = 'user' | 'business' | 'moderator' | 'support' | 'finance' | 'super_admin';

export interface AuthUser {
  id: string;
  email?: string;
  phone?: string;
  roles: AppRole[];
  accessToken: string;
}

export interface AppVariables {
  requestId: string;
  user: AuthUser;
}

export interface AppEnv {
  Variables: AppVariables;
}
