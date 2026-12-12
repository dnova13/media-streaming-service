package com.mss.api.auth

import com.mss.api.common.ApiException
import com.mss.api.common.AppProperties
import com.mss.api.common.Audience
import com.mss.api.common.IssuedToken
import com.mss.api.common.TokenService
import org.springframework.context.ApplicationEventPublisher
import org.springframework.http.HttpStatus
import org.springframework.security.crypto.password.PasswordEncoder
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class AuthService(
    private val users: UserRepository,
    private val passwordEncoder: PasswordEncoder,
    private val tokens: TokenService,
    private val events: ApplicationEventPublisher,
    private val props: AppProperties,
) {
    @Transactional
    fun signup(email: String, password: String, displayName: String, handle: String): Pair<User, IssuedToken> {
        val normalized = email.trim().lowercase()
        if (users.existsByEmail(normalized)) throw ApiException.conflict("EMAIL_TAKEN", "이미 가입된 이메일입니다")
        val user = users.save(
            User(email = normalized, passwordHash = passwordEncoder.encode(password)!!, displayName = displayName.trim()),
        )
        events.publishEvent(UserRegisteredEvent(user.id!!, handle, user.displayName))
        return user to accessToken(user)
    }

    @Transactional(readOnly = true)
    fun login(email: String, password: String): Pair<User, IssuedToken> {
        val user = users.findByEmail(email.trim().lowercase())
        if (user == null || !passwordEncoder.matches(password, user.passwordHash)) {
            throw ApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "이메일 또는 비밀번호가 올바르지 않습니다")
        }
        return user to accessToken(user)
    }

    fun logout(jwt: Jwt) = tokens.revoke(jwt)

    @Transactional(readOnly = true)
    fun chatToken(userId: Long): IssuedToken {
        val user = users.findById(userId).orElseThrow { ApiException.unauthorized() }
        return tokens.issue(Audience.CHAT, userId.toString(), props.jwt.chatTtl, mapOf("name" to user.displayName))
    }

    private fun accessToken(user: User) =
        tokens.issue(Audience.ACCESS, user.id.toString(), props.jwt.accessTtl, mapOf("name" to user.displayName))
}
