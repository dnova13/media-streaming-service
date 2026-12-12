package com.mss.api.outbox

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.mss.api.common.ValkeyLock
import com.mss.api.messaging.NatsPublisher
import com.mss.api.messaging.Streams
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import org.slf4j.LoggerFactory
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional
import java.time.Duration
import java.time.Instant
import java.util.UUID

@Entity
@Table(name = "outbox_events")
class OutboxEvent(
    @Id val id: UUID,
    val subject: String,
    val payload: String,
    var attempts: Int = 0,
    val createdAt: Instant = Instant.now(),
    var sentAt: Instant? = null,
)

interface OutboxRepository : JpaRepository<OutboxEvent, UUID> {
    fun findTop100BySentAtIsNullOrderByCreatedAtAsc(): List<OutboxEvent>

    @Modifying
    @Query("delete from OutboxEvent e where e.sentAt < :before")
    fun deleteSentBefore(before: Instant): Int
}

/**
 * 트랜잭셔널 아웃박스. 업무 데이터와 **같은 트랜잭션** 안에서 호출해야 한다.
 * 페이로드에는 eventId가 자동으로 들어가고, JetStream 발행 시 Nats-Msg-Id로도 쓰인다.
 */
@Service
class OutboxService(private val repository: OutboxRepository, private val objectMapper: ObjectMapper) {
    @Transactional(propagation = Propagation.MANDATORY)
    fun publish(subject: String, payload: Map<String, Any?>) {
        val id = UUID.randomUUID()
        val node = objectMapper.valueToTree<ObjectNode>(payload).put("eventId", id.toString())
        repository.save(OutboxEvent(id = id, subject = subject, payload = objectMapper.writeValueAsString(node)))
    }
}

@Component
class OutboxRelay(
    private val repository: OutboxRepository,
    private val publisher: NatsPublisher,
    private val lock: ValkeyLock,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Scheduled(fixedDelay = 500)
    fun relay() {
        lock.run("outbox-relay", Duration.ofSeconds(30)) {
            for (event in repository.findTop100BySentAtIsNullOrderByCreatedAtAsc()) {
                try {
                    val data = event.payload.toByteArray()
                    if (Streams.isJetStream(event.subject)) {
                        publisher.jetStream(event.subject, event.id.toString(), data)
                    } else {
                        publisher.core(event.subject, data)
                    }
                    event.sentAt = Instant.now()
                } catch (e: Exception) {
                    event.attempts += 1
                    log.warn("아웃박스 발행 실패 {} ({}회): {}", event.subject, event.attempts, e.message)
                }
                repository.save(event)
                if (event.sentAt == null) break // 순서 유지를 위해 실패하면 다음 주기에 재시도
            }
        }
    }

    @Scheduled(cron = "0 0 4 * * *")
    @Transactional
    fun cleanup() {
        val deleted = repository.deleteSentBefore(Instant.now().minus(Duration.ofDays(7)))
        if (deleted > 0) log.info("발행 완료 아웃박스 {}건 정리", deleted)
    }
}
