package com.mss.api.storage

import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.AbortMultipartUploadRequest
import software.amazon.awssdk.services.s3.model.Delete
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest
import software.amazon.awssdk.services.s3.model.DeleteObjectsRequest
import software.amazon.awssdk.services.s3.model.GetObjectRequest
import software.amazon.awssdk.services.s3.model.HeadObjectRequest
import software.amazon.awssdk.services.s3.model.ListMultipartUploadsRequest
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request
import software.amazon.awssdk.services.s3.model.NoSuchKeyException
import software.amazon.awssdk.services.s3.model.ObjectIdentifier
import software.amazon.awssdk.services.s3.model.PutObjectRequest
import software.amazon.awssdk.services.s3.model.S3Exception
import java.io.InputStream
import java.time.Instant

/** B2안: SeaweedFS S3 게이트웨이 (AWS SDK v2를 S3 표준 클라이언트로 사용) */
class S3ObjectStorage(private val s3: S3Client, private val bucket: String) : ObjectStorage {

    override fun put(key: String, input: InputStream, contentType: String, size: Long) {
        input.use {
            s3.putObject(
                PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType).build(),
                RequestBody.fromInputStream(it, size),
            )
        }
    }

    override fun get(key: String): InputStream =
        s3.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build())

    override fun exists(key: String): Boolean = try {
        s3.headObject(HeadObjectRequest.builder().bucket(bucket).key(key).build())
        true
    } catch (e: NoSuchKeyException) {
        false
    } catch (e: S3Exception) {
        if (e.statusCode() == 404) false else throw e
    }

    override fun delete(key: String) {
        s3.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build())
    }

    override fun deletePrefix(prefix: String) {
        val keys = s3.listObjectsV2Paginator(ListObjectsV2Request.builder().bucket(bucket).prefix(prefix).build())
            .contents().map { it.key() }
        deleteKeys(keys)
    }

    override fun cleanupOrphanUploads(olderThan: Instant, isKnown: (String) -> Boolean): Int {
        var count = 0
        // 1) 끝나지 않은 멀티파트 업로드 중단
        s3.listMultipartUploadsPaginator(
            ListMultipartUploadsRequest.builder().bucket(bucket).prefix(ObjectStorage.RAW_PREFIX).build(),
        ).uploads()
            .filter { it.initiated().isBefore(olderThan) }
            .filter { !isKnown(ObjectStorage.videoIdOf(it.key().removePrefix(ObjectStorage.RAW_PREFIX))) }
            .forEach {
                s3.abortMultipartUpload(
                    AbortMultipartUploadRequest.builder().bucket(bucket).key(it.key()).uploadId(it.uploadId()).build(),
                )
                count++
            }
        // 2) 남은 .info / .part / 원본 오브젝트 삭제
        val stale = s3.listObjectsV2Paginator(
            ListObjectsV2Request.builder().bucket(bucket).prefix(ObjectStorage.RAW_PREFIX).build(),
        ).contents()
            .filter { it.lastModified().isBefore(olderThan) }
            .filter { !isKnown(ObjectStorage.videoIdOf(it.key().removePrefix(ObjectStorage.RAW_PREFIX))) }
            .map { it.key() }
        deleteKeys(stale)
        return count + stale.size
    }

    private fun deleteKeys(keys: List<String>) {
        keys.chunked(1000).forEach { chunk ->
            s3.deleteObjects(
                DeleteObjectsRequest.builder().bucket(bucket)
                    .delete(Delete.builder().objects(chunk.map { ObjectIdentifier.builder().key(it).build() }).build())
                    .build(),
            )
        }
    }
}
