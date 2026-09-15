import {
  Injectable,
  type PipeTransform,
  type ArgumentMetadata,
} from "@nestjs/common";
import { ZodError, type ZodSchema } from "zod";

import { ValidationError } from "../errors/app-error";

@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): T {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new ValidationError(
          "Request validation failed",
          err.issues[0]?.message,
          {
            issues: err.issues,
          },
        );
      }
      throw err;
    }
  }
}
