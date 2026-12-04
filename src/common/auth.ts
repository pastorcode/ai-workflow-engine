import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Shared operator API key (swap for SSO/JWT with roles in production). */
@Injectable()
export class OperatorGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const key = req.headers['x-api-key'];
    if (typeof key !== 'string' || !safeEq(key, process.env.OPERATOR_API_KEY ?? '')) throw new UnauthorizedException();
    req.operator = String(req.headers['x-operator-id'] ?? 'operator');
    return true;
  }
}
