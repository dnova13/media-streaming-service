package com.mss.api

import com.mss.api.storage.FsObjectStorage
import com.mss.api.storage.ObjectStorage
import com.mss.api.storage.S3ObjectStorage
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import org.junit.jupiter.api.io.TempDir
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Client
import java.net.URI
import java.nio.file.Path
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** fs 와 SeaweedFS 구현이 같은 동작을 하는지 검사 (SeaweedFS는 tests/storage-contract/run.sh 로 실행) */
class StorageContractTest {
    @Test
    fun `fs 구현`(@TempDir dir: Path) = contract(FsObjectStorage(dir.toString()))

    @Test
    @EnabledIfEnvironmentVariable(named = "S3_TEST_ENDPOINT", matches = ".+")
    fun `SeaweedFS 구현`() {
        val credentials = AwsBasicCredentials.create(System.getenv("S3_TEST_ACCESS_KEY"), System.getenv("S3_TEST_SECRET_KEY"))
        S3Client.builder()
            .endpointOverride(URI.create(System.getenv("S3_TEST_ENDPOINT")))
            .region(Region.US_EAST_1)
            .forcePathStyle(true)
            .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
            .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
            .credentialsProvider(StaticCredentialsProvider.create(credentials))
            .build()
            .use { contract(S3ObjectStorage(it, "media")) }
    }

    private fun ObjectStorage.putText(key: String, text: String) =
        put(key, text.byteInputStream(), "application/octet-stream", text.toByteArray().size.toLong())

    private fun contract(s: ObjectStorage) {
        s.putText("vod/kt1/720p/seg.m4s", "가나다")
        s.putText("vod/kt12/720p/seg.m4s", "b")
        assertEquals("가나다", s.get("vod/kt1/720p/seg.m4s").use { it.readBytes().decodeToString() })
        assertFalse(s.exists("vod/kt1/none"))

        s.deletePrefix("vod/kt1/")
        assertFalse(s.exists("vod/kt1/720p/seg.m4s"))
        assertTrue(s.exists("vod/kt12/720p/seg.m4s"))

        s.delete("vod/kt12/720p/seg.m4s")
        assertFalse(s.exists("vod/kt12/720p/seg.m4s"))
        s.delete("vod/kt12/720p/seg.m4s") // 없는 키 삭제도 성공

        // tusd 업로드: 원본과 .info, 시도 ID가 붙은 이름까지 prefix로 지운다
        s.putText("raw/ktA.try1", "x")
        s.putText("raw/ktA.try1.info", "{}")
        s.putText("raw/ktB.try1", "x")
        assertEquals(0, s.cleanupOrphanUploads(Instant.now().minusSeconds(3600)) { false })
        assertEquals(2, s.cleanupOrphanUploads(Instant.now().plusSeconds(60)) { it == "ktB" })
        assertTrue(s.exists("raw/ktB.try1"))
        s.deletePrefix("raw/ktB")
        assertFalse(s.exists("raw/ktB.try1"))
    }
}
