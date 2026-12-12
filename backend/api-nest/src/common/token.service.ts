import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { calculateJwkThumbprint, exportJWK, jwtVerify, SignJWT, type JWK, type JWTPayload } from 'jose';
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { config } from '../config';
import { Valkey } from './valkey';

/** contracts/jwt-claims.md 의 토큰 종류 */
export const Audience = { ACCESS: 'mss', CHAT: 'mss-chat', UPLOAD: 'mss-upload' } as const;
type Audience = (typeof Audience)[keyof typeof Audience];

export interface IssuedToken {
  token: string;
  expiresAt: string;
}

export type Claims = JWTPayload & { sub: string; jti: string; exp: number; name?: string; vid?: string };

/** JWT 서명과 검증. Spring 버전과 같은 키 파일을 써서, 서버를 바꿔도 로그인이 유지된다 */
@Injectable()
export class TokenService implements OnModuleInit {
  private readonly log = new Logger(TokenService.name);
  private privateKey!: KeyObject;
  private publicKey!: KeyObject;
  private publicJwk!: JWK & { kid: string };

  constructor(private readonly valkey: Valkey) {}

  async onModuleInit() {
    this.privateKey = this.loadKey(resolve(config.jwt.privateKeyPath));
    this.publicKey = createPublicKey(this.privateKey);
    const jwk = await exportJWK(this.publicKey);
    this.publicJwk = { ...jwk, kid: await calculateJwkThumbprint(jwk) };
  }

  /** PEM(PKCS#8)을 읽고, 파일이 없으면 새로 만들어 저장한다 (개발 편의. 운영에서는 미리 만들어 마운트) */
  private loadKey(path: string): KeyObject {
    if (!existsSync(path)) {
      this.log.warn(`JWT 개인키가 없어 새로 생성합니다: ${path}`);
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    }
    return createPrivateKey(readFileSync(path));
  }

  /** JWKS: 채팅 서버 등이 JWT를 검증할 공개키 */
  jwks() {
    return { keys: [this.publicJwk] };
  }

  async issue(audience: Audience, subject: string, ttlSec: number, claims: Record<string, string> = {}): Promise<IssuedToken> {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: this.publicJwk.kid })
      .setIssuer(config.jwt.issuer)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt(now)
      .setExpirationTime(now + ttlSec)
      .setJti(randomUUID())
      .sign(this.privateKey);
    return { token, expiresAt: new Date((now + ttlSec) * 1000).toISOString() };
  }

  /** 유효하지 않거나 로그아웃된 토큰이면 null */
  async verifyAccess(token: string): Promise<Claims | null> {
    const claims = await this.verify(token, Audience.ACCESS);
    if (!claims || (await this.valkey.exists(`jwt:revoked:${claims.jti}`))) return null;
    return claims;
  }

  verifyUpload(token: string): Promise<Claims | null> {
    return this.verify(token, Audience.UPLOAD);
  }

  async revoke(claims: Claims): Promise<void> {
    const ttl = claims.exp - Math.floor(Date.now() / 1000);
    if (ttl > 0) await this.valkey.set(`jwt:revoked:${claims.jti}`, '1', 'EX', ttl);
  }

  private async verify(token: string, audience: Audience): Promise<Claims | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        issuer: config.jwt.issuer,
        audience,
        algorithms: ['RS256'],
        requiredClaims: ['sub', 'jti', 'exp'],
        clockTolerance: 60,
      });
      return payload as Claims;
    } catch {
      return null;
    }
  }
}
