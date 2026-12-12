package com.mss.api.live

import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.Table
import org.springframework.data.jpa.repository.JpaRepository
import java.time.Instant

@Entity
@Table(name = "live_sessions")
class LiveSession(
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    var id: Long? = null,
    var channelId: Long,
    var title: String,
    var startedAt: Instant = Instant.now(),
    var endedAt: Instant? = null,
    var archiveVideoId: String? = null,
)

interface LiveSessionRepository : JpaRepository<LiveSession, Long> {
    fun findFirstByChannelIdAndEndedAtIsNullOrderByStartedAtDesc(channelId: Long): LiveSession?
}

data class LiveDto(
    val channelId: String,
    val handle: String,
    val channelName: String,
    val isLive: Boolean,
    val title: String,
    val startedAt: Instant?,
    val viewers: Long,
    /** 채팅 방 이름 */
    val room: String,
    val playbackUrl: String?,
)

/** MediaMTX 외부 HTTP 인증 요청 (authHTTPAddress) */
data class MediaMtxAuthRequest(
    val user: String? = null,
    val password: String? = null,
    val token: String? = null,
    val ip: String? = null,
    val action: String? = null,
    val path: String? = null,
    val protocol: String? = null,
    val id: String? = null,
    val query: String? = null,
)
