import { Injectable } from "@nestjs/common";

import {
  buildProjectTypeIndex,
  type ProjectTypeIndexEntry,
  type ProjectTypeTaxonomyView,
} from "@shared";

import { ProjectTypeInvalidError } from "./project-type.errors";
import { toProjectTypeTaxonomyView } from "./project-type-taxonomy.mapper";
import { ProjectTypeTaxonomyRepository } from "./project-type-taxonomy.repository";

// =============================================================================
// ProjectTypeTaxonomyService — the live project type list, cached per
// instance exactly like SkillTaxonomyService: every read costs one
// primary-key lookup of the revision, and the tree is re-read only when it
// moved, so every Cloud Run instance converges on the next request after an
// admin change.
// =============================================================================

export interface ProjectTypeSnapshot {
  readonly revision: number;
  readonly view: ProjectTypeTaxonomyView;
  /** key → entry, archived nodes included. */
  readonly index: ReadonlyMap<string, ProjectTypeIndexEntry>;
}

@Injectable()
export class ProjectTypeTaxonomyService {
  private cached: ProjectTypeSnapshot | null = null;
  private loading: Promise<ProjectTypeSnapshot> | null = null;

  constructor(private readonly repo: ProjectTypeTaxonomyRepository) {}

  /** The current revision (one primary-key read, never cached). */
  revision(): Promise<number> {
    return this.repo.readRevision();
  }

  /**
   * The list at the current revision, or at `knownRevision` when the caller
   * has just read it (saves the second lookup).
   */
  async snapshot(knownRevision?: number): Promise<ProjectTypeSnapshot> {
    const revision = knownRevision ?? (await this.repo.readRevision());
    if (this.cached && this.cached.revision === revision) return this.cached;

    const loaded = await this.load();
    // A load already in flight may have read the tree just before the change
    // that produced `revision`; never hand that out as current.
    return loaded.revision >= revision ? loaded : this.load(true);
  }

  async view(): Promise<ProjectTypeTaxonomyView> {
    return (await this.snapshot()).view;
  }

  /** The entry for a stored key, archived or not; undefined when unknown. */
  async entry(key: string): Promise<ProjectTypeIndexEntry | undefined> {
    return (await this.snapshot()).index.get(key);
  }

  /**
   * The entry a project may be set to: it exists and neither it nor its
   * group is archived (contract §3.3). Otherwise 400 PROJECT_TYPE_INVALID.
   */
  async settable(key: string): Promise<ProjectTypeIndexEntry> {
    const entry = await this.entry(key);
    if (!entry || entry.archived) {
      throw new ProjectTypeInvalidError(key, entry?.archived ?? false);
    }
    return entry;
  }

  /** One shared read per instance at a time, unless `fresh` asks for a new one. */
  private load(fresh = false): Promise<ProjectTypeSnapshot> {
    if (!this.loading || fresh) {
      const loading = this.readSnapshot().finally(() => {
        if (this.loading === loading) this.loading = null;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  private async readSnapshot(): Promise<ProjectTypeSnapshot> {
    const rows = await this.repo.readSnapshot();
    const view = toProjectTypeTaxonomyView(rows.revision, rows.groups);
    const snapshot: ProjectTypeSnapshot = {
      revision: rows.revision,
      view,
      index: buildProjectTypeIndex(view),
    };
    if (!this.cached || snapshot.revision >= this.cached.revision) {
      this.cached = snapshot;
    }
    return snapshot;
  }
}
