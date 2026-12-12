package com.mss.api.live

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.mss.api.channel.ChannelRepository
import com.mss.api.common.ApiException
import com.mss.api.common.AppProperties
import com.mss.api.common.CurrentUser
import com.mss.api.messaging.JetStreamHandler
import com.mss.api.messaging.Streams
import org.springframework.http.ResponseEntity
import org.springframework.stereotype.Component
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

data class HeartbeatRequest(val viewerId: String)

data class StudioLiveResponse(val ingestUrl: String, val streamKey: String, val title: String, val isLive: Boolean, val room: String)

data class UpdateLiveRequest(val title: String)

@RestController
class LiveController(
    private val service: LiveService,
    private val channels: ChannelRepository,
    private val props: AppProperties,
) {
    @GetMapping("/api/lives")
    fun lives() = service.liveChannels()

    @GetMapping("/api/channels/{handle}/live")
    fun live(@PathVariable handle: String) = service.byHandle(handle)

    @PostMapping("/api/lives/{channelId}/heartbeat")
    fun heartbeat(@PathVariable channelId: Long, @RequestBody req: HeartbeatRequest) =
        mapOf("viewers" to service.heartbeat(channelId, req.viewerId))

    @GetMapping("/api/studio/live")
    fun studio(): StudioLiveResponse {
        val c = channels.findByOwnerId(CurrentUser.id()) ?: throw ApiException.notFound("채널")
        return StudioLiveResponse(props.live.ingestUrl, c.streamKey, c.liveTitle, c.isLive, c.room)
    }

    @PostMapping("/api/studio/live/key")
    fun rotate(): StudioLiveResponse {
        val c = service.rotateKey(CurrentUser.id())
        return StudioLiveResponse(props.live.ingestUrl, c.streamKey, c.liveTitle, c.isLive, c.room)
    }

    @PatchMapping("/api/studio/live")
    fun update(@RequestBody req: UpdateLiveRequest): StudioLiveResponse {
        val c = service.updateTitle(CurrentUser.id(), req.title)
        return StudioLiveResponse(props.live.ingestUrl, c.streamKey, c.liveTitle, c.isLive, c.room)
    }
}

/** MediaMTX → api 내부 요청 (인증, 방송 시작/종료 훅) */
@RestController
class LiveInternalController(private val service: LiveService) {
    @PostMapping("/internal/live/auth")
    fun auth(@RequestBody req: MediaMtxAuthRequest): ResponseEntity<Void> =
        if (service.authorize(req)) ResponseEntity.ok().build() else ResponseEntity.status(401).build()

    @PostMapping("/internal/live/ready")
    fun ready(@RequestParam path: String) = service.onReady(path)

    @PostMapping("/internal/live/not-ready")
    fun notReady(@RequestParam path: String) = service.onNotReady(path)
}

@JsonIgnoreProperties(ignoreUnknown = true)
data class LiveArchived(val channelId: String, val sessionId: String, val sourceKey: String)

@Component
class LiveArchivedHandler(private val service: LiveService, private val mapper: ObjectMapper) : JetStreamHandler {
    override val stream = Streams.EVENTS
    override val durable = "api-live-archived"
    override val subject = "live.archived"
    override fun handle(data: ByteArray) {
        val e = mapper.readValue<LiveArchived>(data)
        service.onArchived(e.sessionId.toLong(), e.sourceKey)
    }
}
