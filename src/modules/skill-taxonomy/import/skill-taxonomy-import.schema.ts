import { z, type ZodError } from "zod";

import {
  LocalizedLabelInput,
  normalizeSkillLabel,
  SKILL_TAXONOMY_LABEL_MAX_LENGTH,
  SkillGroupAudienceValues,
  SkillGroupIconValues,
  SkillLevelScaleValues,
} from "@shared";

import { SKILL_GROUP_SLUG_MAX_LENGTH } from "../../admin/skill-taxonomy/skill-taxonomy.rules";

// =============================================================================
// The skills content file (round 4 set 3, B2): the WHOLE taxonomy as it
// should be after the import, plus the value rewrites for merged skills.
// scripts/generate-skill-taxonomy-import-sql.ts turns one file into one
// migration; docs/round-4/SKILL-TAXONOMY-IMPORT.md is the workflow.
//
// Stable keys — the import matches on these, so never rename them:
//   group   slug   (keep today's: perform, talk, move, sport, music, drive,
//                   work, school, wherever a group survives)
//   section id     (keep today's sks_<slug>_<n> where a section survives)
//   skill   value  (the stored key; only its label may change)
// =============================================================================

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NODE_ID = /^[A-Za-z0-9_-]+$/;
const NODE_ID_MAX_LENGTH = 64;

/** NUL and the other control characters (C0, DEL, C1). */
const CONTROL_CHARACTER = /\p{Cc}/u;
const NO_CONTROL_CHARACTERS = {
  message: "control characters (NUL included) are not allowed",
};
const hasNoControlCharacter = (text: string) => !CONTROL_CHARACTER.test(text);

const Label = LocalizedLabelInput.strict().superRefine((label, ctx) => {
  for (const key of ["ar", "en"] as const) {
    if (!hasNoControlCharacter(label[key])) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        ...NO_CONTROL_CHARACTERS,
      });
    }
  }
});

/** A stored value: written exactly as talents and roles hold it. */
const StoredValue = z
  .string()
  .min(1)
  .max(SKILL_TAXONOMY_LABEL_MAX_LENGTH)
  .refine(hasNoControlCharacter, NO_CONTROL_CHARACTERS)
  .refine((value) => value === value.trim().replace(/\s+/g, " "), {
    message:
      "a value is stored exactly as written: trim it and use single spaces",
  });

const ImportSkill = z
  .object({
    value: StoredValue,
    label: Label,
    warn: z.boolean().default(false),
    hideForKids: z.boolean().default(false),
    archived: z.boolean().default(false),
  })
  .strict();

const ImportSection = z
  .object({
    id: z
      .string()
      .max(NODE_ID_MAX_LENGTH)
      .regex(NODE_ID, "letters, digits, '_' and '-' only"),
    /** Null = untitled. */
    title: Label.nullable().default(null),
    levels: z.enum(SkillLevelScaleValues).nullable().default(null),
    skills: z.array(ImportSkill),
  })
  .strict();

const ImportGroup = z
  .object({
    slug: z
      .string()
      .max(SKILL_GROUP_SLUG_MAX_LENGTH)
      .regex(SLUG, "lower-case ascii words joined by '-'"),
    icon: z.enum(SkillGroupIconValues),
    name: Label,
    audience: z.enum(SkillGroupAudienceValues).default("ALL"),
    archived: z.boolean().default(false),
    sections: z.array(ImportSection),
  })
  .strict();

/** A merged skill: stored `from` becomes the surviving `to` everywhere. */
const ImportRewrite = z.object({ from: StoredValue, to: StoredValue }).strict();

type ImportFileShape = {
  groups: z.infer<typeof ImportGroup>[];
  rewrites: z.infer<typeof ImportRewrite>[];
};

interface SkillSeen {
  path: (string | number)[];
  /** Neither the skill nor its group is archived. */
  offered: boolean;
  labelAr: string;
}

type Fail = (path: (string | number)[], message: string) => void;

/**
 * The admin's findDuplicateSkill rule: an offered skill's Arabic label may
 * not equal another stored value, archived skills and rewritten-away values
 * included (the value is the permanent key; restore that skill instead).
 */
