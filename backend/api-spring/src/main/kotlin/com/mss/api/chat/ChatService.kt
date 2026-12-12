package com.mss.api.chat

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.mss.api.channel.ChannelRepository
import com.mss.api.common.ApiException
import com.mss.api.common.CurrentUser
import com.mss.api.messaging.JetStreamHandler
import com.mss.api.messaging.Streams
import com.mss.api.outbox.OutboxService
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import org.springframework.data.domain.PageRequest
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.redis.core.StringRedisTemplate
import org.springframework.stereotype.Component
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Duration

@Entity
@Table(name = "chat_messages")
class ChatMessageEntity(
    @Id val id: String,
    val room: String,
    val userId: String,
    val name: String,
    val text: String,
    val ts: Long,
    var deleted: Boolean = false,
)

interface ChatMessageRepository : JpaRepository<ChatMessageEntity, String> {
    fun findAllByRoomAndDeletedFalseOrderByTsDesc(room: String, pageable: org.springframework.data.domain.Pageable): List<ChatMessageEntity>
}

/** chat.persist → chat_messages (멱등: 같은 id는 한 번만 저장) */
@Component
class ChatPersistHandler(
    private val repository: ChatMessageRepository,
    private val mapper: ObjectMapper,
) : JetStreamHandler {
    override val stream = Streams.CHAT_PERSIST
    override val durable = "api-chat-persist"
    override val subject = "chat.persist"

    override fun handle(data: ByteArray) {
        val m = mapper.readValue<ChatMessage>(data)
        if (repository.existsById(m.id)) return
        repository.save(ChatMessageEntity(m.id, m.room, m.userId, m.name.take(50), m.text.take(300), m.ts))
    }
}

/** 채팅 관리: 방송 채널 소유자만. Valkey에 상태를 쓰고 chat.control로 모든 채팅 서버에 알린다. */
@Service
class ChatAdminService(
    private val channels: ChannelRepository,
    private val messages: ChatMessageRepository,
    private val redis: StringRedisTemplate,
    private val outbox: OutboxService,
) {
    @Transactional
    fun ban(ownerId: Long, userId: String, seconds: Int) {
        val room = ownRoom(ownerId)
        if (seconds > 0) redis.opsForValue().set(ChatKeys.ban(room, userId), "1", Duration.ofSeconds(seconds.toLong()))
        else redis.opsForValue().set(ChatKeys.ban(room, userId), "1")
        control(room, ChatControl("BAN", userId = userId, seconds = seconds))
    }

    @Transactional
    fun unban(ownerId: Long, userId: String) {
        val room = ownRoom(ownerId)
        redis.delete(ChatKeys.ban(room, userId))
        control(room, ChatControl("UNBAN", userId = userId))
    }

    @Transactional
    fun slowMode(ownerId: Long, seconds: Int) {
        val room = ownRoom(ownerId)
        if (seconds > 0) redis.opsForValue().set(ChatKeys.slow(room), seconds.toString()) else redis.delete(ChatKeys.slow(room))
        control(room, ChatControl("SLOW_MODE", seconds = seconds))
    }

    @Transactional
    fun clear(ownerId: Long) = control(ownRoom(ownerId), ChatControl("CLEAR"))

    @Transactional
    fun deleteMessage(ownerId: Long, messageId: String) {
        val room = ownRoom(ownerId)
        messages.findById(messageId).ifPresent { if (it.room == room) it.deleted = true }
        control(room, ChatControl("DELETE", messageId = messageId))
    }

    @Transactional(readOnly = true)
    fun recent(room: String, limit: Int): List<ChatMessage> =
        messages.findAllByRoomAndDeletedFalseOrderByTsDesc(room, PageRequest.of(0, limit))
            .reversed()
            .map { ChatMessage(it.id, it.room, it.userId, it.name, it.text, it.ts) }

    private fun ownRoom(ownerId: Long) = (channels.findByOwnerId(ownerId) ?: throw ApiException.notFound("채널")).room

    private fun control(room: String, c: ChatControl) =
        outbox.publish("chat.control.$room", mapOf("code" to c.code, "userId" to c.userId, "seconds" to c.seconds, "messageId" to c.messageId))
}

data class BanRequest(val userId: String, val seconds: Int = 0)
data class SlowModeRequest(val seconds: Int)

@RestController
class ChatController(private val service: ChatAdminService) {
    /** 입장할 때 보여줄 최근 채팅 */
    @GetMapping("/api/chat/{room}/recent")
    fun recent(@PathVariable room: String, @RequestParam(defaultValue = "50") limit: Int) =
        service.recent(room, limit.coerceIn(1, 200))

    @PostMapping("/api/studio/chat/ban")
    fun ban(@RequestBody req: BanRequest) = service.ban(CurrentUser.id(), req.userId, req.seconds)

    @PostMapping("/api/studio/chat/unban")
    fun unban(@RequestBody req: BanRequest) = service.unban(CurrentUser.id(), req.userId)

    @PostMapping("/api/studio/chat/slow")
    fun slow(@RequestBody req: SlowModeRequest) = service.slowMode(CurrentUser.id(), req.seconds.coerceIn(0, 300))

    @PostMapping("/api/studio/chat/clear")
    fun clear() = service.clear(CurrentUser.id())

    @DeleteMapping("/api/studio/chat/messages/{messageId}")
    fun delete(@PathVariable messageId: String) = service.deleteMessage(CurrentUser.id(), messageId)
}
