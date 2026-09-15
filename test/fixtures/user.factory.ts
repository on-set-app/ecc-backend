import type { Prisma, PrismaClient, User } from "@prisma/client";
import { Factory } from "fishery";

let counter = 0;
const nextPhone = (): string => {
  counter += 1;
  return `010${(10_000_000 + counter).toString().padStart(8, "0")}`;
};

export const userFactory = Factory.define<Prisma.UserCreateInput>(() => ({
  phone: nextPhone(),
  role: "TALENT",
  locale: "ar",
}));

export async function createUser(
  prisma: PrismaClient,
  overrides: Partial<Prisma.UserCreateInput> = {},
): Promise<User> {
  return prisma.user.create({ data: userFactory.build(overrides) });
}
