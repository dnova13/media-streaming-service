package com.mss.api.channel

import com.mss.api.auth.UserRegisteredEvent
import com.mss.api.common.ApiException
import com.mss.api.common.Ids
import com.mss.api.outbox.OutboxService
import org.springframework.context.event.EventListener
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

@Service
class ChannelService(
    private val channels: ChannelRepository,
    private val subscriptions: SubscriptionRepository,
    private val outbox: OutboxService,
) {
    /** 회원가입 트랜잭션 안에서 동기 실행. 핸들 중복이면 가입 전체가 롤백된다. */
    @EventListener
    fun onUserRegistered(event: UserRegisteredEvent) {
        if (channels.existsByHandle(event.handle)) throw ApiException.conflict("HANDLE_TAKEN", "이미 사용 중인 핸들입니다")
        val channel = channels.save(
            Channel(ownerId = event.userId, handle = event.handle, name = event.displayName, streamKey = Ids.secret()),
        )
        indexChannel(channel)
    }

    @Transactional(readOnly = true)
    fun byHandle(handle: String): Channel = channels.findByHandle(handle) ?: throw ApiException.notFound("채널")

    @Transactional(readOnly = true)
    fun byOwner(userId: Long): Channel = channels.findByOwnerId(userId) ?: throw ApiException.notFound("채널")

    @Transactional
    fun update(userId: Long, name: String?, description: String?): Channel {
        val channel = byOwner(userId)
        name?.trim()?.takeIf { it.isNotEmpty() }?.let { channel.name = it.take(50) }
        description?.let { channel.description = it.take(5000) }
        indexChannel(channel)
        return channel
    }

    @Transactional(readOnly = true)
    fun isSubscribed(userId: Long, channelId: Long) = subscriptions.existsByUserIdAndChannelId(userId, channelId)

    @Transactional
    fun subscribe(userId: Long, channelId: Long) {
        val channel = channels.findById(channelId).orElseThrow { ApiException.notFound("채널") }
        if (channel.ownerId == userId) throw ApiException.badRequest("자기 채널은 구독할 수 없습니다")
        if (subscriptions.existsByUserIdAndChannelId(userId, channelId)) return
        subscriptions.save(Subscription(userId = userId, channelId = channelId))
        channels.addSubscribers(channelId, 1)
    }

    @Transactional
    fun unsubscribe(userId: Long, channelId: Long) {
        if (subscriptions.deleteByUserIdAndChannelId(userId, channelId) > 0) channels.addSubscribers(channelId, -1)
    }

    private fun indexChannel(channel: Channel) =
        outbox.publish("search.index", mapOf("entity" to "channel", "id" to channel.id.toString(), "op" to "upsert"))
}
