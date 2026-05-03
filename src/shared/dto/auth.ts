import { z } from 'zod';
import { UserRoleValues } from '../enums';

const EgyptPhone = z
  .string()
  .trim()
  .regex(/^(\+20|0)?1[0125]\d{8}$/, 'Invalid Egyptian mobile number');

export const OtpRequestInput = z.object({
  phone: EgyptPhone,
});
export type OtpRequestInput = z.infer<typeof OtpRequestInput>;

export const OtpVerifyInput = z.object({
  phone: EgyptPhone,
  code: z.string().regex(/^\d{6}$/),
});
export type OtpVerifyInput = z.infer<typeof OtpVerifyInput>;

export const TokenPair = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int(),
  user: z.object({
    id: z.string(),
    role: z.enum(UserRoleValues),
    roleConfirmed: z.boolean(),
    locale: z.string(),
  }),
});
export type TokenPair = z.infer<typeof TokenPair>;

export const RefreshInput = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshInput = z.infer<typeof RefreshInput>;

type SelectableRole = Exclude<(typeof UserRoleValues)[number], 'ADMIN'>;
const SelectableRoleValues = UserRoleValues.filter(
  (r): r is SelectableRole => r !== 'ADMIN',
) as [SelectableRole, ...SelectableRole[]];

export const SetRoleInput = z.object({
  role: z.enum(SelectableRoleValues),
});
export type SetRoleInput = z.infer<typeof SetRoleInput>;
