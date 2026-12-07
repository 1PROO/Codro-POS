import type { SafeUser, StoreSummary, UserRole } from '@codro/shared';

export interface AuthContext {
  sessionId: string;
  storeId: string;
  userId: string;
  role: UserRole;
  user: SafeUser;
  store: StoreSummary;
}

export interface HttpBindings {
  incoming?: {
    socket?: {
      remoteAddress?: string;
    };
  };
}

export interface AppEnv {
  Bindings: HttpBindings;
  Variables: {
    auth: AuthContext;
  };
}
