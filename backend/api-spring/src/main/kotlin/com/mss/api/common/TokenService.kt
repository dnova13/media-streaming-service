package com.mss.api.common

import com.nimbusds.jose.jwk.JWKSet
import com.nimbusds.jose.jwk.source.ImmutableJWKSet
import com.nimbusds.jose.proc.SecurityContext
import org.springframework.data.redis.core.StringRedisTemplate
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator
import org.springframework.security.oauth2.core.OAuth2Error
import org.springframework.security.oauth2.core.OAuth2TokenValidator
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm
import org.springframework.security.oauth2.jwt.JwsHeader
import org.springframework.security.oauth2.jwt.Jwt
import org.springframework.security.oauth2.jwt.JwtClaimsSet
import org.springframework.security.oauth2.jwt.JwtDecoder
import org.springframework.security.oauth2.jwt.JwtEncoderParameters
import org.springframework.security.oauth2.jwt.JwtException
import org.springframework.security.oauth2.jwt.JwtValidators
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder
import org.springframework.stereotype.Component
import java.time.Duration
import java.time.Instant
import java.util.UUID

/** contracts/jwt-claims.md 의 토큰 종류 */
object Audience {
    const val ACCESS = "mss"
    const val CHAT = "mss-chat"
    const val UPLOAD = "mss-upload"
}

data class IssuedToken(val token: String, val jti: String, val expiresAt: Instant)

@Component
class TokenService(
    private val keys: JwtKeys,
    private val props: AppProperties,
    private val redis: StringRedisTemplate,
) {
    private val encoder = NimbusJwtEncoder(ImmutableJWKSet<SecurityContext>(JWKSet(keys.rsaKey)))

    val accessDecoder: JwtDecoder = decoder(Audience.ACCESS, checkRevoked = true)
    private val uploadDecoder: JwtDecoder = decoder(Audience.UPLOAD, checkRevoked = false)

    fun issue(audience: String, subject: String, ttl: Duration, claims: Map<String, Any> = emptyMap()): IssuedToken {
        val now = Instant.now()
        val jti = UUID.randomUUID().toString()
        val set = JwtClaimsSet.builder()
            .issuer(props.jwt.issuer)
            .audience(listOf(audience))
            .subject(subject)
            .issuedAt(now)
            .expiresAt(now.plus(ttl))
            .id(jti)
            .claims { it.putAll(claims) }
            .build()
        val header = JwsHeader.with(SignatureAlgorithm.RS256).keyId(keys.rsaKey.keyID).build()
        val token = encoder.encode(JwtEncoderParameters.from(header, set)).tokenValue
        return IssuedToken(token, jti, now.plus(ttl))
    }

    fun decodeUpload(token: String): Jwt? = try {
        uploadDecoder.decode(token)
    } catch (e: JwtException) {
        null
    }

    fun revoke(jwt: Jwt) {
        val ttl = Duration.between(Instant.now(), jwt.expiresAt ?: Instant.now())
        if (!ttl.isNegative && !ttl.isZero) redis.opsForValue().set("jwt:revoked:${jwt.id}", "1", ttl)
    }

    private fun decoder(audience: String, checkRevoked: Boolean): JwtDecoder {
        val decoder = NimbusJwtDecoder.withPublicKey(keys.rsaKey.toRSAPublicKey()).build()
        val validators = mutableListOf<OAuth2TokenValidator<Jwt>>(
            JwtValidators.createDefaultWithIssuer(props.jwt.issuer),
            OAuth2TokenValidator { jwt ->
                if (jwt.audience.contains(audience)) OAuth2TokenValidatorResult.success()
                else OAuth2TokenValidatorResult.failure(OAuth2Error("invalid_token", "audience 불일치", null))
            },
        )
        if (checkRevoked) {
            validators += OAuth2TokenValidator { jwt ->
                if (redis.hasKey("jwt:revoked:${jwt.id}")) {
                    OAuth2TokenValidatorResult.failure(OAuth2Error("invalid_token", "로그아웃된 토큰", null))
                } else {
                    OAuth2TokenValidatorResult.success()
                }
            }
        }
        decoder.setJwtValidator(DelegatingOAuth2TokenValidator(validators))
        return decoder
    }
}
