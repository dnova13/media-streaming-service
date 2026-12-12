package com.mss.api.search

import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** 검색은 API를 거친다: 공개 목록에 있는 것만 색인되어 있으므로 권한 필터가 인덱스 단계에서 강제된다 */
@RestController
class SearchController(private val engine: SearchEngine) {
    @GetMapping("/api/search")
    fun search(
        @RequestParam q: String,
        @RequestParam(defaultValue = "videos") type: String,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "20") limit: Int,
    ): SearchResult {
        val index = if (type == "channels") SearchEngine.CHANNELS else SearchEngine.VIDEOS
        val size = limit.coerceIn(1, 50)
        return engine.search(index, q.take(100), size, page.coerceAtLeast(0) * size)
    }
}