function checkLabelsAgainstValues(
  file: ImportFileShape,
  skills: ReadonlyMap<string, SkillSeen>,
  fail: Fail,
): void {
  const values = new Map<string, string>();
  const stored = [...skills.keys(), ...file.rewrites.map(({ from }) => from)];
  for (const value of stored) values.set(normalizeSkillLabel(value), value);
  for (const [value, seen] of skills) {
    if (!seen.offered) continue;
    const clash = values.get(normalizeSkillLabel(seen.labelAr));
    if (clash !== undefined && clash !== value) {
      fail(
        [...seen.path, "label", "ar"],
        `label clashes with the stored value ${clash}`,
      );
    }
  }
}

/** Cross-node rules zod's shape can't express; issues in file order. */
function checkConsistency(file: ImportFileShape, ctx: z.RefinementCtx): void {
  const fail: Fail = (path, message) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  const slugs = new Set<string>();
  const groupNames = new Map<string, number>();
  const sectionIds = new Set<string>();
  const skills = new Map<string, SkillSeen>();
  const offeredLabels = new Map<string, string>();

  file.groups.forEach((group, g) => {
    if (slugs.has(group.slug)) {
      fail(["groups", g, "slug"], `duplicate group slug ${group.slug}`);
    }
    slugs.add(group.slug);
    const names = [group.name.ar, group.name.en].map(normalizeSkillLabel);
    const clash = names.find((name) => groupNames.has(name));
    if (clash !== undefined) {
      fail(
        ["groups", g, "name"],
        `group name clashes with groups.${groupNames.get(clash)}`,
      );
    }
    names.forEach((name) => groupNames.set(name, g));

    group.sections.forEach((section, s) => {
      const sectionPath = ["groups", g, "sections", s];
      if (sectionIds.has(section.id)) {
        fail([...sectionPath, "id"], `duplicate section id ${section.id}`);
      }
      sectionIds.add(section.id);

      section.skills.forEach((skill, k) => {
        const path = [...sectionPath, "skills", k];
        if (skills.has(skill.value)) {
          fail([...path, "value"], `duplicate skill value ${skill.value}`);
          return;
        }
        const offered = !skill.archived && !group.archived;
        skills.set(skill.value, { path, offered, labelAr: skill.label.ar });
        if (!offered) return;
        const labels = [skill.label.ar, skill.label.en].map(
          normalizeSkillLabel,
        );
        const taken = labels.find((label) => offeredLabels.has(label));
        if (taken !== undefined) {
          fail(
            [...path, "label"],
            `label clashes with ${offeredLabels.get(taken)}`,
          );
        }
        labels.forEach((label) => offeredLabels.set(label, skill.value));
      });
    });
  });

  checkLabelsAgainstValues(file, skills, fail);

  const rewritten = new Set<string>();
  file.rewrites.forEach(({ from, to }, r) => {
    const path = ["rewrites", r];
    if (from === to) {
      fail([...path, "to"], "a value cannot be rewritten to itself");
      return;
    }
    if (rewritten.has(from)) {
      fail([...path, "from"], `duplicate rewrite of ${from}`);
    }
    rewritten.add(from);
    if (skills.get(from)?.offered) {
      fail(
        [...path, "from"],
        `${from} is still offered in this file; archive it or drop the rewrite`,
      );
    }
    const target = skills.get(to);
    if (!target) {
      fail([...path, "to"], `${to} is not a skill in this file`);
    } else if (!target.offered) {
      fail([...path, "to"], `${to} is archived in this file`);
    }
  });
}

export const SkillTaxonomyImportFile = z
  .object({
    /** Display order; every group, section and skill the taxonomy keeps. */
    groups: z.array(ImportGroup).min(1),
    /** Old value → surviving value, for skills merged into another. */
    rewrites: z.array(ImportRewrite).default([]),
  })
  .strict()
  .superRefine(checkConsistency);
export type SkillTaxonomyImport = z.infer<typeof SkillTaxonomyImportFile>;
export type SkillTaxonomyImportGroup = SkillTaxonomyImport["groups"][number];
export type SkillTaxonomyImportSection =
  SkillTaxonomyImportGroup["sections"][number];
export type SkillTaxonomyImportSkill =
  SkillTaxonomyImportSection["skills"][number];

/** Throws a ZodError (see formatSkillTaxonomyImportIssues) on a bad file. */
export function parseSkillTaxonomyImport(raw: unknown): SkillTaxonomyImport {
  return SkillTaxonomyImportFile.parse(raw);
}

/** One "path: message" line per issue, for the generator's output. */
export function formatSkillTaxonomyImportIssues(error: ZodError): string[] {
  return error.issues.map(
    (issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`,
  );
}
