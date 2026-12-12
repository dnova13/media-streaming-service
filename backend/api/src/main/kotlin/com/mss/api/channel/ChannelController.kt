package com.mss.api.channel

import com.mss.api.auth.UserRepository
import com.mss.api.common.ApiException
import com.mss.api.common.CurrentUser
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController

data class UpdateChannelRequest(val name: String? = null, val description: String? = null)

data class MeResponse(val userId: String, val email: String, val displayName: String, val channel: ChannelDto)

@RestController
class ChannelController(private val service: ChannelService, private val users: UserRepository) {

    @GetMapping("/api/channels/{handle}")
    fun channel(@PathVariable handle: String) = ChannelDto.of(service.byHandle(handle))

    @GetMapping("/api/channels/{id}/subscription")
    fun subscription(@PathVariable id: Long) =
        mapOf("subscribed" to (CurrentUser.idOrNull()?.let { service.isSubscribed(it, id) } ?: false))

    @PutMapping("/api/channels/{id}/subscription")
    fun subscribe(@PathVariable id: Long) = service.subscribe(CurrentUser.id(), id)

    @DeleteMapping("/api/channels/{id}/subscription")
    fun unsubscribe(@PathVariable id: Long) = service.unsubscribe(CurrentUser.id(), id)

    @PatchMapping("/api/studio/channel")
    fun update(@RequestBody req: UpdateChannelRequest) =
        ChannelDto.of(service.update(CurrentUser.id(), req.name, req.description))

    @GetMapping("/api/me")
    fun me(): MeResponse {
        val userId = CurrentUser.id()
        val user = users.findById(userId).orElseThrow { ApiException.unauthorized() }
        return MeResponse(userId.toString(), user.email, user.displayName, ChannelDto.of(service.byOwner(userId)))
    }
}
