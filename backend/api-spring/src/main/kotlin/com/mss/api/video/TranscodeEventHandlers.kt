package com.mss.api.video

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.mss.api.messaging.CoreHandler
import com.mss.api.messaging.JetStreamHandler
import com.mss.api.messaging.Streams
import org.springframework.stereotype.Component

@JsonIgnoreProperties(ignoreUnknown = true)
data class TranscodeProgress(val videoId: String, val percent: Int)

@JsonIgnoreProperties(ignoreUnknown = true)
data class TranscodeDone(val videoId: String, val status: String, val durationSec: Int? = null, val error: String? = null)

@Component
class TranscodeProgressHandler(private val service: VideoService, private val mapper: ObjectMapper) : CoreHandler {
    override val subject = "transcode.progress"
    override fun handle(subject: String, data: ByteArray) {
        val p = mapper.readValue<TranscodeProgress>(data)
        service.onTranscodeProgress(p.videoId, p.percent)
    }
}

@Component
class TranscodeDoneHandler(private val service: VideoService, private val mapper: ObjectMapper) : JetStreamHandler {
    override val stream = Streams.TRANSCODE
    override val durable = "api-transcode-done"
    override val subject = "transcode.done"
    override fun handle(data: ByteArray) {
        val d = mapper.readValue<TranscodeDone>(data)
        service.onTranscodeDone(d.videoId, d.status == "READY", d.durationSec, d.error)
    }
}
