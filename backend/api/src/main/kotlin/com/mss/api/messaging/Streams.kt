package com.mss.api.messaging

import io.nats.client.JetStreamApiException
import io.nats.client.JetStreamManagement
import io.nats.client.api.RetentionPolicy
import io.nats.client.api.StorageType
import io.nats.client.api.StreamConfiguration
import org.slf4j.LoggerFactory
import org.springframework.boot.ApplicationArguments
import org.springframework.boot.ApplicationRunner
import org.springframework.core.annotation.Order
import org.springframework.stereotype.Component
import java.time.Duration

/** contracts/nats-subjects.md 의 JetStream 스트림. api가 시작할 때 만든다. */
object Streams {
    const val TRANSCODE = "TRANSCODE"
    const val CHAT_PERSIST = "CHAT_PERSIST"
    const val EVENTS = "EVENTS"

    val configs: List<StreamConfiguration> = listOf(
        StreamConfiguration.builder()
            .name(TRANSCODE)
            .subjects("transcode.request", "transcode.done")
            .retentionPolicy(RetentionPolicy.WorkQueue)
            .storageType(StorageType.File)
            .duplicateWindow(Duration.ofMinutes(2))
            .build(),
        StreamConfiguration.builder()
            .name(CHAT_PERSIST)
            .subjects("chat.persist")
            .retentionPolicy(RetentionPolicy.WorkQueue)
            .storageType(StorageType.File)
            .maxBytes(1L * 1024 * 1024 * 1024)
            .build(),
        StreamConfiguration.builder()
            .name(EVENTS)
            .subjects("live.>", "search.index")
            .retentionPolicy(RetentionPolicy.Limits)
            .storageType(StorageType.File)
            .maxAge(Duration.ofDays(7))
            .duplicateWindow(Duration.ofMinutes(2))
            .build(),
    )

    /** 아웃박스 릴레이가 JetStream으로 보낼지(true), Core로 보낼지(false) */
    fun isJetStream(subject: String): Boolean =
        subject == "transcode.request" || subject == "transcode.done" || subject == "chat.persist" ||
            subject == "search.index" || subject.startsWith("live.")
}

@Component
@Order(0)
class StreamInitializer(private val jsm: JetStreamManagement) : ApplicationRunner {
    private val log = LoggerFactory.getLogger(javaClass)

    override fun run(args: ApplicationArguments) {
        Streams.configs.forEach { config ->
            val exists = try {
                jsm.getStreamInfo(config.name)
                true
            } catch (e: JetStreamApiException) {
                false
            }
            if (exists) jsm.updateStream(config) else jsm.addStream(config)
            log.info("JetStream 스트림 준비: {} {}", config.name, config.subjects)
        }
    }
}
