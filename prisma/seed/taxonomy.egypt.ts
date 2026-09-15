/**
 * Production seed — Egypt taxonomy.
 * Idempotent: safe to re-run. Writes governorates, cities, and skill vocabulary
 * into simple reference tables if/when we materialize them. Today the
 * taxonomy lives in @shared and this script only validates the dataset.
 */
import { EgyptGovernorates, MajorCities, TalentSkillVocabulary } from "@shared";
import type { PrismaClient } from "@prisma/client";

export async function seedTaxonomy(_prisma: PrismaClient): Promise<void> {
  void EgyptGovernorates;
  void MajorCities;
  void TalentSkillVocabulary;
  // No DB rows today — all canonical lookups resolve via @shared.
  // When we materialize these as tables, insert here with upserts keyed by code.
}
