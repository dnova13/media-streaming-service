package com.mss.api.video

import com.linecorp.kotlinjdsl.support.spring.data.jpa.repository.KotlinJdslJpqlExecutor
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.LockModeType
import jakarta.persistence.Table
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import java.time.Instant

enum class VideoStatus { UPLOAD_PENDING, UPLOADING, UPLOADED, TRANSCODING, READY, FAILED, UPLOAD_EXPIRED }

/** 비공개(PRIVATE)는 아직 미정 사항이라 제외 */
enum class Visibility { PUBLIC, UNLISTED }

@Entity
@Table(name = "videos")
class Video(
    @Id val id: String,
    var channelId: Long,
    var ownerId: Long,
    var title: String,
    var description: String = "",
    var tags: String = "",
    @Enumerated(EnumType.STRING) var visibility: Visibility = Visibility.PUBLIC,
    @Enumerated(EnumType.STRING) var status: VideoStatus = VideoStatus.UPLOAD_PENDING,
    var durationSec: Int? = null,
    var transcodeProgress: Int = 0,
    var totalBytes: Long? = null,
    var uploadedBytes: Long = 0,
    var tusUploadId: String? = null,
    var sourceKey: String? = null,
    var sourceDeleted: Boolean = false,
    var failureReason: String? = null,
    var liveSessionId: Long? = null,
    var viewCount: Long = 0,
    var createdAt: Instant = Instant.now(),
    var updatedAt: Instant = Instant.now(),
    var lastActivityAt: Instant = Instant.now(),
    var publishedAt: Instant? = null,
    var failedAt: Instant? = null,
) {
    val isPubliclyListed: Boolean get() = status == VideoStatus.READY && visibility == Visibility.PUBLIC

    fun touch() {
        val now = Instant.now()
        updatedAt = now
        lastActivityAt = now
    }

    fun tagList(): List<String> = tags.split(',').map { it.trim() }.filter { it.isNotEmpty() }

    companion object {
        /** tusd가 업로드 원본을 두는 키 (tusd ID = 영상 ID) */
        fun rawKey(videoId: String) = "raw/$videoId"
    }
}

interface VideoRepository : JpaRepository<Video, String>, KotlinJdslJpqlExecutor {
    /** 트랜잭션이 끝날 때까지 이 영상을 잠근다 (동시에 온 tusd 훅을 하나씩 처리하기 위해) */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select v from Video v where v.id = :id")
    fun findForUpdate(id: String): Video?

    fun findAllByStatusAndVisibilityOrderByViewCountDescIdDesc(
        status: VideoStatus,
        visibility: Visibility,
        pageable: Pageable,
    ): List<Video>

    fun findAllByOwnerIdOrderByCreatedAtDesc(ownerId: Long, pageable: Pageable): List<Video>

    fun findAllByStatusAndVisibility(status: VideoStatus, visibility: Visibility): List<Video>

    @Query(
        "select v from Video v where v.status in :statuses " +
            "and (v.lastActivityAt < :idleBefore or v.createdAt < :createdBefore)",
    )
    fun findStaleUploads(statuses: Collection<VideoStatus>, idleBefore: Instant, createdBefore: Instant): List<Video>

    fun findAllByStatusAndFailedAtBeforeAndSourceDeletedFalse(status: VideoStatus, before: Instant): List<Video>

    @Modifying
    @Query("update Video v set v.viewCount = v.viewCount + :n where v.id = :id")
    fun incrementViews(id: String, n: Long): Int
}
