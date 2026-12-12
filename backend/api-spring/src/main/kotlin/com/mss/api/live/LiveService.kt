package com.mss.api.live

import com.mss.api.channel.Channel
import com.mss.api.channel.ChannelRepository
import com.mss.api.common.ApiException
import com.mss.api.common.Ids
import com.mss.api.outbox.OutboxService
import com.mss.api.video.VideoService
import org.slf4j.LoggerFactory
import org.springframework.data.redis.core.StringRedisTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.net.InetAddress
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Service
class LiveService(
    private val channels: ChannelRepository,
    private val sessions: LiveSessionRepository,
    private val outbox: OutboxService,
    private val videoService: VideoService,
    private val redis: StringRedisTemplate,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * MediaMTX 인증. publish는 스트림 키가 맞아야 하고,
     * read(라이브 트랜스코더가 읽는 것)는 내부 네트워크에서만 허용한다.
     */
    fun authorize(req: MediaMtxAuthRequest): Boolean = when (req.action) {
        "publish" -> streamKeyOf(req.path)?.let { channels.findByStreamKey(it) } != null
        else -> isInternal(req.ip)
    }

    @Transactional
    fun onReady(path: String) {
        val channel = channelOf(path) ?: return
        if (channel.isLive) return
        val now = Instant.now()
        channel.isLive = true
        channel.liveStartedAt = now
        val title = channel.liveTitle.ifBlank { "${channel.name}의 방송" }
        val session = sessions.save(LiveSession(channelId = channel.id!!, title = title, startedAt = now))
        outbox.publish(
            "live.started",
            mapOf("channelId" to channel.id.toString(), "sessionId" to session.id.toString(), "streamPath" to path),
        )
        log.info("방송 시작: 채널 {} 세션 {}", channel.id, session.id)
    }

    @Transactional
    fun onNotReady(path: String) {
        val channel = channelOf(path) ?: return
        channel.isLive = false
        val session = sessions.findFirstByChannelIdAndEndedAtIsNullOrderByStartedAtDesc(channel.id!!) ?: return
        session.endedAt = Instant.now()
        outbox.publish("live.ended", mapOf("channelId" to channel.id.toString(), "sessionId" to session.id.toString()))
        redis.delete("live:viewers:${channel.id}")
        log.info("방송 종료: 채널 {} 세션 {}", channel.id, session.id)
    }

    /** live.archived: 녹화본을 VOD로 등록 */
    @Transactional
    fun onArchived(sessionId: Long, sourceKey: String) {
        val session = sessions.findById(sessionId).orElse(null) ?: return
        if (session.archiveVideoId != null) return // 멱등
        val channel = channels.findById(session.channelId).orElse(null) ?: return
        val date = DateTimeFormatter.ofPattern("yyyy-MM-dd").withZone(ZoneId.of("Asia/Seoul")).format(session.startedAt)
        val video = videoService.createFromArchive(channel.id!!, channel.ownerId, sessionId, "${session.title} ($date)", sourceKey)
        session.archiveVideoId = video.id
    }

    @Transactional(readOnly = true)
    fun liveChannels(): List<LiveDto> = channels.findAllByIsLiveTrueOrderByLiveStartedAtDesc().map(::toDto)

    @Transactional(readOnly = true)
    fun byHandle(handle: String): LiveDto = toDto(channels.findByHandle(handle) ?: throw ApiException.notFound("채널"))

    /** 시청자 하트비트 → 최근 60초 안의 시청자 수 */
    fun heartbeat(channelId: Long, viewerId: String): Long {
        val key = "live:viewers:$channelId"
        val now = System.currentTimeMillis()
        redis.opsForZSet().add(key, viewerId.take(64), now.toDouble())
        return viewers(channelId, now)
    }

    @Transactional
    fun rotateKey(ownerId: Long): Channel {
        val channel = channels.findByOwnerId(ownerId) ?: throw ApiException.notFound("채널")
        if (channel.isLive) throw ApiException.badRequest("방송 중에는 스트림 키를 바꿀 수 없습니다")
        channel.streamKey = Ids.secret()
        return channel
    }

    @Transactional
    fun updateTitle(ownerId: Long, title: String): Channel {
        val channel = channels.findByOwnerId(ownerId) ?: throw ApiException.notFound("채널")
        channel.liveTitle = title.trim().take(100)
        return channel
    }

    private fun viewers(channelId: Long, now: Long = System.currentTimeMillis()): Long {
        val key = "live:viewers:$channelId"
        redis.opsForZSet().removeRangeByScore(key, 0.0, (now - Duration.ofSeconds(60).toMillis()).toDouble())
        return redis.opsForZSet().zCard(key) ?: 0
    }

    private fun toDto(c: Channel) = LiveDto(
        channelId = c.id.toString(),
        handle = c.handle,
        channelName = c.name,
        isLive = c.isLive,
        title = c.liveTitle.ifBlank { "${c.name}의 방송" },
        startedAt = if (c.isLive) c.liveStartedAt else null,
        viewers = if (c.isLive) viewers(c.id!!) else 0,
        room = c.room,
        playbackUrl = if (c.isLive) "/live/${c.id}/master.m3u8" else null,
    )

    private fun channelOf(path: String): Channel? = streamKeyOf(path)?.let { channels.findByStreamKey(it) }

    /** MediaMTX 경로 "live/{streamKey}" */
    private fun streamKeyOf(path: String?): String? =
        path?.removePrefix("/")?.takeIf { it.startsWith("live/") }?.removePrefix("live/")?.takeIf { it.isNotBlank() }

    private fun isInternal(ip: String?): Boolean = runCatching {
        val addr = InetAddress.getByName(ip ?: return false)
        addr.isLoopbackAddress || addr.isSiteLocalAddress
    }.getOrDefault(false)
}
