package com.mss.api.messaging

import io.nats.client.Connection
import io.nats.client.JetStream
import io.nats.client.Message
import io.nats.client.MessageHandler
import io.nats.client.PublishOptions
import io.nats.client.PushSubscribeOptions
import io.nats.client.api.AckPolicy
import io.nats.client.api.ConsumerConfiguration
import io.nats.client.api.DeliverPolicy
import org.slf4j.LoggerFactory
import org.springframework.boot.ApplicationArguments
import org.springframework.boot.ApplicationRunner
import org.springframework.core.annotation.Order
import org.springframework.stereotype.Component
import java.time.Duration

/** JetStream durable consumer 처리기. 예외가 나면 5초 뒤 재전송된다. */
interface JetStreamHandler {
    val stream: String
    val durable: String
    val subject: String
    fun handle(data: ByteArray)
}

/** Core NATS 구독 처리기 (저장 없음, 놓쳐도 되는 메시지) */
interface CoreHandler {
    val subject: String
    fun handle(subject: String, data: ByteArray)
}

@Component
class NatsPublisher(private val connection: Connection, private val jetStream: JetStream) {
    fun core(subject: String, data: ByteArray) = connection.publish(subject, data)

    fun jetStream(subject: String, messageId: String, data: ByteArray) {
        jetStream.publish(subject, data, PublishOptions.builder().messageId(messageId).build())
    }
}

@Component
@Order(10)
class NatsSubscriptions(
    private val connection: Connection,
    private val jetStream: JetStream,
    private val jsHandlers: List<JetStreamHandler>,
    private val coreHandlers: List<CoreHandler>,
) : ApplicationRunner {
    private val log = LoggerFactory.getLogger(javaClass)

    override fun run(args: ApplicationArguments) {
        val dispatcher = connection.createDispatcher()
        coreHandlers.forEach { h ->
            dispatcher.subscribe(h.subject) { msg -> safely(h.subject) { h.handle(msg.subject, msg.data) } }
            log.info("Core 구독: {}", h.subject)
        }
        jsHandlers.forEach { h ->
            val options = PushSubscribeOptions.builder()
                .stream(h.stream)
                .durable(h.durable)
                .configuration(
                    ConsumerConfiguration.builder()
                        .ackPolicy(AckPolicy.Explicit)
                        .ackWait(Duration.ofSeconds(60))
                        .maxDeliver(10)
                        .deliverPolicy(DeliverPolicy.All)
                        .build(),
                )
                .build()
            val handler = MessageHandler { msg: Message ->
                try {
                    h.handle(msg.data)
                    msg.ack()
                } catch (e: Exception) {
                    log.warn("JetStream 처리 실패 {} (재시도 예정): {}", h.durable, e.message)
                    msg.nakWithDelay(Duration.ofSeconds(5))
                }
            }
            jetStream.subscribe(h.subject, dispatcher, handler, false, options)
            log.info("JetStream 구독: {} ({})", h.subject, h.durable)
        }
    }

    private fun safely(subject: String, block: () -> Unit) {
        try {
            block()
        } catch (e: Exception) {
            log.warn("Core 메시지 처리 실패 {}: {}", subject, e.message)
        }
    }
}
