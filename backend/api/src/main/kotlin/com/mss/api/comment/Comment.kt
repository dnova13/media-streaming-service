package com.mss.api.comment

import com.mss.api.auth.UserRepository
import com.mss.api.common.ApiException
import com.mss.api.common.CurrentUser
import com.mss.api.video.VideoRepository
import com.mss.api.video.VideoStatus
import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.Table
import jakarta.validation.Valid
import jakarta.validation.constraints.Size
import org.springframework.data.domain.PageRequest
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Instant

@Entity
@Table(name = "comments")
class Comment(
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    var id: Long? = null,
    var videoId: String,
    var userId: Long,
    var authorName: String,
    var text: String,
    var createdAt: Instant = Instant.now(),
)

interface CommentRepository : JpaRepository<Comment, Long> {
    fun findAllByVideoIdOrderByIdDesc(videoId: String, pageable: org.springframework.data.domain.Pageable): List<Comment>
    fun findAllByVideoIdAndIdLessThanOrderByIdDesc(videoId: String, id: Long, pageable: org.springframework.data.domain.Pageable): List<Comment>
}

data class CommentDto(val id: String, val userId: String, val authorName: String, val text: String, val createdAt: Instant)

data class CommentPage(val items: List<CommentDto>, val nextCursor: String?)

data class CreateCommentRequest(@field:Size(min = 1, max = 1000) val text: String)

/** VOD 댓글: 실시간이 필요 없으므로 REST + 커서(id) 페이지네이션 */
@Service
class CommentService(
    private val comments: CommentRepository,
    private val videos: VideoRepository,
    private val users: UserRepository,
) {
    @Transactional(readOnly = true)
    fun list(videoId: String, cursor: Long?, limit: Int): CommentPage {
        val page = PageRequest.of(0, limit)
        val items = if (cursor == null) comments.findAllByVideoIdOrderByIdDesc(videoId, page)
        else comments.findAllByVideoIdAndIdLessThanOrderByIdDesc(videoId, cursor, page)
        return CommentPage(items.map(::toDto), if (items.size == limit) items.last().id.toString() else null)
    }

    @Transactional
    fun create(userId: Long, videoId: String, text: String): CommentDto {
        val video = videos.findById(videoId).orElseThrow { ApiException.notFound("영상") }
        if (video.status != VideoStatus.READY) throw ApiException.badRequest("댓글을 달 수 없는 영상입니다")
        val user = users.findById(userId).orElseThrow { ApiException.unauthorized() }
        return toDto(comments.save(Comment(videoId = videoId, userId = userId, authorName = user.displayName, text = text.trim())))
    }

    @Transactional
    fun delete(userId: Long, commentId: Long) {
        val comment = comments.findById(commentId).orElseThrow { ApiException.notFound("댓글") }
        val videoOwner = videos.findById(comment.videoId).map { it.ownerId }.orElse(null)
        if (comment.userId != userId && videoOwner != userId) throw ApiException.forbidden()
        comments.delete(comment)
    }

    private fun toDto(c: Comment) = CommentDto(c.id.toString(), c.userId.toString(), c.authorName, c.text, c.createdAt)
}

@RestController
class CommentController(private val service: CommentService) {
    @GetMapping("/api/videos/{videoId}/comments")
    fun list(
        @PathVariable videoId: String,
        @RequestParam(required = false) cursor: Long?,
        @RequestParam(defaultValue = "20") limit: Int,
    ) = service.list(videoId, cursor, limit.coerceIn(1, 100))

    @PostMapping("/api/videos/{videoId}/comments")
    fun create(@PathVariable videoId: String, @Valid @RequestBody req: CreateCommentRequest) =
        service.create(CurrentUser.id(), videoId, req.text)

    @DeleteMapping("/api/comments/{id}")
    fun delete(@PathVariable id: Long) = service.delete(CurrentUser.id(), id)
}
