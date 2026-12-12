package com.mss.api.storage

import com.mss.api.common.AppProperties
import org.slf4j.LoggerFactory
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.S3Client
import java.net.URI

/** STORAGE_BACKEND(fs | seaweed)에 따라 ObjectStorage 구현을 고른다 */
@Configuration
class StorageConfig {
    private val log = LoggerFactory.getLogger(javaClass)

    @Bean
    fun objectStorage(props: AppProperties): ObjectStorage {
        val s = props.storage
        log.info("스토리지 백엔드: {}", s.backend)
        return when (s.backend) {
            "fs" -> FsObjectStorage(s.fsRoot)
            "seaweed" -> S3ObjectStorage(
                S3Client.builder()
                    .endpointOverride(URI.create(s.s3Endpoint))
                    .region(Region.of(s.s3Region))
                    .credentialsProvider(
                        StaticCredentialsProvider.create(AwsBasicCredentials.create(s.s3AccessKey, s.s3SecretKey)),
                    )
                    .forcePathStyle(true)
                    // AWS 외 S3 호환 저장소와의 호환을 위해 필요할 때만 체크섬 계산
                    .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                    .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                    .build(),
                s.s3Bucket,
            )
            else -> error("알 수 없는 STORAGE_BACKEND: ${s.backend} (fs | seaweed)")
        }
    }
}
