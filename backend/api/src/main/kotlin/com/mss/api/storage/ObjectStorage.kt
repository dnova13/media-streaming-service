package com.mss.api.storage

import java.io.InputStream
import java.time.Instant

/**
 * 스토리지 추상화. 키 = 경로 (예: vod/{videoId}/720p/seg_00001.m4s).
 * fs(A안)와 seaweed(B2안) 구현이 같은 동작을 해야 한다 (tests/storage-contract).
 */
interface ObjectStorage {
    fun put(key: String, input: InputStream, contentType: String, size: Long)
    fun get(key: String): InputStream
    fun exists(key: String): Boolean
    fun delete(key: String)

    /** 이름이 prefix로 시작하는 모든 키 삭제 (S3 prefix 의미) */
    fun deletePrefix(prefix: String)

    /**
     * tusd가 남긴 raw/ 아래 찌꺼기 정리. lastModified가 olderThan 이전이고
     * isKnown(videoId)가 false인 업로드만 지운다. 지운 개수를 돌려준다.
     */
    fun cleanupOrphanUploads(olderThan: Instant, isKnown: (String) -> Boolean): Int

    companion object {
        const val RAW_PREFIX = "raw/"

        /** tusd 파일 이름에서 영상 ID 추출: {id}, {id}.info, {id}.part, {id}.lock, {id}+{multipartId} */
        fun videoIdOf(name: String): String = name.substringBefore('+').substringBefore('.')
    }
}
