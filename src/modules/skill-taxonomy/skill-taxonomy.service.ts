import { Injectable } from "@nestjs/common";

import {
  buildSkillIndex,
  type SkillIndexEntry,
  type SkillTaxonomyView,
} from "@shared";

import { toSkillTaxonomyView } from "./skill-taxonomy.mapper";
import { SkillTaxonomyRepository } from "./skill-taxonomy.repository";

// =============================================================================
// SkillTaxonomyService — the live skills taxonomy, cached per instance.
// -----------------------------------------------------------------------------
// Every admin write bumps SkillTaxonomyMeta.revision in its own transaction.
// Each read here costs one primary-key lookup of that revision; the tree is
// re-read only when the revision differs from the cached one. So every
// Cloud Run instance converges on the next request after a change — no
// restart, no cross-instance messaging, no TTL to tune.
// =============================================================================

export interface SkillTaxonomySnapshot {
  readonly revision: number;
  readonly view: SkillTaxonomyView;
  /** value → entry, archived nodes included. */
  readonly index: ReadonlyMap<string, SkillIndexEntry>;
}

@Injectable()
export class SkillTaxonomyService {
  private cached: SkillTaxonomySnapshot | null = null;
  private loading: Promise<SkillTaxonomySnapshot> | null = null;

  constructor(private readonly repo: SkillTaxonomyRepository) {}

  /** The current revision (one primary-key read, never cached). */
  revision(): Promise<number> {
    return this.repo.readRevision();
  }

  /**
   * The taxonomy at the current revision, or at `knownRevision` when the
   * caller has just read it (saves the second lookup).
   */
  async snapshot(knownRevision?: number): Promise<SkillTaxonomySnapshot> {
    const revision = knownRevision ?? (await this.repo.readRevision());
    if (this.cached && this.cached.revision === revision) return this.cached;

    const loaded = await this.load();
    // A load already in flight may have read the tree just before the change
    // that produced `revision`; never hand that out as current.
    return loaded.revision >= revision ? loaded : this.load(true);
  }

  async view(): Promise<SkillTaxonomyView> {
    return (await this.snapshot()).view;
  }

  async index(): Promise<ReadonlyMap<string, SkillIndexEntry>> {
    return (await this.snapshot()).index;
  }

  /** One shared read per instance at a time, unless `fresh` asks for a new one. */
  private load(fresh = false): Promise<SkillTaxonomySnapshot> {
    if (!this.loading || fresh) {
      const loading = this.readSnapshot().finally(() => {
        if (this.loading === loading) this.loading = null;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  private async readSnapshot(): Promise<SkillTaxonomySnapshot> {
    const rows = await this.repo.readSnapshot();
    const view = toSkillTaxonomyView(rows.revision, rows.groups);
    const snapshot: SkillTaxonomySnapshot = {
      revision: rows.revision,
      view,
      index: buildSkillIndex(view),
    };
    if (!this.cached || snapshot.revision >= this.cached.revision) {
      this.cached = snapshot;
    }
    return snapshot;
  }
}
