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
/** 진입점 handle()에서 내부 메서드를 부르므로(자기 호출은 프록시를 안 거침) 클래스 단위로 트랜잭션을 건다 */
@Service
@Transactional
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
        val video = videos.findForUpdate(videoId)
            ?: return HookResponse.reject(404, "NOT_FOUND", "영상을 찾을 수 없습니다")
        if (video.ownerId.toString() != jwt.subject) return HookResponse.reject(403, "FORBIDDEN", "권한이 없습니다")
        if (video.status !in setOf(VideoStatus.UPLOAD_PENDING, VideoStatus.UPLOADING)) {
            return HookResponse.reject(409, "INVALID_STATE", "업로드할 수 없는 상태입니다")
        }
        // 같은 영상에 새 업로드를 시작하면 이전 미완료 업로드는 지운다
        video.tusUploadId?.let { tusd.terminate(it) }
        video.status = VideoStatus.UPLOADING
        video.totalBytes = upload.size
        video.uploadedBytes = 0
        // 여기서 바로 새 ID를 기록해야, 뒤늦게 온 이전 업로드의 훅과 구분된다
        val uploadId = "$videoId.${Ids.secret(8)}"
        video.tusUploadId = uploadId
        video.touch()
        return HookResponse(changeFileInfo = ChangeFileInfo(id = uploadId))
    }

    /** s3store는 ID 뒤에 +{multipartId}를 붙이므로, 삭제할 때 쓸 전체 ID로 바꿔 둔다 */
    fun postCreate(req: HookRequest) = withCurrentUpload(req) { video ->
        video.tusUploadId = req.event.upload.id
        video.touch()
    }

    fun postReceive(req: HookRequest) = withCurrentUpload(req) { video ->
        if (video.status == VideoStatus.UPLOADING) {
            video.uploadedBytes = req.event.upload.offset
            video.touch()
        }
    }

    fun postFinish(req: HookRequest) = withCurrentUpload(req) { video ->
        if (video.status != VideoStatus.UPLOADING) return@withCurrentUpload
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

    fun postTerminate(req: HookRequest) = withCurrentUpload(req) { video ->
        if (video.status == VideoStatus.UPLOADING) {
            video.status = VideoStatus.UPLOAD_PENDING
            video.uploadedBytes = 0
        }
        video.tusUploadId = null
        video.touch()
    }

    /** 훅이 이 영상의 현재 업로드에서 온 것일 때만 실행한다 (늦게 온 이전 업로드의 훅은 버린다) */
    private fun withCurrentUpload(req: HookRequest, block: (Video) -> Unit) {
        val uploadId = req.event.upload.id
        val video = videos.findForUpdate(videoIdOf(uploadId)) ?: return
        if (video.tusUploadId?.substringBefore('+') == uploadId.substringBefore('+')) block(video)
    }

    /** "{videoId}.{시도ID}" 또는 s3store의 "{videoId}.{시도ID}+{multipartId}" */
    private fun videoIdOf(tusUploadId: String) = ObjectStorage.videoIdOf(tusUploadId)
}
