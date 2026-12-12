package com.mss.api.search

/**
 * 검색 엔진 추상화. 지금은 Meilisearch 구현만 있고,
 * 한국어 품질이 부족하면 OpenSearch + nori 구현으로 교체한다.
 */
interface SearchEngine {
    fun ensureIndexes()
    fun upsert(index: String, documents: List<Map<String, Any?>>)
    fun delete(index: String, id: String)
    fun search(index: String, query: String, limit: Int, offset: Int): SearchResult

    companion object {
        const val VIDEOS = "videos"
        const val CHANNELS = "channels"
    }
}

data class SearchResult(val hits: List<Map<String, Any?>>, val total: Long)
