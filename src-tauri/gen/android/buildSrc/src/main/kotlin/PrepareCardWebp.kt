import java.io.File
import java.util.Properties
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ArchiveOperations
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

@DisableCachingByDefault(because = "Inputs are already cached by Gradle and all copied bytes are verified")
abstract class PrepareCardWebp : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val webp: ConfigurableFileCollection
    @get:InputFiles @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val skcms: ConfigurableFileCollection
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val supply: DirectoryProperty
    @get:OutputDirectory abstract val sources: DirectoryProperty
    @get:OutputDirectory abstract val assets: DirectoryProperty

    @get:Inject abstract val archives: ArchiveOperations
    @get:Inject abstract val files: FileSystemOperations

    private fun load(file: String) = Properties().apply {
        supply.file(file).get().asFile.inputStream().use { load(it) }
    }

    @TaskAction fun prepare() {
        files.delete { delete(sources, assets) }
        val notices = assets.get().asFile.resolve("licenses/card-webp").apply { mkdirs() }
        supply.file("NOTICE.txt").get().asFile.copyTo(notices.resolve("NOTICE.txt"))

        val lock = load("release.properties")
        val webpArchive = webp.singleFile
        verifyDigest(webpArchive.readBytes(), lock.getProperty("libwebp.archive"), webpArchive.name)
        unpack("libwebp", webpArchive, "libwebp-${lock.getProperty("libwebp.revision")}/", notices)
        // Gitiles makes fresh containers for the same tree. Every used source
        // and license is pinned by content regardless of archive metadata.
        unpack("skcms", skcms.singleFile, "", notices)
    }

    private fun unpack(name: String, archive: File, prefix: String, notices: File) {
        val expected = load("$name.sha256")
        val found = mutableSetOf<String>()
        archives.tarTree(archives.gzip(archive)).visit {
            val archived = relativePath.pathString
            if (isDirectory || !archived.startsWith(prefix)) return@visit
            val path = archived.removePrefix(prefix)
            val digest = expected.getProperty(path) ?: return@visit
            require(found.add(path)) { "Duplicate $name entry: $path" }
            val bytes = open().use { it.readBytes() }
            verifyDigest(bytes, digest, "$name/$path")
            val output = if (path in setOf("COPYING", "PATENTS", "LICENSE")) {
                notices.resolve("$name-$path")
            } else {
                sources.get().asFile.resolve("$name/$path")
            }
            output.parentFile.mkdirs()
            output.writeBytes(bytes)
        }
        require(found == expected.stringPropertyNames()) { "Missing $name sources or licenses" }
    }
}
