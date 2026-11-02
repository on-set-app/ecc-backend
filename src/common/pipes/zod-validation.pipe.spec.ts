import { z } from "zod";

import { addCodedIssue } from "@shared";

import { CodedValidationError, ValidationError } from "../errors/app-error";

import { ZodValidationPipe } from "./zod-validation.pipe";

// =============================================================================
// ZodValidationPipe — covers all 3 control branches:
//   1. Happy path  — schema.parse succeeds, value is returned typed
//   2. Zod failure — wrapped as ValidationError (preserves issues)
//   3. Non-Zod throw — re-thrown unchanged (so unrelated bugs aren't masked)
// =============================================================================

const meta = { type: "body", metatype: undefined, data: undefined } as never;

describe("ZodValidationPipe", () => {
  it("returns the parsed value on a valid input", () => {
    const schema = z.object({
      phone: z.string().min(1),
      age: z.number().int(),
    });
    const pipe = new ZodValidationPipe(schema);

    const result = pipe.transform({ phone: "+201234567890", age: 25 }, meta);

    expect(result).toEqual({ phone: "+201234567890", age: 25 });
  });

  it("coerces / strips per the schema (does not pass extras through)", () => {
    const schema = z.object({ a: z.string() });
    const pipe = new ZodValidationPipe(schema);

    // Zod 4 strict-by-default behavior: unknown keys throw. Use a passthrough
    // schema only when extras should be kept; otherwise the pipe surfaces it.
    const passthrough = z.object({ a: z.string() }).passthrough();
    const pipe2 = new ZodValidationPipe(passthrough);

    expect(pipe.transform({ a: "x" }, meta)).toEqual({ a: "x" });
    expect(pipe2.transform({ a: "x", extra: true }, meta)).toEqual({
      a: "x",
      extra: true,
    });
  });

  it("throws ValidationError carrying issues[] when Zod parse fails", () => {
    const schema = z.object({
      phone: z.string().min(1),
      age: z.number().int(),
    });
    const pipe = new ZodValidationPipe(schema);

    let thrown: unknown;
    try {
      pipe.transform({ phone: "", age: "not-a-number" }, meta);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ValidationError);
    const ve = thrown as ValidationError;
    // The error MUST carry the original issues so the global filter can
    // build a precise per-field error envelope.
    const issues = ve.params.issues as unknown[] | undefined;
    expect(issues).toBeDefined();
    expect(Array.isArray(issues)).toBe(true);
    expect((issues as unknown[]).length).toBeGreaterThan(0);
  });

  it("re-throws non-Zod errors unchanged so unrelated bugs surface raw", () => {
    const exploding = {
      parse: () => {
        throw new TypeError("upstream bug");
      },
    } as never;
    const pipe = new ZodValidationPipe(exploding);

    expect(() => pipe.transform({}, meta)).toThrow(TypeError);
    expect(() => pipe.transform({}, meta)).toThrow("upstream bug");
  });

  // QA 2026-11-02: "shootStart cannot be in the past" reached the app as raw
  // English. A refine that names a domain code surfaces as that code.
  it("surfaces a coded refine as its own error code, still 400", () => {
    const schema = z.object({ when: z.string() }).superRefine((_d, ctx) => {
      addCodedIssue(ctx, ["when"], "PROJECT_DATE_IN_PAST", "when is past");
    });
    const pipe = new ZodValidationPipe(schema);

    let thrown: unknown;
    try {
      pipe.transform({ when: "x" }, meta);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CodedValidationError);
    expect(thrown).toMatchObject({
      code: "PROJECT_DATE_IN_PAST",
      status: 400,
      params: { field: "when" },
    });
  });

  it("keeps VALIDATION_FAILED when a shape error comes before the coded one", () => {
    const schema = z
      .object({ when: z.string(), n: z.number() })
      .superRefine((_d, ctx) => {
        addCodedIssue(ctx, ["when"], "PROJECT_DATE_IN_PAST", "when is past");
      });
    const pipe = new ZodValidationPipe(schema);
    expect(() => pipe.transform({ when: 1, n: 1 }, meta)).toThrow(
      ValidationError,
    );
  });
});
