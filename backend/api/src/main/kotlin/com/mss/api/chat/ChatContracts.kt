package com.mss.api.chat

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.annotation.JsonInclude

/** contracts/chat-protocol 의 ChatMessage (NATS chat.room.* / chat.persist 페이로드) */
@JsonIgnoreProperties(ignoreUnknown = true)
data class ChatMessage(
    val id: String,
    val room: String,
    val userId: String,
    val name: String,
    val text: String,
    val ts: Long,
)

/** chat.control.{room} 페이로드 (= chat-protocol SystemData) */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class ChatControl(
    val code: String,
    val userId: String? = null,
    val seconds: Int? = null,
    val messageId: String? = null,
)

object ChatKeys {
    fun ban(room: String, userId: String) = "ban:chat:$room:$userId"
    fun slow(room: String) = "slow:chat:$room"
}
