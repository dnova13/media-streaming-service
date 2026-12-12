import { Body, Controller, Get, Injectable, Post, Res } from '@nestjs/common';
import { compare, hash } from 'bcryptjs';
import type { Response } from 'express';
import { z } from 'zod';
import { ChannelService } from '../channel/channel';
import { CurrentClaims, Public, UserId } from '../common/auth';
import { ApiException } from '../common/errors';
import { Audience, TokenService, type Claims, type IssuedToken } from '../common/token.service';
import { Validate } from '../common/validation';
import { config } from '../config';
import { Db } from '../db/db.service';

const BCRYPT_ROUNDS = 10; // Spring BCryptPasswordEncoder의 기본값과 같다

const signupSchema = z.object({
  email: z.email('이메일 형식이 아닙니다').max(255),
  // bcrypt는 72바이트까지만 쓰므로 그보다 길면 거절한다
  password: z.string().min(8, '8자 이상이어야 합니다').refine((p) => Buffer.byteLength(p) <= 72, '72바이트를 넘을 수 없습니다'),
  displayName: z.string().min(1, '비워 둘 수 없습니다').max(50, '50자까지 쓸 수 있습니다'),
  handle: z.string().regex(/^[a-z0-9_]{3,30}$/, '영문 소문자, 숫자, _ 3~30자'),
});
const loginSchema = z.object({ email: z.string(), password: z.string() });

interface User {
  id: number;
  passwordHash: string;
  displayName: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly channels: ChannelService,
  ) {}

  async signup(req: z.infer<typeof signupSchema>): Promise<User> {
    const passwordHash = await hash(req.password, BCRYPT_ROUNDS);
    return this.db.tx(async (tx) => {
      const user = await tx.one<User>(
        'INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING *',
        [req.email.trim().toLowerCase(), passwordHash, req.displayName.trim()],
      );
      if (!user) throw ApiException.conflict('EMAIL_TAKEN', '이미 가입된 이메일입니다');
      await this.channels.create(tx, user.id, req.handle, user.displayName);
      return user;
    });
  }

  async login(email: string, password: string): Promise<User> {
    const user = await this.db.one<User>('SELECT * FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    if (!user || !(await compare(password, user.passwordHash))) {
      throw new ApiException(401, 'INVALID_CREDENTIALS', '이메일 또는 비밀번호가 올바르지 않습니다');
    }
    return user;
  }

  accessToken(user: User): Promise<IssuedToken> {
    return this.tokens.issue(Audience.ACCESS, String(user.id), config.jwt.accessTtl, { name: user.displayName });
  }

  async chatToken(userId: number): Promise<IssuedToken> {
    const user = await this.db.one<User>('SELECT * FROM users WHERE id = $1', [userId]);
    if (!user) throw ApiException.unauthorized();
    return this.tokens.issue(Audience.CHAT, String(userId), config.jwt.chatTtl, { name: user.displayName });
  }
}

@Controller('api')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  @Public()
  @Post('auth/signup')
  async signup(@Body(new Validate(signupSchema)) req: z.infer<typeof signupSchema>, @Res({ passthrough: true }) res: Response) {
    return this.start(await this.auth.signup(req), res);
  }

  @Public()
  @Post('auth/login')
  async login(@Body(new Validate(loginSchema)) req: z.infer<typeof loginSchema>, @Res({ passthrough: true }) res: Response) {
    return this.start(await this.auth.login(req.email, req.password), res);
  }

  @Post('auth/logout')
  async logout(@CurrentClaims() claims: Claims, @Res({ passthrough: true }) res: Response) {
    await this.tokens.revoke(claims);
    this.setCookie(res, '', 0);
  }

  /** 채팅 서버에 보낼 단기 토큰 */
  @Post('auth/chat-token')
  chatToken(@UserId() userId: number) {
    return this.auth.chatToken(userId);
  }

  @Get('auth/session')
  session(@CurrentClaims() claims: Claims) {
    return { userId: claims.sub, displayName: claims.name ?? '' };
  }

  @Get('.well-known/jwks.json')
  jwks() {
    return this.tokens.jwks();
  }

  private async start(user: User, res: Response) {
    this.setCookie(res, (await this.auth.accessToken(user)).token, config.jwt.accessTtl);
    return { userId: String(user.id), displayName: user.displayName };
  }

  private setCookie(res: Response, value: string, maxAgeSec: number) {
    res.cookie(config.cookie.name, value, { httpOnly: true, secure: config.cookie.secure, sameSite: 'lax', path: '/', maxAge: maxAgeSec * 1000 });
  }
}
