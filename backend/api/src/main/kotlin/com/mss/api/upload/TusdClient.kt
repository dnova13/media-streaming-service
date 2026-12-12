package com.mss.api.upload

import com.mss.api.common.AppProperties
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatusCode
import org.springframework.stereotype.Component
import org.springframework.web.client.RestClient

/** tusd 내부 주소로 업로드 삭제(tus Termination) 요청 */
@Component
class TusdClient(private val props: AppProperties) {
    private val log = LoggerFactory.getLogger(javaClass)
    private val client = RestClient.builder().baseUrl(props.upload.tusdInternalUrl.trimEnd('/') + "/").build()

    /** 성공했거나 이미 없으면 true */
    fun terminate(tusUploadId: String): Boolean = try {
        client.delete()
            .uri(tusUploadId)
            .header("Tus-Resumable", "1.0.0")
            .header(INTERNAL_HEADER, props.internalToken)
            .retrieve()
            .onStatus(HttpStatusCode::isError) { _, _ -> }
            .toBodilessEntity()
            .let { it.statusCode.is2xxSuccessful || it.statusCode.value() == 404 }
    } catch (e: Exception) {
        log.warn("tusd 업로드 삭제 실패 {}: {}", tusUploadId, e.message)
        false
    }

    companion object {
        const val INTERNAL_HEADER = "X-Internal-Token"
    }
}
