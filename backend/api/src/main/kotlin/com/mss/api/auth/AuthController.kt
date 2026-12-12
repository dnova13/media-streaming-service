package com.mss.api.auth

import com.mss.api.common.AppProperties
import com.mss.api.common.CurrentUser
import com.mss.api.common.IssuedToken
import jakarta.servlet.http.HttpServletResponse
import jakarta.validation.Valid
import jakarta.validation.constraints.Email
import jakarta.validation.constraints.Pattern
import jakarta.validation.constraints.Size
import org.springframework.http.HttpHeaders
import org.springframework.http.ResponseCookie
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.time.Duration
import java.time.Instant

data class SignupRequest(
    @field:Email val email: String,
    @field:Size(min = 8, max = 72) val password: String,
    @field:Size(min = 1, max = 50) val displayName: String,
    @field:Pattern(regexp = "^[a-z0-9_]{3,30}$", message = "영문 소문자, 숫자, _ 3~30자") val handle: String,
)

data class LoginRequest(val email: String, val password: String)

data class AuthUserResponse(val userId: String, val displayName: String)

data class TokenResponse(val token: String, val expiresAt: Instant)

@RestController
@RequestMapping("/api/auth")
class AuthController(private val auth: AuthService, private val props: AppProperties) {

    @PostMapping("/signup")
    fun signup(@Valid @RequestBody req: SignupRequest, response: HttpServletResponse): AuthUserResponse {
        val (user, token) = auth.signup(req.email, req.password, req.displayName, req.handle)
        setCookie(response, token)
        return AuthUserResponse(user.id.toString(), user.displayName)
    }

    @PostMapping("/login")
    fun login(@RequestBody req: LoginRequest, response: HttpServletResponse): AuthUserResponse {
        val (user, token) = auth.login(req.email, req.password)
        setCookie(response, token)
        return AuthUserResponse(user.id.toString(), user.displayName)
    }

    @PostMapping("/logout")
    fun logout(response: HttpServletResponse) {
        auth.logout(CurrentUser.jwt())
        response.addHeader(HttpHeaders.SET_COOKIE, cookie("", Duration.ZERO).toString())
    }

    /** 채팅 서버에 보낼 단기 토큰 */
    @PostMapping("/chat-token")
    fun chatToken(): TokenResponse = auth.chatToken(CurrentUser.id()).let { TokenResponse(it.token, it.expiresAt) }

    @GetMapping("/session")
    fun session(): AuthUserResponse {
        val jwt = CurrentUser.jwt()
        return AuthUserResponse(jwt.subject, jwt.getClaimAsString("name") ?: "")
    }

    private fun setCookie(response: HttpServletResponse, token: IssuedToken) {
        val maxAge = Duration.between(Instant.now(), token.expiresAt)
        response.addHeader(HttpHeaders.SET_COOKIE, cookie(token.token, maxAge).toString())
    }

    private fun cookie(value: String, maxAge: Duration) = ResponseCookie.from(props.cookie.name, value)
        .httpOnly(true)
        .secure(props.cookie.secure)
        .sameSite("Lax")
        .path("/")
        .maxAge(maxAge)
        .build()
}
