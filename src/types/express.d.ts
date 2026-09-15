import type { UserRole } from "@shared";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      user?: {
        userId: string;
        role: UserRole;
      };
    }
  }
}

export {};
