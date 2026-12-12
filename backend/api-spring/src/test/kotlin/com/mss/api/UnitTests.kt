package com.mss.api

import com.mss.api.messaging.Streams
import com.mss.api.storage.FsObjectStorage
import com.mss.api.storage.ObjectStorage
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class StreamsTest {
    @Test
    fun `아웃박스 subject 라우팅`() {
        assertTrue(Streams.isJetStream("transcode.request"))
        assertTrue(Streams.isJetStream("live.started"))
        assertTrue(Streams.isJetStream("search.index"))
        assertFalse(Streams.isJetStream("chat.control.ch_1"))
        assertFalse(Streams.isJetStream("transcode.progress"))
    }
}

class ObjectStorageTest {
    @Test
    fun `tusd 파일 이름에서 영상 ID 추출`() {
        assertEquals("abcDEF123_-", ObjectStorage.videoIdOf("abcDEF123_-.Xy12ab34"))
        assertEquals("abcDEF123_-", ObjectStorage.videoIdOf("abcDEF123_-.Xy12ab34.info"))
        assertEquals("abcDEF123_-", ObjectStorage.videoIdOf("abcDEF123_-.Xy12ab34+multipart-id"))
    }

    @Test
    fun `fs 저장소 prefix 삭제와 찌꺼기 정리`(@TempDir dir: Path) {
        val storage = FsObjectStorage(dir.toString())
        storage.put("vod/v1/720p/seg_1.m4s", "a".byteInputStream(), "video/mp4", 1)
        storage.put("vod/v12/720p/seg_1.m4s", "a".byteInputStream(), "video/mp4", 1)
        storage.deletePrefix("vod/v1/")
        assertFalse(storage.exists("vod/v1/720p/seg_1.m4s"))
        assertTrue(storage.exists("vod/v12/720p/seg_1.m4s"))
        assertFalse(Files.exists(dir.resolve("vod/v1")), "빈 폴더를 남기지 않는다")

        storage.put("raw/known.a1", "x".byteInputStream(), "video/mp4", 1)
        storage.put("raw/orphan.b2", "x".byteInputStream(), "video/mp4", 1)
        storage.put("raw/orphan.b2.info", "{}".byteInputStream(), "application/json", 2)
        val old = FileTime.from(Instant.now().minusSeconds(3600))
        listOf("known.a1", "orphan.b2", "orphan.b2.info").forEach { Files.setLastModifiedTime(dir.resolve("raw/$it"), old) }

        val removed = storage.cleanupOrphanUploads(Instant.now()) { it == "known" }
        assertEquals(2, removed)
        assertTrue(storage.exists("raw/known.a1"))
        assertFalse(storage.exists("raw/orphan.b2"))
    }
}
