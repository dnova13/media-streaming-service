package com.mss.api.common

import java.security.SecureRandom

object Ids {
    private const val ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"
    private val random = SecureRandom()

    /** 영상 ID: URL에 안전한 11자 (추측 불가) */
    fun videoId(): String = random(11)

    /** 스트림 키 등 비밀 토큰 */
    fun secret(length: Int = 32): String = random(length)

    private fun random(length: Int): String =
        buildString(length) { repeat(length) { append(ALPHABET[random.nextInt(ALPHABET.length)]) } }
}
