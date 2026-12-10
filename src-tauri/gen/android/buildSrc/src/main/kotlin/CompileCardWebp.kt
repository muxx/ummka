import java.io.File
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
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

@DisableCachingByDefault(because = "Compiles the verified sources with the installed host NDK")
abstract class CompileCardWebp : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val source: DirectoryProperty
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val dependencies: DirectoryProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val rasterHeader: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val frameSource: RegularFileProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.RELATIVE) abstract val frameHeader: RegularFileProperty
    @get:Internal abstract val ndk: DirectoryProperty
    @get:InputFile @get:PathSensitive(PathSensitivity.NAME_ONLY) abstract val sdkProperties: RegularFileProperty
    @get:Input abstract val minSdk: Property<Int>
    @get:Input abstract val abis: ListProperty<String>
    @get:Input abstract val verifyService: Property<Boolean>
    @get:OutputDirectory abstract val output: DirectoryProperty
    @get:Inject abstract val commands: ExecOperations

    @TaskAction fun compile() {
        val bin = ndk.get().asFile.resolve("toolchains/llvm/prebuilt").listFiles()!!
            .single(File::isDirectory).resolve("bin")
        val clang = bin.tool("clang")
        val clangxx = bin.tool("clang++")
        val webp = dependencies.get().asFile.resolve("libwebp")
        val skcms = dependencies.get().asFile.resolve("skcms")
        val inputs = source.get().asFile
        val webpSources = webp.walkTopDown().filter { it.isFile && it.extension == "c" }
            .sortedBy { it.path }.map { it.absolutePath }.toList()
        val output = output.get().asFile
        output.deleteRecursively()

        for (abi in abis.get()) {
            val arch = ndkTarget(abi)
            val common = listOf("--target=$arch${minSdk.get()}", "-fPIC", "-Os",
                "-ffunction-sections", "-fdata-sections", "-fstack-protector-strong",
                "-D_FORTIFY_SOURCE=2", "-fvisibility=hidden")
            val work = temporaryDir.resolve(abi).apply { mkdirs() }
            val icc = listOf("skcms.cc", "src/skcms_TransformBaseline.cc").map { path ->
                val src = skcms.resolve(path)
                work.resolve("${src.nameWithoutExtension}.o").also { target ->
                    commands.exec {
                        commandLine(listOf(clangxx) + common + listOf("-std=c++17", "-DSKCMS_PORTABLE",
                            "-fno-exceptions", "-fno-rtti", "-c", src.absolutePath, "-o", target.absolutePath))
                    }
                }
            }
            val adapters = listOf(inputs.resolve("card_webp.c"), frameSource.get().asFile).map { source ->
                val flags = listOf(clang) + common + listOf("-std=c11", "-D_GNU_SOURCE",
                    "-Wall", "-Wextra", "-Wconversion", "-Werror",
                    "-I", rasterHeader.get().asFile.parent, "-I", frameHeader.get().asFile.parent,
                    "-I", webp.absolutePath, "-I", webp.resolve("src").absolutePath, "-I", skcms.absolutePath, source.absolutePath) +
                    if (verifyService.get()) listOf("-DUMMKA_CARD_WEBP_CHECK") else emptyList()
                commands.exec {
                    commandLine(flags + listOf("--analyze", "-Xanalyzer", "-analyzer-werror",
                        "-Xanalyzer", "-analyzer-output=text"))
                }
                work.resolve("${source.nameWithoutExtension}.o").also { obj ->
                    commands.exec { commandLine(flags + listOf("-c", "-o", obj.absolutePath)) }
                }
            }

            val library = output.resolve(abi).apply { mkdirs() }.resolve("libummka_card_webp.so")
            commands.exec {
                commandLine(listOf(clang) + common + listOf("-shared", "-I", webp.absolutePath,
                    "-DWEBP_HAVE_GCC_ATOMICS", "-Wl,--gc-sections,--no-undefined,-z,relro,-z,now,-z,max-page-size=16384",
                    "-Wl,-soname,${library.name}", "-Wl,--version-script=${inputs.resolve("exports.map")}") +
                    webpSources + icc.map { it.absolutePath } + adapters.map { it.absolutePath } + listOf("-lm", "-o", library.absolutePath) +
                    if (verifyService.get()) listOf("-llog") else emptyList())
            }
        }
    }

    private fun File.tool(name: String) = listFiles()!!.single { it.name == name || it.name == "$name.exe" }.absolutePath
}
