package com.mss.api.video

import com.mss.api.channel.ChannelRepository
import com.mss.api.common.ApiException
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

/** 공개 목록과 상세 조회 */
@Service
@Transactional(readOnly = true)
class VideoQueryService(
    private val videos: VideoRepository,
    private val channels: ChannelRepository,
) {
    /** 최신순: (publishedAt, id) 커서 페이지네이션 — Kotlin JDSL */
    fun latest(limit: Int, cursor: String?, channelId: Long?): VideoPage {
        val (cursorTime, cursorId) = parseCursor(cursor)
        val slice = videos.findSlice(PageRequest.of(0, limit)) {
            select(entity(Video::class))
                .from(entity(Video::class))
                .whereAnd(
                    path(Video::status).eq(VideoStatus.READY),
                    path(Video::visibility).eq(Visibility.PUBLIC),
                    channelId?.let { path(Video::channelId).eq(it) },
                    if (cursorTime != null && cursorId != null) {
                        or(
                            path(Video::publishedAt).lt(cursorTime),
                            and(path(Video::publishedAt).eq(cursorTime), path(Video::id).lt(cursorId)),
                        )
                    } else {
                        null
                    },
                )
                .orderBy(path(Video::publishedAt).desc(), path(Video::id).desc())
        }
        val items = slice.content.filterNotNull()
        val next = if (slice.hasNext()) items.lastOrNull()?.let { "${it.publishedAt}|${it.id}" } else null
        return VideoPage(toDtos(items), next)
    }

    fun popular(page: Int, limit: Int): VideoPage {
        val items = videos.findAllByStatusAndVisibilityOrderByViewCountDescIdDesc(
            VideoStatus.READY, Visibility.PUBLIC, PageRequest.of(page, limit),
        )
        return VideoPage(toDtos(items), if (items.size == limit) (page + 1).toString() else null)
    }

    fun byIds(ids: List<String>): List<VideoDto> {
        val found = videos.findAllById(ids).filter { it.isPubliclyListed }.associateBy { it.id }
        return toDtos(ids.mapNotNull { found[it] })
    }

    /** 상세: READY인 공개/일부 공개 영상, 또는 소유자 */
    fun detail(id: String, viewerId: Long?): VideoDto {
        val video = videos.findById(id).orElseThrow { ApiException.notFound("영상") }
        val owner = viewerId != null && video.ownerId == viewerId
        if (!owner && video.status != VideoStatus.READY) throw ApiException.notFound("영상")
        return VideoDto.of(video, channels.findById(video.channelId).orElse(null), owner)
    }

    private fun toDtos(items: List<Video>): List<VideoDto> {
        val byId = channels.findAllById(items.map { it.channelId }.toSet()).associateBy { it.id }
        return items.map { VideoDto.of(it, byId[it.channelId]) }
    }

    private fun parseCursor(cursor: String?): Pair<Instant?, String?> {
        if (cursor.isNullOrBlank()) return null to null
        val parts = cursor.split('|', limit = 2)
        if (parts.size != 2) throw ApiException.badRequest("잘못된 커서")
        return runCatching { Instant.parse(parts[0]) to parts[1] }.getOrElse { throw ApiException.badRequest("잘못된 커서") }
    }
}
