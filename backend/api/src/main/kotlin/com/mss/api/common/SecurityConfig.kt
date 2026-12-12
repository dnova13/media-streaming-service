package com.mss.api.common

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.config.http.SessionCreationPolicy
import org.springframework.security.core.context.SecurityContextHolder
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.security.oauth2.jwt.JwtException
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken
import org.springframework.security.oauth2.server.resource.web.BearerTokenResolver
import org.springframework.security.oauth2.server.resource.web.DefaultBearerTokenResolver
import org.springframework.security.web.AuthenticationEntryPoint
import org.springframework.security.web.SecurityFilterChain
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@Configuration
class SecurityConfig {

    @Bean
    fun passwordEncoder(): PasswordEncoder = BCryptPasswordEncoder()

    @Bean
    fun securityFilterChain(
        http: HttpSecurity,
        tokens: TokenService,
        props: AppProperties,
        objectMapper: ObjectMapper,
    ): SecurityFilterChain {
        val entryPoint = AuthenticationEntryPoint { _, response, _ ->
            response.status = 401
            response.contentType = MediaType.APPLICATION_JSON_VALUE
            response.characterEncoding = "UTF-8"
            objectMapper.writeValue(response.outputStream, ErrorBody("UNAUTHORIZED", "로그인이 필요합니다"))
        }
        http
            // 쿠키는 SameSite=Lax + JSON 본문만 받으므로 CSRF 토큰은 쓰지 않음
            .csrf { it.disable() }
            .sessionManagement { it.sessionCreationPolicy(SessionCreationPolicy.STATELESS) }
            .authorizeHttpRequests {
                it.requestMatchers("/internal/**", "/actuator/**", "/api/docs/**").permitAll()
                    .requestMatchers("/api/studio/**", "/api/me").authenticated()
                    .requestMatchers(HttpMethod.POST, "/api/auth/signup", "/api/auth/login").permitAll()
                    .requestMatchers(HttpMethod.POST, "/api/videos/*/views", "/api/lives/*/heartbeat", "/api/events").permitAll()
                    .requestMatchers(HttpMethod.GET, "/api/**").permitAll()
                    .anyRequest().authenticated()
            }
            .oauth2ResourceServer {
                it.bearerTokenResolver(CookieOrHeaderTokenResolver(props.cookie.name, tokens))
                it.authenticationEntryPoint(entryPoint)
                it.jwt { jwt -> jwt.decoder(tokens.accessDecoder) }
            }
            .exceptionHandling { it.authenticationEntryPoint(entryPoint) }
        return http.build()
    }
}

/**
 * Authorization 헤더가 있으면 그것을, 없으면 httpOnly 쿠키를 쓴다.
 * 쿠키 토큰이 만료·폐기된 경우에는 null을 돌려 게스트로 처리한다 (공개 페이지가 401로 깨지지 않게).
 */
class CookieOrHeaderTokenResolver(
    private val cookieName: String,
    private val tokens: TokenService,
) : BearerTokenResolver {
    private val header = DefaultBearerTokenResolver()

    override fun resolve(request: HttpServletRequest): String? {
        header.resolve(request)?.let { return it }
        val value = request.cookies?.firstOrNull { it.name == cookieName }?.value ?: return null
        return try {
            tokens.accessDecoder.decode(value)
            value
        } catch (e: JwtException) {
            null
        }
    }
}

/** 현재 요청의 로그인 사용자 */
object CurrentUser {
    private fun token() = SecurityContextHolder.getContext().authentication as? JwtAuthenticationToken

    fun idOrNull(): Long? = token()?.token?.subject?.toLongOrNull()

    fun id(): Long = idOrNull() ?: throw ApiException.unauthorized()

    fun jwt() = token()?.token ?: throw ApiException.unauthorized()
}

/** JWKS: 채팅 서버 등이 JWT를 검증할 공개키 */
@RestController
class JwksController(private val keys: JwtKeys) {
    @GetMapping("/api/.well-known/jwks.json")
    fun jwks(): Map<String, Any> = com.nimbusds.jose.jwk.JWKSet(keys.rsaKey.toPublicJWK()).toJSONObject()
}
