package com.mss.api.channel

import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.Table
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import java.time.Instant

@Entity
@Table(name = "channels")
class Channel(
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    var id: Long? = null,
    var ownerId: Long,
    var handle: String,
    var name: String,
    var description: String = "",
    var streamKey: String,
    var subscriberCount: Long = 0,
    var isLive: Boolean = false,
    var liveTitle: String = "",
    var liveStartedAt: Instant? = null,
    var createdAt: Instant = Instant.now(),
) {
    /** 채팅 방 이름 (contracts/chat-protocol) */
    val room: String get() = "ch_$id"
}

@Entity
@Table(name = "subscriptions")
class Subscription(
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    var id: Long? = null,
    var userId: Long,
    var channelId: Long,
    var createdAt: Instant = Instant.now(),
)

interface ChannelRepository : JpaRepository<Channel, Long> {
    fun findByHandle(handle: String): Channel?
    fun findByOwnerId(ownerId: Long): Channel?
    fun findByStreamKey(streamKey: String): Channel?
    fun existsByHandle(handle: String): Boolean
    fun findAllByIsLiveTrueOrderByLiveStartedAtDesc(): List<Channel>

    @Modifying
    @Query("update Channel c set c.subscriberCount = c.subscriberCount + :delta where c.id = :id")
    fun addSubscribers(id: Long, delta: Long): Int
}

interface SubscriptionRepository : JpaRepository<Subscription, Long> {
    fun existsByUserIdAndChannelId(userId: Long, channelId: Long): Boolean
    /** 지운 개수. (이름으로 만드는 delete 쿼리는 Long을 돌려주지 못해 ClassCastException이 난다) */
    @Modifying
    @Query("delete from Subscription s where s.userId = :userId and s.channelId = :channelId")
    fun deleteByUserIdAndChannelId(userId: Long, channelId: Long): Int
}

data class ChannelDto(
    val id: String,
    val handle: String,
    val name: String,
    val description: String,
    val subscriberCount: Long,
    val isLive: Boolean,
    val liveTitle: String,
) {
    companion object {
        fun of(c: Channel) = ChannelDto(c.id.toString(), c.handle, c.name, c.description, c.subscriberCount, c.isLive, c.liveTitle)
    }
}
