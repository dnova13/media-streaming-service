package com.mss.api.upload

import com.mss.api.common.AppProperties
import com.mss.api.common.Ids
import com.mss.api.common.TokenService
import com.mss.api.storage.ObjectStorage
import com.mss.api.video.Video
import com.mss.api.video.VideoRepository
import com.mss.api.video.VideoService
import com.mss.api.video.VideoStatus
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/**
 * tusd 훅 처리. tusd 업로드 ID를 "{videoId}.{시도ID}"로 바꿔서(ChangeFileInfo.ID)
 * 원본이 raw/{videoId}.{시도ID} 에 저장되게 한다 (filestore, s3store 공통).
 * 시도마다 ID를 바꾸는 이유: 비동기로 늦게 도착한 이전 업로드의 훅이 새 업로드 상태를 덮어쓰지 않게 하기 위해.
 */
@Service
class TusHookService(
    private val videos: VideoRepository,
    private val videoService: VideoService,
    private val tokens: TokenService,
    private val tusd: TusdClient,
    private val props: AppProperties,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    fun handle(req: HookRequest): HookResponse = when (req.type) {
        "pre-create" -> preCreate(req)
        "post-create" -> { postCreate(req); HookResponse.OK }
        "post-receive" -> { postReceive(req); HookResponse.OK }
        "post-finish" -> { postFinish(req); HookResponse.OK }
        "pre-terminate" -> preTerminate(req)
        "post-terminate" -> { postTerminate(req); HookResponse.OK }
        else -> HookResponse.OK
    }

    @Transactional
    fun preCreate(req: HookRequest): HookResponse {
        val upload = req.event.upload
        val token = req.event.httpRequest.header("Authorization")?.removePrefix("Bearer ")?.trim()
            ?: return HookResponse.reject(401, "UNAUTHORIZED", "업로드 토큰이 없습니다")
        val jwt = tokens.decodeUpload(token) ?: return HookResponse.reject(401, "UNAUTHORIZED", "업로드 토큰이 유효하지 않습니다")
        val videoId = jwt.getClaimAsString("vid")
        val meta = upload.metaData.orEmpty()
        if (meta["videoId"] != videoId) return HookResponse.reject(400, "BAD_REQUEST", "videoId 메타데이터가 토큰과 다릅니다")
        val fileType = meta["filetype"] ?: meta["type"] ?: ""
        if (fileType.isNotEmpty() && !fileType.startsWith("video/")) {
            return HookResponse.reject(415, "UNSUPPORTED_TYPE", "영상 파일만 올릴 수 있습니다")
        }
        if (upload.size <= 0 || upload.size > props.upload.maxSizeBytes) {
            return HookResponse.reject(413, "TOO_LARGE", "파일 크기가 허용 범위를 벗어났습니다")
        }
        val video = videos.findById(videoId).orElse(null)
            ?: return HookResponse.reject(404, "NOT_FOUND", "영상을 찾을 수 없습니다")
        if (video.ownerId.toString() != jwt.subject) return HookResponse.reject(403, "FORBIDDEN", "권한이 없습니다")
        if (video.status !in setOf(VideoStatus.UPLOAD_PENDING, VideoStatus.UPLOADING)) {
            return HookResponse.reject(409, "INVALID_STATE", "업로드할 수 없는 상태입니다")
        }
        // 같은 영상에 새 업로드를 시작하면 이전 미완료 업로드는 지운다 (같은 ID를 다시 쓰기 위해)
        video.tusUploadId?.let { tusd.terminate(it) }
        video.status = VideoStatus.UPLOADING
        video.totalBytes = upload.size
        video.uploadedBytes = 0
        video.tusUploadId = null
        video.touch()
        return HookResponse(changeFileInfo = ChangeFileInfo(id = "$videoId.${Ids.secret(8)}"))
    }

    @Transactional
    fun postCreate(req: HookRequest) = withVideo(req) { video ->
        video.tusUploadId = req.event.upload.id
        video.touch()
    }

    @Transactional
    fun postReceive(req: HookRequest) = withVideo(req) { video ->
        if (video.status == VideoStatus.UPLOADING && video.tusUploadId == req.event.upload.id) {
            video.uploadedBytes = req.event.upload.offset
            video.touch()
        }
    }

    @Transactional
    fun postFinish(req: HookRequest) = withVideo(req) { video ->
        if (video.status != VideoStatus.UPLOADING || video.tusUploadId != req.event.upload.id) return@withVideo
        video.status = VideoStatus.UPLOADED
        video.uploadedBytes = req.event.upload.size
        video.sourceKey = ObjectStorage.RAW_PREFIX + req.event.upload.id.substringBefore('+')
        video.touch()
        videoService.requestTranscode(video)
        log.info("업로드 완료 → 변환 요청: {}", video.id)
    }

    /** 내부(만료 정리) 요청이거나 본인의 업로드 토큰일 때만 삭제 허용 */
    fun preTerminate(req: HookRequest): HookResponse {
        val http = req.event.httpRequest
        if (http.header(TusdClient.INTERNAL_HEADER) == props.internalToken) return HookResponse.OK
        val token = http.header("Authorization")?.removePrefix("Bearer ")?.trim()
        val jwt = token?.let { tokens.decodeUpload(it) }
        val videoId = videoIdOf(req.event.upload.id)
        return if (jwt != null && jwt.getClaimAsString("vid") == videoId) {
            HookResponse.OK
        } else {
            HookResponse(httpResponse = HookHttpResponse(403, "삭제 권한이 없습니다"), rejectTermination = true)
        }
    }

    @Transactional
    fun postTerminate(req: HookRequest) = withVideo(req) { video ->
        if (video.tusUploadId != req.event.upload.id) return@withVideo // 이미 새 업로드로 바뀜
        if (video.status == VideoStatus.UPLOADING) {
            video.status = VideoStatus.UPLOAD_PENDING
            video.uploadedBytes = 0
        }
        video.tusUploadId = null
        video.touch()
    }

    private fun withVideo(req: HookRequest, block: (Video) -> Unit) {
        val id = videoIdOf(req.event.upload.id)
        videos.findById(id).ifPresent(block)
    }

    /** "{videoId}.{시도ID}" 또는 s3store의 "{videoId}.{시도ID}+{multipartId}" */
    private fun videoIdOf(tusUploadId: String) = ObjectStorage.videoIdOf(tusUploadId)
}
