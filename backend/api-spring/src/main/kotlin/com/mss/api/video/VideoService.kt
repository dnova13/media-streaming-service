package com.mss.api.video

import com.mss.api.channel.ChannelRepository
import com.mss.api.common.ApiException
import com.mss.api.common.AppProperties
import com.mss.api.common.Audience
import com.mss.api.common.Ids
import com.mss.api.common.IssuedToken
import com.mss.api.common.TokenService
import com.mss.api.outbox.OutboxService
import com.mss.api.storage.ObjectStorage
import org.slf4j.LoggerFactory
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

data class CreatedVideo(val video: Video, val uploadToken: IssuedToken)

/** 영상 생성·수정·삭제와 처리 상태 변경 */
@Service
class VideoService(
    private val videos: VideoRepository,
    private val channels: ChannelRepository,
    private val tokens: TokenService,
    private val outbox: OutboxService,
    private val storage: ObjectStorage,
    private val props: AppProperties,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Transactional
    fun create(ownerId: Long, title: String, description: String, tags: List<String>, visibility: Visibility): CreatedVideo {
        val channel = channels.findByOwnerId(ownerId) ?: throw ApiException.notFound("채널")
        val video = videos.save(
            Video(
                id = Ids.videoId(),
                channelId = channel.id!!,
                ownerId = ownerId,
                title = title.trim().take(100),
                description = description.take(5000),
                tags = tags.joinToString(",") { it.trim() }.take(500),
                visibility = visibility,
            ),
        )
        return CreatedVideo(video, uploadToken(video))
    }

    /** 이어 올리기용 업로드 토큰 재발급 */
    @Transactional(readOnly = true)
    fun reissueUploadToken(ownerId: Long, videoId: String): IssuedToken {
        val video = owned(ownerId, videoId)
        if (video.status !in setOf(VideoStatus.UPLOAD_PENDING, VideoStatus.UPLOADING)) {
            throw ApiException.badRequest("업로드할 수 없는 상태입니다: ${video.status}")
        }
        return uploadToken(video)
    }

    @Transactional
    fun update(ownerId: Long, videoId: String, title: String?, description: String?, tags: List<String>?, visibility: Visibility?): Video {
        val video = owned(ownerId, videoId)
        title?.trim()?.takeIf { it.isNotEmpty() }?.let { video.title = it.take(100) }
        description?.let { video.description = it.take(5000) }
        tags?.let { video.tags = it.joinToString(",") { t -> t.trim() }.take(500) }
        visibility?.let { video.visibility = it }
        video.updatedAt = Instant.now()
        index(video.id, "upsert")
        return video
    }

    @Transactional
    fun delete(ownerId: Long, videoId: String) {
        val video = owned(ownerId, videoId)
        videos.delete(video)
        index(video.id, "delete")
        // 파일 삭제는 DB 롤백과 무관하게 진행해도 문제없음 (찌꺼기는 주기 청소가 처리)
        runCatching {
            storage.deletePrefix("vod/${video.id}/")
            storage.deletePrefix(Video.rawKey(video.id))
            video.sourceKey?.let { storage.delete(it) } // 라이브 녹화본은 live-archive/ 에 있다
        }.onFailure { log.warn("영상 파일 삭제 실패 {}: {}", video.id, it.message) }
    }

    /** 라이브 녹화본을 VOD로 등록하고 변환을 요청한다 */
    @Transactional
    fun createFromArchive(channelId: Long, ownerId: Long, sessionId: Long, title: String, sourceKey: String): Video {
        val video = videos.save(
            Video(
                id = Ids.videoId(),
                channelId = channelId,
                ownerId = ownerId,
                title = title.take(100),
                status = VideoStatus.UPLOADED,
                sourceKey = sourceKey,
                liveSessionId = sessionId,
            ),
        )
        requestTranscode(video)
        return video
    }

    /** 업로드 완료 → 변환 요청 (아웃박스, 같은 트랜잭션) */
    @Transactional(propagation = Propagation.MANDATORY)
    fun requestTranscode(video: Video) {
        outbox.publish("transcode.request", mapOf("videoId" to video.id, "sourceKey" to video.sourceKey))
    }

    @Transactional
    fun onTranscodeProgress(videoId: String, percent: Int) {
        val video = videos.findById(videoId).orElse(null) ?: return
        if (video.status == VideoStatus.UPLOADED || video.status == VideoStatus.TRANSCODING) {
            video.status = VideoStatus.TRANSCODING
            video.transcodeProgress = percent.coerceIn(0, 100)
            video.updatedAt = Instant.now()
        }
    }

    @Transactional
    fun onTranscodeDone(videoId: String, ready: Boolean, durationSec: Int?, error: String?) {
        val video = videos.findById(videoId).orElse(null) ?: return
        if (video.status == VideoStatus.READY) return // 중복 수신 (멱등)
        val now = Instant.now()
        if (ready) {
            video.status = VideoStatus.READY
            video.transcodeProgress = 100
            video.durationSec = durationSec
            video.publishedAt = video.publishedAt ?: now
            index(video.id, "upsert")
            if (!props.storage.keepOriginal) {
                video.sourceKey?.let { key -> runCatching { storage.delete(key) }; video.sourceDeleted = true }
            }
        } else {
            video.status = VideoStatus.FAILED
            video.failedAt = now
            video.failureReason = error?.take(1000)
        }
        video.updatedAt = now
    }

    @Transactional(readOnly = true)
    fun studioList(ownerId: Long, page: Int, size: Int): List<VideoDto> {
        val channel = channels.findByOwnerId(ownerId)
        return videos.findAllByOwnerIdOrderByCreatedAtDesc(ownerId, PageRequest.of(page, size))
            .map { VideoDto.of(it, channel, owner = true) }
    }

    fun owned(ownerId: Long, videoId: String): Video {
        val video = videos.findById(videoId).orElseThrow { ApiException.notFound("영상") }
        if (video.ownerId != ownerId) throw ApiException.forbidden()
        return video
    }

    private fun uploadToken(video: Video) =
        tokens.issue(Audience.UPLOAD, video.ownerId.toString(), props.jwt.uploadTtl, mapOf("vid" to video.id))

    private fun index(videoId: String, op: String) =
        outbox.publish("search.index", mapOf("entity" to "video", "id" to videoId, "op" to op))
}
