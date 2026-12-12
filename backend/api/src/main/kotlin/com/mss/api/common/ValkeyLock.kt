package com.mss.api.common

import org.springframework.data.redis.core.StringRedisTemplate
import org.springframework.data.redis.core.script.DefaultRedisScript
import org.springframework.stereotype.Component
import java.time.Duration
import java.util.UUID

/** 예약 작업이 동시에 두 번 돌지 않게 하는 Valkey 락 (키: lock:{name}) */
@Component
class ValkeyLock(private val redis: StringRedisTemplate) {
    private val release = DefaultRedisScript(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        Long::class.java,
    )

    fun <T> run(name: String, ttl: Duration, block: () -> T): T? {
        val key = "lock:$name"
        val token = UUID.randomUUID().toString()
        if (redis.opsForValue().setIfAbsent(key, token, ttl) != true) return null
        try {
            return block()
        } finally {
            redis.execute(release, listOf(key), token)
        }
    }
}
