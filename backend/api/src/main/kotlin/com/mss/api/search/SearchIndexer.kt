package com.mss.api.search

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.mss.api.channel.Channel
import com.mss.api.channel.ChannelRepository
import com.mss.api.common.AppProperties
import com.mss.api.messaging.JetStreamHandler
import com.mss.api.messaging.Streams
import com.mss.api.video.Video
import com.mss.api.video.VideoRepository
import com.mss.api.video.VideoStatus
import com.mss.api.video.Visibility
import org.slf4j.LoggerFactory
import org.springframework.boot.ApplicationArguments
import org.springframework.boot.ApplicationRunner
import org.springframework.core.annotation.Order
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

@JsonIgnoreProperties(ignoreUnknown = true)
data class SearchIndexEvent(val entity: String, val id: String, val op: String)

/** search.index 이벤트 → 원본(PostgreSQL)을 다시 읽어 색인. 검색 인덱스는 사본이다. */
@Component
class SearchIndexer(
    private val engine: SearchEngine,
    private val videos: VideoRepository,
    private val channels: ChannelRepository,
    private val mapper: ObjectMapper,
) : JetStreamHandler {
    override val stream = Streams.EVENTS
    override val durable = "api-search-index"
    override val subject = "search.index"

    @Transactional(readOnly = true)
    override fun handle(data: ByteArray) {
        val e = mapper.readValue<SearchIndexEvent>(data)
        when (e.entity) {
            "video" -> {
                val video = videos.findById(e.id).orElse(null)
                // 공개 목록에 나오는 영상만 색인 (일부 공개, 처리 중, 삭제는 제거)
                if (e.op == "delete" || video == null || !video.isPubliclyListed) {
                    engine.delete(SearchEngine.VIDEOS, e.id)
                } else {
                    engine.upsert(SearchEngine.VIDEOS, listOf(videoDoc(video, channels.findById(video.channelId).orElse(null))))
                }
            }
            "channel" -> {
                val channel = e.id.toLongOrNull()?.let { channels.findById(it).orElse(null) }
                if (e.op == "delete" || channel == null) engine.delete(SearchEngine.CHANNELS, e.id)
                else engine.upsert(SearchEngine.CHANNELS, listOf(channelDoc(channel)))
            }
        }
    }

    @Transactional(readOnly = true)
    fun reindexAll() {
        val byId = channels.findAll().associateBy { it.id }
        engine.upsert(SearchEngine.CHANNELS, byId.values.map(::channelDoc))
        videos.findAllByStatusAndVisibility(VideoStatus.READY, Visibility.PUBLIC).chunked(500).forEach { chunk ->
            engine.upsert(SearchEngine.VIDEOS, chunk.map { videoDoc(it, byId[it.channelId]) })
        }
    }

    private fun videoDoc(v: Video, c: Channel?) = mapOf(
        "id" to v.id,
        "title" to v.title,
        "description" to v.description,
        "tags" to v.tagList(),
        "channelId" to v.channelId.toString(),
        "channelName" to c?.name,
        "channelHandle" to c?.handle,
        "durationSec" to v.durationSec,
        "viewCount" to v.viewCount,
        "publishedAt" to v.publishedAt?.toEpochMilli(),
        "thumbnailUrl" to "/vod/${v.id}/thumbs/poster.jpg",
    )

    private fun channelDoc(c: Channel) = mapOf(
        "id" to c.id.toString(),
        "name" to c.name,
        "handle" to c.handle,
        "description" to c.description,
        "subscriberCount" to c.subscriberCount,
    )
}

@Component
@Order(5)
class SearchBootstrap(
    private val engine: SearchEngine,
    private val indexer: SearchIndexer,
    private val props: AppProperties,
) : ApplicationRunner {
    private val log = LoggerFactory.getLogger(javaClass)

    override fun run(args: ApplicationArguments) {
        try {
            engine.ensureIndexes()
            if (props.search.reindexOnStart) indexer.reindexAll()
        } catch (e: Exception) {
            log.warn("검색 엔진 초기화 실패 (검색 없이 계속 실행): {}", e.message)
        }
    }
}
