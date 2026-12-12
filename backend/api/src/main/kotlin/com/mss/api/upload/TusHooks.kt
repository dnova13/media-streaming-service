package com.mss.api.upload

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.annotation.JsonProperty

/** tusd v2 HTTP 훅 요청 (https://tus.github.io/tusd/advanced-topics/hooks/) */
@JsonIgnoreProperties(ignoreUnknown = true)
data class HookRequest(
    @JsonProperty("Type") val type: String,
    @JsonProperty("Event") val event: HookEvent,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class HookEvent(
    @JsonProperty("Upload") val upload: HookUpload,
    @JsonProperty("HTTPRequest") val httpRequest: HookHttpRequest,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class HookUpload(
    @JsonProperty("ID") val id: String = "",
    @JsonProperty("Size") val size: Long = 0,
    @JsonProperty("Offset") val offset: Long = 0,
    @JsonProperty("MetaData") val metaData: Map<String, String>? = null,
)

@JsonIgnoreProperties(ignoreUnknown = true)
data class HookHttpRequest(
    @JsonProperty("Method") val method: String = "",
    @JsonProperty("URI") val uri: String = "",
    @JsonProperty("Header") val header: Map<String, List<String>>? = null,
) {
    fun header(name: String): String? =
        header?.entries?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.firstOrNull()
}

/** tusd v2 HTTP 훅 응답 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class HookResponse(
    @JsonProperty("HTTPResponse") val httpResponse: HookHttpResponse? = null,
    @JsonProperty("RejectUpload") val rejectUpload: Boolean? = null,
    @JsonProperty("RejectTermination") val rejectTermination: Boolean? = null,
    @JsonProperty("ChangeFileInfo") val changeFileInfo: ChangeFileInfo? = null,
) {
    companion object {
        val OK = HookResponse()

        fun reject(status: Int, code: String, message: String) = HookResponse(
            httpResponse = HookHttpResponse(status, """{"code":"$code","message":"$message"}""", mapOf("Content-Type" to "application/json")),
            rejectUpload = true,
        )
    }
}

@JsonInclude(JsonInclude.Include.NON_NULL)
data class HookHttpResponse(
    @JsonProperty("StatusCode") val statusCode: Int,
    @JsonProperty("Body") val body: String? = null,
    @JsonProperty("Header") val header: Map<String, String>? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ChangeFileInfo(
    @JsonProperty("ID") val id: String? = null,
    @JsonProperty("MetaData") val metaData: Map<String, String>? = null,
)
