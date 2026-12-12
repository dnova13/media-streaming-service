package com.mss.api.storage

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.time.Instant
import kotlin.io.path.isDirectory
import kotlin.io.path.name

/** A안: 로컬 파일시스템 (Nginx가 같은 디렉터리를 직접 서빙) */
class FsObjectStorage(root: String) : ObjectStorage {
    private val root: Path = Path.of(root).toAbsolutePath().normalize()

    private fun resolve(key: String): Path {
        val path = root.resolve(key).normalize()
        require(path.startsWith(root)) { "잘못된 키: $key" }
        return path
    }

    override fun put(key: String, input: InputStream, contentType: String, size: Long) {
        val path = resolve(key)
        Files.createDirectories(path.parent)
        input.use { Files.copy(it, path, StandardCopyOption.REPLACE_EXISTING) }
    }

    override fun get(key: String): InputStream = Files.newInputStream(resolve(key))

    override fun exists(key: String): Boolean = Files.isRegularFile(resolve(key))

    override fun delete(key: String) {
        Files.deleteIfExists(resolve(key))
    }

    override fun deletePrefix(prefix: String) {
        val dir = resolve(prefix.substringBeforeLast('/', ""))
        val namePrefix = prefix.substringAfterLast('/')
        if (!dir.isDirectory()) return
        if (namePrefix.isEmpty() && dir != root) return deleteRecursively(dir) // "vod/{id}/" 는 폴더째 지운다
        Files.list(dir).use { entries ->
            entries.filter { it.name.startsWith(namePrefix) }.forEach(::deleteRecursively)
        }
    }

    override fun cleanupOrphanUploads(olderThan: Instant, isKnown: (String) -> Boolean): Int {
        val dir = resolve(ObjectStorage.RAW_PREFIX.trimEnd('/'))
        if (!dir.isDirectory()) return 0
        var count = 0
        Files.list(dir).use { entries ->
            entries.filter { Files.isRegularFile(it) }
                .filter { Files.getLastModifiedTime(it).toInstant().isBefore(olderThan) }
                .filter { !isKnown(ObjectStorage.videoIdOf(it.name)) }
                .forEach {
                    Files.deleteIfExists(it)
                    count++
                }
        }
        return count
    }

    private fun deleteRecursively(path: Path) {
        if (path.isDirectory()) {
            Files.walk(path).use { walk -> walk.sorted(Comparator.reverseOrder()).forEach(Files::deleteIfExists) }
        } else {
            Files.deleteIfExists(path)
        }
    }
}
