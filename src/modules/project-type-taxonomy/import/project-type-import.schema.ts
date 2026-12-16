import { z, type ZodError } from "zod";

import {
  isProjectTypeKey,
  LocalizedLabelInput,
  normalizeSkillLabel,
  PROJECT_TYPE_GROUP_SLUG_MAX_LENGTH,
  PROJECT_TYPE_KEY_MAX_LENGTH,
  ProjectTypeValues,
  type ProjectType,
} from "@shared";

// =============================================================================
// A project type content file (round 4 set 3): the WHOLE list in display
// order, plus the old → new map. Workflow: docs/round-4/PROJECT-TYPE-IMPORT.md.
//
//   { "groups": [ { "slug", "name": {ar,en}, "archived"?,
//                   "types": [ { "key", "label": {ar,en}, "legacyType",
//                                "archived"? } ] } ],
//     "legacyMap": { "FILM": "<key>", … all 8 old values } }
//
// Slugs and keys are the stable identities the import upserts by. Labels
// follow the admin rules (trimmed, 1–60, both languages).
// =============================================================================

/** Lower-case ascii words joined by "-", as the admin generates them. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const Key = z
  .string()
  .max(PROJECT_TYPE_KEY_MAX_LENGTH)
  .refine(isProjectTypeKey, { message: "must be UPPER_SNAKE (A-Z, 0-9, _)" });

const ImportType = z
  .object({
    key: Key,
    label: LocalizedLabelInput,
    legacyType: z.enum(ProjectTypeValues),
    archived: z.boolean().default(false),
  })
  .strict();

const ImportGroup = z
  .object({
    slug: z
      .string()
      .max(PROJECT_TYPE_GROUP_SLUG_MAX_LENGTH)
      .regex(SLUG_PATTERN, "must be lower-case words joined by -"),
    name: LocalizedLabelInput,
    archived: z.boolean().default(false),
    types: z.array(ImportType),
  })
  .strict();

const LegacyMap = z
  .object(
    Object.fromEntries(ProjectTypeValues.map((value) => [value, Key])) as {
      [K in ProjectType]: typeof Key;
    },
  )
  .strict();

type Ctx = z.RefinementCtx;
type Content = {
  groups: z.infer<typeof ImportGroup>[];
  legacyMap: Record<ProjectType, string>;
};

function issue(ctx: Ctx, path: (string | number)[], message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/** Reports every later node whose identity an earlier one already took. */
function uniqueBy<T>(
  ctx: Ctx,
  items: readonly { value: T; path: (string | number)[] }[],
  keysOf: (value: T) => string[],
  what: string,
): void {
  const seen = new Map<string, string>();
  for (const { value, path } of items) {
    for (const key of keysOf(value)) {
      const first = seen.get(key);
      if (first !== undefined) {
        issue(ctx, path, `${what} "${key}" repeats (first at ${first})`);
        break;
      }
    }
    for (const key of keysOf(value)) {
      if (!seen.has(key)) seen.set(key, path.join("."));
    }
  }
}

function checkContent(content: Content, ctx: Ctx): void {
  const groups = content.groups.map((group, g) => ({
    value: group,
    path: ["groups", g],
  }));
  const types = content.groups.flatMap((group, g) =>
    group.types.map((type, t) => ({
      value: { ...type, live: !type.archived && !group.archived },
      path: ["groups", g, "types", t],
    })),
  );
  const labels = (label: { ar: string; en: string }) => [
    ...new Set([label.ar, label.en].map(normalizeSkillLabel)),
  ];

  uniqueBy(ctx, groups, (group) => [group.slug], "slug");
  uniqueBy(ctx, types, (type) => [type.key], "key");
  uniqueBy(
    ctx,
    groups.filter(({ value }) => !value.archived),
    (group) => labels(group.name),
    "group name",
  );
  uniqueBy(
    ctx,
    types.filter(({ value }) => value.live),
    (type) => labels(type.label),
    "type label",
  );

  // §3.4: every old value maps to a live type that stands for it, so a set-2
  // build reads back the type it wrote.
  const byKey = new Map(types.map(({ value }) => [value.key, value]));
  for (const legacy of ProjectTypeValues) {
    const key = content.legacyMap[legacy];
    const target = byKey.get(key);
    const path = ["legacyMap", legacy];
    if (!target) issue(ctx, path, `${key} is not a type in the file`);
    else if (!target.live) issue(ctx, path, `${key} is archived`);
    else if (target.legacyType !== legacy) {
      issue(
        ctx,
        path,
        `${key} has legacyType ${target.legacyType}, not ${legacy}`,
      );
    }
  }
}

export const ProjectTypeImport = z
  .object({
    groups: z.array(ImportGroup).min(1),
    legacyMap: LegacyMap,
  })
  .strict()
  .superRefine(checkContent);
export type ProjectTypeImport = z.infer<typeof ProjectTypeImport>;

/** Parses a content file; throws a ZodError listing every issue. */
export function parseProjectTypeImport(raw: unknown): ProjectTypeImport {
  return ProjectTypeImport.parse(raw);
}

/** One line per issue: "groups.0.types.2.key: …". */
export function formatProjectTypeImportIssues(error: ZodError): string[] {
  return error.issues.map(
    (problem) => `${problem.path.join(".") || "(file)"}: ${problem.message}`,
  );
}
