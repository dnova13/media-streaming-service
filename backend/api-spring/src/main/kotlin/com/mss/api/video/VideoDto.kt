package com.mss.api.video

import com.mss.api.channel.Channel
import java.time.Instant

data class ChannelRef(val id: String, val handle: String, val name: String)

data class UploadState(val uploadedBytes: Long, val totalBytes: Long?, val lastActivityAt: Instant)

data class VideoDto(
    val id: String,
    val title: String,
    val description: String,
    val tags: List<String>,
    val visibility: Visibility,
    val status: VideoStatus,
    val durationSec: Int?,
    val viewCount: Long,
    val publishedAt: Instant?,
    val createdAt: Instant,
    val channel: ChannelRef?,
    val playbackUrl: String?,
    val thumbnailUrl: String?,
    /** 스튜디오(소유자)에게만 채움 */
    val upload: UploadState? = null,
    val transcodeProgress: Int? = null,
    val failureReason: String? = null,
) {
    companion object {
        fun of(v: Video, channel: Channel?, owner: Boolean = false): VideoDto {
            val ready = v.status == VideoStatus.READY
            return VideoDto(
                id = v.id,
                title = v.title,
                description = v.description,
                tags = v.tagList(),
                visibility = v.visibility,
                status = v.status,
                durationSec = v.durationSec,
                viewCount = v.viewCount,
                publishedAt = v.publishedAt,
                createdAt = v.createdAt,
                channel = channel?.let { ChannelRef(it.id.toString(), it.handle, it.name) },
                playbackUrl = if (ready) "/vod/${v.id}/master.m3u8" else null,
                thumbnailUrl = if (ready) "/vod/${v.id}/thumbs/poster.jpg" else null,
                upload = if (owner) UploadState(v.uploadedBytes, v.totalBytes, v.lastActivityAt) else null,
                transcodeProgress = if (owner) v.transcodeProgress else null,
                failureReason = if (owner) v.failureReason else null,
            )
        }
    }
}

data class VideoPage(val items: List<VideoDto>, val nextCursor: String?)
