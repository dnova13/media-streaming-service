package com.mss.api.video

import com.mss.api.common.CurrentUser
import jakarta.validation.Valid
import jakarta.validation.constraints.Size
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PatchMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Instant

data class CreateVideoRequest(
    @field:Size(min = 1, max = 100) val title: String,
    val description: String = "",
    val tags: List<String> = emptyList(),
    val visibility: Visibility = Visibility.PUBLIC,
)

data class UpdateVideoRequest(
    val title: String? = null,
    val description: String? = null,
    val tags: List<String>? = null,
    val visibility: Visibility? = null,
)

data class CreateVideoResponse(val video: VideoDto, val uploadToken: String, val uploadTokenExpiresAt: Instant)

data class UploadTokenResponse(val uploadToken: String, val expiresAt: Instant)

@RestController
class VideoController(private val service: VideoService, private val query: VideoQueryService) {

    @GetMapping("/api/videos")
    fun list(
        @RequestParam(defaultValue = "latest") sort: String,
        @RequestParam(required = false) cursor: String?,
        @RequestParam(required = false) channelId: Long?,
        @RequestParam(defaultValue = "24") limit: Int,
    ): VideoPage {
        val size = limit.coerceIn(1, 50)
        return if (sort == "popular") query.popular(cursor?.toIntOrNull() ?: 0, size) else query.latest(size, cursor, channelId)
    }

    @GetMapping("/api/videos/{id}")
    fun detail(@PathVariable id: String) = query.detail(id, CurrentUser.idOrNull())

    @PostMapping("/api/videos")
    fun create(@Valid @RequestBody req: CreateVideoRequest): CreateVideoResponse {
        val created = service.create(CurrentUser.id(), req.title, req.description, req.tags, req.visibility)
        return CreateVideoResponse(
            VideoDto.of(created.video, null, owner = true),
            created.uploadToken.token,
            created.uploadToken.expiresAt,
        )
    }

    @PostMapping("/api/videos/{id}/upload-token")
    fun uploadToken(@PathVariable id: String) =
        service.reissueUploadToken(CurrentUser.id(), id).let { UploadTokenResponse(it.token, it.expiresAt) }

    @PatchMapping("/api/videos/{id}")
    fun update(@PathVariable id: String, @RequestBody req: UpdateVideoRequest): VideoDto {
        val video = service.update(CurrentUser.id(), id, req.title, req.description, req.tags, req.visibility)
        return VideoDto.of(video, null, owner = true)
    }

    @DeleteMapping("/api/videos/{id}")
    fun delete(@PathVariable id: String) = service.delete(CurrentUser.id(), id)

    @GetMapping("/api/studio/videos")
    fun studio(@RequestParam(defaultValue = "0") page: Int, @RequestParam(defaultValue = "50") size: Int) =
        service.studioList(CurrentUser.id(), page, size.coerceIn(1, 100))
}
