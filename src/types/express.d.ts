import type { UserRole } from "@shared";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      user?: {
        userId: string;
        role: UserRole;
        // UX phase B1: the account has no type yet (access-token claim `tp`).
        typePending?: true;
      };
    }
  }
}

export {};
