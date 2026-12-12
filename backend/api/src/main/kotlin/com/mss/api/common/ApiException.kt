package com.mss.api.common

import org.springframework.http.HttpStatus

/** 컨트롤러 밖으로 나가면 { code, message } JSON으로 변환된다 */
class ApiException(
    val status: HttpStatus,
    val code: String,
    override val message: String,
) : RuntimeException(message) {
    companion object {
        fun notFound(what: String) = ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "$what 을(를) 찾을 수 없습니다")
        fun forbidden() = ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "권한이 없습니다")
        fun unauthorized() = ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "로그인이 필요합니다")
        fun badRequest(message: String) = ApiException(HttpStatus.BAD_REQUEST, "BAD_REQUEST", message)
        fun conflict(code: String, message: String) = ApiException(HttpStatus.CONFLICT, code, message)
    }
}
