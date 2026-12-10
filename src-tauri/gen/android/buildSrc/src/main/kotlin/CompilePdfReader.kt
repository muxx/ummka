import java.io.File
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations
import org.gradle.work.DisableCachingByDefault

@DisableCachingByDefault(because = "One short C file is compiled with the installed host NDK")
abstract class CompilePdfReader : DefaultTask() {
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val source: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val rasterHeader: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val pageHeader: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val pdfRasterHeader: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val sourceHeader: RegularFileProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val headers: DirectoryProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val libraries: DirectoryProperty
    @get:Internal abstract val ndk: DirectoryProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.NAME_ONLY) abstract val sdkProperties: RegularFileProperty
    @get:Input abstract val minSdk: Property<Int>
    @get:OutputDirectory abstract val output: DirectoryProperty
    @get:Inject abstract val commands: ExecOperations

    @TaskAction fun compile() {
        val toolchain = ndk.get().asFile.resolve("toolchains/llvm/prebuilt").listFiles()!!.single { it.isDirectory }
        val clang = toolchain.resolve("bin").listFiles()!!.single { it.name == "clang" || it.name == "clang.exe" }
        val libDir = libraries.get().asFile
        val generated = output.get().asFile
        generated.deleteRecursively()
        for (abi in libDir.listFiles()!!.filter(File::isDirectory)) {
            val arch = ndkTarget(abi.name)
            val options = listOf(clang.absolutePath, "-I", rasterHeader.get().asFile.parent, "--target=$arch${minSdk.get()}", "-std=c11", "-D_GNU_SOURCE",
                "-Wall", "-Wextra", "-Wconversion", "-Werror", "-fPIC", "-O2", "-fstack-protector-strong",
                "-D_FORTIFY_SOURCE=2", "-fvisibility=hidden", "-I", headers.get().asFile.absolutePath, source.get().asFile.absolutePath)
            commands.exec {
                commandLine(options + listOf("--analyze", "-Xanalyzer", "-analyzer-werror", "-Xanalyzer", "-analyzer-output=text"))
            }
            val target = generated.resolve(abi.name).apply { mkdirs() }.resolve("libummka_pdf_reader.so")
            commands.exec {
                commandLine(options + listOf("-shared", "-Wl,--no-undefined,-z,relro,-z,now,-z,max-page-size=16384",
                    "-Wl,-soname,libummka_pdf_reader.so", "-L", abi.absolutePath, "-lpdfium", "-o", target.absolutePath))
            }
        }
    }
}


internal fun ndkTarget(abi: String): String = when (abi) {
    "arm64-v8a" -> "aarch64-linux-android"
    "armeabi-v7a" -> "armv7a-linux-androideabi"
    "x86" -> "i686-linux-android"
    "x86_64" -> "x86_64-linux-android"
    else -> error("Unsupported Android native reader ABI $abi")
}
