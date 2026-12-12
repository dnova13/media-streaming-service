package com.mss.api.common

import com.nimbusds.jose.jwk.RSAKey
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import java.nio.file.Files
import java.nio.file.Path
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPrivateCrtKey
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.RSAPublicKeySpec
import java.util.Base64

/**
 * JWT 서명용 RSA 키. mss.jwt.private-key-path 의 PEM(PKCS#8)을 읽고,
 * 파일이 없으면 새로 만들어 저장한다 (개발 편의. 운영에서는 미리 만들어 마운트).
 */
@Component
class JwtKeys(props: AppProperties) {
    private val log = LoggerFactory.getLogger(javaClass)
    val rsaKey: RSAKey = load(Path.of(props.jwt.privateKeyPath))

    private fun load(path: Path): RSAKey {
        val privateKey = if (Files.exists(path)) {
            val pem = Files.readString(path)
                .replace("-----BEGIN PRIVATE KEY-----", "")
                .replace("-----END PRIVATE KEY-----", "")
                .replace("\\s".toRegex(), "")
            KeyFactory.getInstance("RSA")
                .generatePrivate(PKCS8EncodedKeySpec(Base64.getDecoder().decode(pem))) as RSAPrivateCrtKey
        } else {
            log.warn("JWT 개인키가 없어 새로 생성합니다: {}", path.toAbsolutePath())
            val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
            path.toAbsolutePath().parent?.let { Files.createDirectories(it) }
            val body = Base64.getMimeEncoder(64, "\n".toByteArray()).encodeToString(pair.private.encoded)
            Files.writeString(path, "-----BEGIN PRIVATE KEY-----\n$body\n-----END PRIVATE KEY-----\n")
            pair.private as RSAPrivateCrtKey
        }
        val publicKey = KeyFactory.getInstance("RSA")
            .generatePublic(RSAPublicKeySpec(privateKey.modulus, privateKey.publicExponent)) as RSAPublicKey
        return RSAKey.Builder(publicKey).privateKey(privateKey).keyIDFromThumbprint().build()
    }
}
