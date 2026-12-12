package com.mss.api.stats

import com.fasterxml.jackson.databind.ObjectMapper
import com.mss.api.common.AppProperties
import com.mss.api.common.ValkeyLock
import com.mss.api.video.VideoQueryService
import com.mss.api.video.VideoRepository
import org.apache.kafka.clients.admin.NewTopic
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.ObjectProvider
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.data.redis.core.ScanOptions
import org.springframework.data.redis.core.StringRedisTemplate
import org.springframework.http.ResponseEntity
import org.springframework.kafka.config.TopicBuilder
import org.springframework.kafka.core.KafkaTemplate
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Duration
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val DAY: DateTimeFormatter = DateTimeFormatter.BASIC_ISO_DATE
private fun today(): String = LocalDate.now(ZoneId.of("Asia/Seoul")).format(DAY)

/** 조회수 완충: 재생마다 DB에 쓰지 않고 Valkey INCR → 1분마다 PostgreSQL 반영 */
@Component
class ViewCounter(
    private val redis: StringRedisTemplate,
    private val videos: VideoRepository,
    private val lock: ValkeyLock,
    private val tx: TransactionTemplate,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    fun record(videoId: String) {
        redis.opsForValue().increment("views:video:$videoId")
        val rankKey = "rank:videos:${today()}"
        redis.opsForZSet().incrementScore(rankKey, videoId, 1.0)
        redis.expire(rankKey, Duration.ofDays(3))
    }

    @Scheduled(fixedDelay = 60_000, initialDelay = 30_000)
    fun flush() {
        lock.run("views-flush", Duration.ofMinutes(2)) {
            val keys = mutableListOf<String>()
            redis.scan(ScanOptions.scanOptions().match("views:video:*").count(500).build()).use { c -> c.forEach(keys::add) }
            var total = 0L
            keys.forEach { key ->
                val n = redis.opsForValue().getAndDelete(key)?.toLongOrNull() ?: return@forEach
                if (n <= 0) return@forEach
                tx.executeWithoutResult { videos.incrementViews(key.removePrefix("views:video:"), n) }
                total += n
            }
            if (total > 0) log.debug("조회수 {}건 반영", total)
        }
    }

    fun trendingIds(limit: Int): List<String> =
        redis.opsForZSet().reverseRange("rank:videos:${today()}", 0, (limit - 1).toLong())?.toList() ?: emptyList()
}

@Configuration
@ConditionalOnProperty("mss.analytics.enabled", havingValue = "true")
class AnalyticsTopics {
    @Bean fun playbackTopic(): NewTopic = TopicBuilder.name("playback.events").partitions(3).replicas(1).build()
    @Bean fun engagementTopic(): NewTopic = TopicBuilder.name("engagement.events").partitions(3).replicas(1).build()
}

data class AnalyticsBatch(val events: List<Map<String, Any?>> = emptyList())

@RestController
class StatsController(
    private val views: ViewCounter,
    private val query: VideoQueryService,
    private val kafka: ObjectProvider<KafkaTemplate<String, String>>,
    private val mapper: ObjectMapper,
    private val props: AppProperties,
) {
    private val playbackTypes = setOf("play", "pause", "seek", "buffer", "heartbeat", "ended", "leave")

    @PostMapping("/api/videos/{id}/views")
    fun view(@PathVariable id: String): ResponseEntity<Void> {
        views.record(id)
        return ResponseEntity.accepted().build()
    }

    @GetMapping("/api/videos/trending")
    fun trending(@RequestParam(defaultValue = "12") limit: Int) = query.byIds(views.trendingIds(limit.coerceIn(1, 50)))

    /** 3단계 분석 이벤트. analytics가 꺼져 있으면 받기만 하고 버린다. */
    @PostMapping("/api/events")
    fun events(@RequestBody batch: AnalyticsBatch): ResponseEntity<Void> {
        if (props.analytics.enabled) {
            val template = kafka.ifAvailable
            batch.events.take(100).forEach { e ->
                val type = e["type"]?.toString() ?: return@forEach
                val topic = if (type in playbackTypes) "playback.events" else "engagement.events"
                val key = (e["videoId"] ?: e["targetId"])?.toString() ?: type
                template?.send(topic, key, mapper.writeValueAsString(e))
            }
        }
        return ResponseEntity.accepted().build()
    }
}
