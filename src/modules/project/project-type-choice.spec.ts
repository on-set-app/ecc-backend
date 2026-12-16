import { LEGACY_PROJECT_TYPE_MAP } from "@shared";

import {
  plannedTypeOnCreate,
  plannedTypeOnUpdate,
} from "./project-type-choice";

// Contract §3.3: what a create or update asks to store as the project type.
// `checked` = the client named the key, so it must exist and be live; a
// legacy value's mapped key is stored as is (a set-2 build has no other way
// to say it).

describe("plannedTypeOnCreate", () => {
  it("takes typeKey, checked", () => {
    expect(plannedTypeOnCreate({ typeKey: "TALK_SHOW" })).toEqual({
      key: "TALK_SHOW",
      checked: true,
    });
  });

  it("maps a legacy type through LEGACY_PROJECT_TYPE_MAP, unchecked", () => {
    expect(plannedTypeOnCreate({ type: "SHORT_FILM" })).toEqual({
      key: LEGACY_PROJECT_TYPE_MAP.SHORT_FILM,
      checked: false,
    });
  });

  it("lets typeKey win when both are sent", () => {
    expect(plannedTypeOnCreate({ typeKey: "TALK_SHOW", type: "FILM" })).toEqual(
      { key: "TALK_SHOW", checked: true },
    );
  });

  it("is null when neither is sent (the caller answers 400)", () => {
    expect(plannedTypeOnCreate({})).toBeNull();
  });
});

describe("plannedTypeOnUpdate", () => {
  const current = { type: "TV" as const, typeKey: "TALK_SHOW" };

  it("leaves the type alone when neither field is sent", () => {
    expect(plannedTypeOnUpdate(current, {})).toBeNull();
  });

  it("is a no-op for the current key, even if it was archived since", () => {
    expect(plannedTypeOnUpdate(current, { typeKey: "TALK_SHOW" })).toBeNull();
  });

  it("checks a new key", () => {
    expect(plannedTypeOnUpdate(current, { typeKey: "SERIES" })).toEqual({
      key: "SERIES",
      checked: true,
    });
  });

  it("ignores a legacy type equal to the current key's legacyType (set-2 edit keeps the finer key)", () => {
    expect(plannedTypeOnUpdate(current, { type: "TV" })).toBeNull();
  });

  it("maps a different legacy type, unchecked", () => {
    expect(plannedTypeOnUpdate(current, { type: "FILM" })).toEqual({
      key: LEGACY_PROJECT_TYPE_MAP.FILM,
      checked: false,
    });
  });

  it("is a no-op when the different legacy value maps to the current key", () => {
    expect(
      plannedTypeOnUpdate({ type: "TV", typeKey: "FILM" }, { type: "FILM" }),
    ).toBeNull();
  });

  it("lets typeKey win when both are sent", () => {
    expect(
      plannedTypeOnUpdate(current, { typeKey: "TALK_SHOW", type: "FILM" }),
    ).toBeNull();
    expect(
      plannedTypeOnUpdate(current, { typeKey: "SERIES", type: "TV" }),
    ).toEqual({ key: "SERIES", checked: true });
  });
});
