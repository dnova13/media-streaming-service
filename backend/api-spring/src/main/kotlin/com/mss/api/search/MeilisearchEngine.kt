package com.mss.api.search

import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.mss.api.common.AppProperties
import org.slf4j.LoggerFactory
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatusCode
import org.springframework.stereotype.Component
import org.springframework.web.client.RestClient
import org.springframework.web.client.body

@JsonIgnoreProperties(ignoreUnknown = true)
private data class MeiliSearchResponse(
    val hits: List<Map<String, Any?>> = emptyList(),
    val estimatedTotalHits: Long? = null,
)

@Component
class MeilisearchEngine(props: AppProperties) : SearchEngine {
    private val log = LoggerFactory.getLogger(javaClass)
    private val client = RestClient.builder()
        .baseUrl(props.search.url)
        .also { b -> if (props.search.apiKey.isNotBlank()) b.defaultHeader(HttpHeaders.AUTHORIZATION, "Bearer ${props.search.apiKey}") }
        .build()

    private val settings = mapOf(
        SearchEngine.VIDEOS to mapOf(
            "searchableAttributes" to listOf("title", "tags", "channelName", "description"),
            "filterableAttributes" to listOf("channelId", "durationSec"),
            "sortableAttributes" to listOf("viewCount", "publishedAt"),
            "rankingRules" to listOf("words", "typo", "proximity", "attribute", "exactness", "viewCount:desc"),
        ),
        SearchEngine.CHANNELS to mapOf(
            "searchableAttributes" to listOf("name", "handle", "description"),
            "sortableAttributes" to listOf("subscriberCount"),
            "rankingRules" to listOf("words", "typo", "proximity", "attribute", "exactness", "subscriberCount:desc"),
        ),
    )

    override fun ensureIndexes() {
        settings.forEach { (index, s) ->
            client.post().uri("/indexes").body(mapOf("uid" to index, "primaryKey" to "id"))
                .retrieve().onStatus(HttpStatusCode::isError) { _, _ -> }.toBodilessEntity()
            client.patch().uri("/indexes/{index}/settings", index).body(s).retrieve().toBodilessEntity()
        }
        log.info("Meilisearch 인덱스 준비: {}", settings.keys)
    }

    override fun upsert(index: String, documents: List<Map<String, Any?>>) {
        if (documents.isEmpty()) return
        client.post().uri("/indexes/{index}/documents", index).body(documents).retrieve().toBodilessEntity()
    }

    override fun delete(index: String, id: String) {
        client.delete().uri("/indexes/{index}/documents/{id}", index, id)
            .retrieve().onStatus(HttpStatusCode::isError) { _, _ -> }.toBodilessEntity()
    }

    override fun search(index: String, query: String, limit: Int, offset: Int): SearchResult {
        val res = client.post().uri("/indexes/{index}/search", index)
            .body(mapOf("q" to query, "limit" to limit, "offset" to offset))
            .retrieve()
            .body<MeiliSearchResponse>() ?: MeiliSearchResponse()
        return SearchResult(res.hits, res.estimatedTotalHits ?: res.hits.size.toLong())
    }
}
