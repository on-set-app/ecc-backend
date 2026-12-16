import { Injectable } from "@nestjs/common";

import {
  buildProducerAccountTypeIndex,
  type ProducerAccountTypeIndexEntry,
  type ProducerAccountTypeTaxonomyView,
} from "@shared";

import { toProducerAccountTypeTaxonomyView } from "./producer-account-type.mapper";
import { ProducerAccountTypeRepository } from "./producer-account-type.repository";

// =============================================================================
// ProducerAccountTypeService — the live producer account types, cached per
// instance (round 4 set 3). Same scheme as SkillTaxonomyService: every admin
// write bumps ProducerAccountTypeMeta.revision in its own transaction, each
// read here costs one primary-key lookup of it, and the list is re-read only
// when the revision differs from the cached one.
// =============================================================================

export interface ProducerAccountTypeSnapshot {
  readonly revision: number;
  readonly view: ProducerAccountTypeTaxonomyView;
  /** key → entry, archived types included. */
  readonly index: ReadonlyMap<string, ProducerAccountTypeIndexEntry>;
}

@Injectable()
export class ProducerAccountTypeService {
  private cached: ProducerAccountTypeSnapshot | null = null;
  private loading: Promise<ProducerAccountTypeSnapshot> | null = null;

  constructor(private readonly repo: ProducerAccountTypeRepository) {}

  /** The current revision (one primary-key read, never cached). */
  revision(): Promise<number> {
    return this.repo.readRevision();
  }

  /**
   * The list at the current revision, or at `knownRevision` when the caller
   * has just read it (saves the second lookup).
   */
  async snapshot(knownRevision?: number): Promise<ProducerAccountTypeSnapshot> {
    const revision = knownRevision ?? (await this.repo.readRevision());
    if (this.cached && this.cached.revision === revision) return this.cached;

    const loaded = await this.load();
    // A load already in flight may have read the list just before the change
    // that produced `revision`; never hand that out as current.
    return loaded.revision >= revision ? loaded : this.load(true);
  }

  async view(): Promise<ProducerAccountTypeTaxonomyView> {
    return (await this.snapshot()).view;
  }

  async index(): Promise<ReadonlyMap<string, ProducerAccountTypeIndexEntry>> {
    return (await this.snapshot()).index;
  }

  /** One shared read per instance at a time, unless `fresh` asks for a new one. */
  private load(fresh = false): Promise<ProducerAccountTypeSnapshot> {
    if (!this.loading || fresh) {
      const loading = this.readSnapshot().finally(() => {
        if (this.loading === loading) this.loading = null;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  private async readSnapshot(): Promise<ProducerAccountTypeSnapshot> {
    const rows = await this.repo.readSnapshot();
    const view = toProducerAccountTypeTaxonomyView(rows.revision, rows.types);
    const snapshot: ProducerAccountTypeSnapshot = {
      revision: rows.revision,
      view,
      index: buildProducerAccountTypeIndex(view),
    };
    if (!this.cached || snapshot.revision >= this.cached.revision) {
      this.cached = snapshot;
    }
    return snapshot;
  }
}
