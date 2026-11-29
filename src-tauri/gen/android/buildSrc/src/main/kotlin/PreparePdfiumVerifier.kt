import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ArchiveOperations
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

@DisableCachingByDefault(because = "The verified archive is already in the Gradle dependency cache")
abstract class PreparePdfiumVerifier : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val archive: ConfigurableFileCollection
    @get:Input abstract val digest: Property<String>
    @get:OutputFile abstract val executable: RegularFileProperty
    @get:Inject abstract val archives: ArchiveOperations

    @TaskAction fun extract() {
        val input = archive.singleFile
        verifyDigest(input.readBytes(), digest.get(), input.name)
        val contents = if (input.extension == "zip") archives.zipTree(input) else archives.tarTree(archives.gzip(input))
        val output = executable.get().asFile
        val binary = contents.matching { include("**/bin/${output.name}") }.singleFile
        binary.copyTo(output, overwrite = true)
        check(output.setExecutable(true)) { "Cannot make PDFium verifier executable: $output" }
    }
}
