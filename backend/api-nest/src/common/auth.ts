import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { config } from '../config';
import { ApiException } from './errors';
import { TokenService, type Claims } from './token.service';

type AuthedRequest = Request & { claims?: Claims };

const PUBLIC = 'public';
/** 로그인 없이 쓸 수 있는 쓰기 요청 */
export const Public = () => SetMetadata(PUBLIC, true);

/**
 * 조회(GET)는 공개, 쓰기와 스튜디오는 로그인이 필요하다.
 * Authorization 헤더가 있으면 그것을, 없으면 httpOnly 쿠키를 쓴다.
 * 쿠키 토큰이 만료·폐기된 경우에는 게스트로 처리한다 (공개 페이지가 401로 깨지지 않게).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (!req.path.startsWith('/api/')) return true; // /internal, /actuator 는 Nginx가 외부에서 막는다

    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const token = bearer ?? readCookie(req, config.cookie.name);
    req.claims = (token && (await this.tokens.verifyAccess(token))) || undefined;
    if (bearer && !req.claims) throw ApiException.unauthorized();

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC, [ctx.getHandler(), ctx.getClass()]) ?? false;
    const needsLogin = req.path.startsWith('/api/studio/') || (req.method !== 'GET' && req.method !== 'HEAD' && !isPublic);
    if (needsLogin && !req.claims) throw ApiException.unauthorized();
    return true;
  }
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=') || undefined;
  }
  return undefined;
}

const claimsOf = (ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AuthedRequest>().claims;

/** 로그인한 사용자의 토큰. 없으면 401 */
export const CurrentClaims = createParamDecorator((_: unknown, ctx: ExecutionContext): Claims => {
  const claims = claimsOf(ctx);
  if (!claims) throw ApiException.unauthorized();
  return claims;
});

/** 로그인한 사용자 ID. 없으면 401 */
export const UserId = createParamDecorator((_: unknown, ctx: ExecutionContext): number => {
  const claims = claimsOf(ctx);
  if (!claims) throw ApiException.unauthorized();
  return Number(claims.sub);
});

/** 로그인한 사용자 ID. 게스트면 null */
export const OptionalUserId = createParamDecorator((_: unknown, ctx: ExecutionContext): number | null => {
  const claims = claimsOf(ctx);
  return claims ? Number(claims.sub) : null;
});
