import { z } from "zod";

// =============================================================================
// Admin back-office auth (/v1/admin/auth/*). Mirror in ecc-admin/src/shared
// when shipping. Admins sign in with email + password; the TokenPair shape is
// shared with ./auth.ts, the endpoints are not.
// =============================================================================
export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_PASSWORD_MAX_LENGTH = 200;

export const AdminEmail = z.string().trim().toLowerCase().email().max(254);

export const AdminLoginInput = z.object({
  email: AdminEmail,
  password: z.string().min(1).max(ADMIN_PASSWORD_MAX_LENGTH),
});
export type AdminLoginInput = z.infer<typeof AdminLoginInput>;

export const AdminMeView = z.object({
  id: z.string(),
  email: z.string(),
  fullName: z.string().nullable(),
  role: z.literal("ADMIN"),
  locale: z.string(),
});
export type AdminMeView = z.infer<typeof AdminMeView>;
