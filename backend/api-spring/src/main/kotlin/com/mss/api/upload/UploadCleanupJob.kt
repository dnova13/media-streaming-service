package com.mss.api.upload

import com.mss.api.common.AppProperties
import com.mss.api.common.ValkeyLock
import com.mss.api.storage.ObjectStorage
import com.mss.api.video.VideoRepository
import com.mss.api.video.VideoStatus
import org.slf4j.LoggerFactory
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import java.time.Duration
import java.time.Instant

/** docs/backend.md 3절 "파일 수명 정책" */
@Component
class UploadCleanupJob(
    private val videos: VideoRepository,
    private val tusd: TusdClient,
    private val storage: ObjectStorage,
    private val lock: ValkeyLock,
    private val tx: TransactionTemplate,
    private val props: AppProperties,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /** 미완료 업로드 만료: 활동 없이 idle-expire, 또는 생성 후 max-age */
    @Scheduled(fixedDelay = 30 * 60 * 1000L, initialDelay = 60 * 1000L)
    fun expireStaleUploads() {
        lock.run("upload-expire", Duration.ofMinutes(10)) {
            val now = Instant.now()
            val stale = videos.findStaleUploads(
                listOf(VideoStatus.UPLOAD_PENDING, VideoStatus.UPLOADING),
                idleBefore = now.minus(props.upload.idleExpire),
                createdBefore = now.minus(props.upload.maxAge),
            )
            stale.forEach { v ->
                val removed = v.tusUploadId?.let { tusd.terminate(it) } ?: true
                if (!removed) return@forEach
                tx.executeWithoutResult {
                    videos.findById(v.id).ifPresent {
                        it.status = VideoStatus.UPLOAD_EXPIRED
                        it.tusUploadId = null
                        it.updatedAt = Instant.now()
                    }
                }
            }
            if (stale.isNotEmpty()) log.info("미완료 업로드 {}건 만료 처리", stale.size)
        }
    }

    /** 변환 실패 원본: failed-retention 동안 재시도용으로 보관 후 삭제 */
    @Scheduled(cron = "0 30 3 * * *")
    fun cleanupFailedSources() {
        lock.run("upload-failed-cleanup", Duration.ofMinutes(30)) {
            val before = Instant.now().minus(props.upload.failedRetention)
            videos.findAllByStatusAndFailedAtBeforeAndSourceDeletedFalse(VideoStatus.FAILED, before).forEach { v ->
                v.sourceKey?.let { runCatching { storage.delete(it) } }
                tx.executeWithoutResult { videos.findById(v.id).ifPresent { it.sourceDeleted = true } }
            }
        }
    }

    /** DB에 없는 찌꺼기 업로드 정리 (주 1회) */
    @Scheduled(cron = "0 0 5 * * SUN")
    fun cleanupOrphans() {
        lock.run("upload-orphan-cleanup", Duration.ofHours(1)) {
            val count = storage.cleanupOrphanUploads(Instant.now().minus(props.upload.maxAge)) { videoId ->
                videos.findById(videoId).map { it.status != VideoStatus.UPLOAD_EXPIRED }.orElse(false)
            }
            log.info("찌꺼기 업로드 {}건 정리", count)
        }
    }
}
