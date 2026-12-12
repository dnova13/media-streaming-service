import { Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from './config';

export interface ChatUser {
  id: string;
  name: string;
}

/** api의 JWKS로 채팅 토큰(aud=mss-chat) 검증. jose가 키 캐시와 kid 교체를 처리한다. */
@Injectable()
export class AuthService {
  private readonly jwks = createRemoteJWKSet(new URL(config.jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 300_000 });

  async verify(token: string): Promise<ChatUser> {
    const { payload } = await jwtVerify(token, this.jwks, {
      issuer: config.jwtIssuer,
      audience: 'mss-chat',
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub'],
    });
    return { id: String(payload.sub), name: typeof payload.name === 'string' ? payload.name : '' };
  }
}
