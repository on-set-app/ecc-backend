import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import type { Request } from "express";
import type { Observable } from "rxjs";

import { TalentActivityService } from "./talent-activity.service";

/**
 * Global: every request from a signed-in talent marks them active (see
 * TalentActivityService for the limits). Interceptors run after the guards,
 * so `req.user` is the verified principal. An account still choosing its type
 * has no talent profile yet, so it is left out.
 */
@Injectable()
export class TalentActivityInterceptor implements NestInterceptor {
  constructor(private readonly activity: TalentActivityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === "http") {
      const user = context.switchToHttp().getRequest<Request>().user;
      if (user?.role === "TALENT" && !user.typePending) {
        void this.activity.touch(user.userId);
      }
    }
    return next.handle();
  }
}
