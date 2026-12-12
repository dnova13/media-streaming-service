package com.mss.api.common

import org.springframework.boot.context.properties.ConfigurationProperties
import java.time.Duration

/** application.properties 의 mss.* 설정 */
@ConfigurationProperties("mss")
data class AppProperties(
    val jwt: Jwt,
    val cookie: Cookie,
    val nats: Nats,
    val storage: Storage,
    val upload: Upload,
    val internalToken: String,
    val search: Search,
    val live: Live,
    val analytics: Analytics,
) {
    data class Jwt(
        val issuer: String,
        val privateKeyPath: String,
        val accessTtl: Duration,
        val chatTtl: Duration,
        val uploadTtl: Duration,
    )

    data class Cookie(val name: String, val secure: Boolean)

    data class Nats(val url: String, val user: String = "", val password: String = "")

    data class Storage(
        /** fs | seaweed */
        val backend: String,
        val fsRoot: String,
        val s3Endpoint: String,
        val s3Bucket: String,
        val s3Region: String,
        val s3AccessKey: String = "",
        val s3SecretKey: String = "",
        val keepOriginal: Boolean,
    )

    data class Upload(
        val maxSizeBytes: Long,
        val idleExpire: Duration,
        val maxAge: Duration,
        val failedRetention: Duration,
        val tusdInternalUrl: String,
    )

    data class Search(val url: String, val apiKey: String = "", val reindexOnStart: Boolean)

    data class Live(val ingestUrl: String)

    data class Analytics(val enabled: Boolean)
}
