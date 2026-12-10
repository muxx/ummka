import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.Properties
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ArchiveOperations
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.provider.ListProperty
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations
import org.gradle.work.DisableCachingByDefault

internal fun verifyDigest(bytes: ByteArray, expected: String?, name: String) {
    val actual = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))
    require(actual == expected) { "SHA-256 mismatch for $name" }
}

@DisableCachingByDefault(because = "Preparing a verified release is inexpensive once the archives are cached")
abstract class PreparePdfium : DefaultTask() {
    @get:Input abstract val abis: ListProperty<String>
    @get:InputFiles @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val packages: ConfigurableFileCollection
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val supply: DirectoryProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.NONE)
    abstract val verifier: RegularFileProperty
    @get:OutputDirectory abstract val jniLibs: DirectoryProperty
    @get:OutputDirectory abstract val assets: DirectoryProperty
    @get:OutputDirectory abstract val headers: DirectoryProperty

    @get:Inject abstract val archives: ArchiveOperations
    @get:Inject abstract val files: FileSystemOperations
    @get:Inject abstract val commands: ExecOperations

    @TaskAction fun prepare() {
        val directory = supply.get().asFile
        val lock = Properties().apply {
            directory.resolve("release.properties").inputStream().use { load(it) }
        }
        val documents = lock.stringPropertyNames().filter { it == "LICENSE" || it.startsWith("licenses/") }.toSet()
        val includes = setOf("include/fpdfview.h", "include/fpdf_text.h", "include/fpdf_searchex.h")
        val selected = abis.get()
        require(selected.isNotEmpty() && selected.size == selected.toSet().size)
        val inputs = packages.files.associateBy { it.name }
        require(inputs.size == selected.size) { "Wrong number of PDFium archives for $selected" }
        files.delete { delete(jniLibs, assets, headers) }
        val notices = assets.get().asFile.resolve("licenses/pdfium")
        notices.mkdirs()
        directory.resolve("NOTICE.txt").copyTo(notices.resolve("NOTICE.txt"))

        for (abi in selected) {
            val tgz = inputs.getValue("${lock.getProperty("$abi.module")}-${lock.getProperty("version")}.tgz")
            verifyDigest(tgz.readBytes(), lock.getProperty("$abi.archive"), tgz.name)
            commands.exec {
                commandLine(verifier.get().asFile, "attestation", "verify", tgz, "--repo", "bblanchon/pdfium-binaries",
                    "--predicate-type", "https://slsa.dev/provenance/v1", "--deny-self-hosted-runners",
                    "--signer-workflow", "bblanchon/pdfium-binaries/.github/workflows/build-all.yml",
                    "--source-digest", lock.getProperty("recipe"),
                    "--bundle", directory.resolve("provenance.jsonl"),
                    "--custom-trusted-root", directory.resolve("trusted-root.jsonl"))
            }
            val expected = documents + includes + "lib/libpdfium.so"
            val found = mutableSetOf<String>()
            archives.tarTree(archives.gzip(tgz)).visit {
                val name = relativePath.pathString
                if (isDirectory) return@visit
                if (name.startsWith("licenses/")) require(name in documents) { "Unpinned PDFium notice: $name" }
                if (name !in expected) return@visit
                require(found.add(name)) { "Duplicate PDFium entry: $name" }
                val bytes = open().use { it.readBytes() }
                val library = name == "lib/libpdfium.so"
                verifyDigest(bytes, lock.getProperty(if (library) "$abi.library" else name), name)
                val output = when {
                    library -> {
                        verifyElf(bytes, abi)
                        jniLibs.get().asFile.resolve("$abi/libpdfium.so")
                    }
                    name in includes -> headers.get().asFile.resolve(name.substringAfter('/'))
                    else -> notices.resolve(name)
                }
                if (library || abi == selected.first()) {
                    output.parentFile.mkdirs()
                    output.writeBytes(bytes)
                }
            }
            require(found == expected) { "Missing PDFium entries: ${expected - found}" }
        }
    }

    private fun verifyElf(bytes: ByteArray, abi: String) {
        val elf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val (bits, machine) = when (abi) {
            "armeabi-v7a" -> 1 to 40
            "arm64-v8a" -> 2 to 183
            "x86" -> 1 to 3
            "x86_64" -> 2 to 62
            else -> error("Unsupported Android ABI $abi")
        }
        require(bytes.size >= 64 && elf.getInt(0) == 0x464c457f &&
            elf.get(4).toInt() == bits && elf.get(5).toInt() == 1 &&
            elf.getShort(16).toInt() == 3 && elf.getShort(18).toInt() == machine
        ) { "Invalid PDFium ELF for $abi" }
    }
}
