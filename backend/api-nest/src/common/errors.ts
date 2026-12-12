import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';

/** { code, message } JSON으로 응답되는 예외 */
export class ApiException extends HttpException {
  constructor(status: number, code: string, message: string) {
    super({ code, message }, status);
  }
  static notFound = (what: string) => new ApiException(404, 'NOT_FOUND', `${what} 을(를) 찾을 수 없습니다`);
  static forbidden = () => new ApiException(403, 'FORBIDDEN', '권한이 없습니다');
  static unauthorized = () => new ApiException(401, 'UNAUTHORIZED', '로그인이 필요합니다');
  static badRequest = (message: string) => new ApiException(400, 'BAD_REQUEST', message);
  static conflict = (code: string, message: string) => new ApiException(409, code, message);
}

/** 모든 예외를 { code, message } 로 바꾼다 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger(ErrorFilter.name);

  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return res.end();
    const { status, body } = this.describe(e);
    res.status(status).json(body);
  }

  private describe(e: unknown): { status: number; body: unknown } {
    if (e instanceof ApiException) return { status: e.getStatus(), body: e.getResponse() };
    const status = e instanceof HttpException ? e.getStatus() : 500;
    if (status === 503) return { status, body: (e as HttpException).getResponse() }; // 상태 확인
    if (status === 404) return { status, body: { code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다' } };
    if (status === 413) return { status, body: { code: 'TOO_LARGE', message: '요청 본문이 너무 큽니다' } };
    if (status < 500) return { status, body: { code: 'BAD_REQUEST', message: '요청 본문을 읽을 수 없습니다' } };
    this.log.error('처리되지 않은 예외', e instanceof Error ? e.stack : String(e));
    return { status: 500, body: { code: 'INTERNAL', message: '서버 오류가 발생했습니다' } };
  }
}
