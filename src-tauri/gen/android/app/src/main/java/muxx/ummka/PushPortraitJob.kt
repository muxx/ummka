package muxx.ummka

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.app.job.JobWorkItem
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.annotation.RequiresApi
import java.util.concurrent.Executors

// FCM can deliver the next alert while Android fetches optional artwork.
// Only an opaque delivery stamp crosses the scheduler boundary.
class PushPortraitJob : JobService() {
    companion object {
        private const val JOB = 40780
        private val worker = Executors.newSingleThreadExecutor()

        @RequiresApi(30)
        fun enqueue(context: Context, delivery: Long) {
            val job = JobInfo.Builder(JOB, ComponentName(context, PushPortraitJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            if (Build.VERSION.SDK_INT >= 31) job.setExpedited(true) else job.setOverrideDeadline(0)
            val item = JobWorkItem(Intent().putExtra("delivery", delivery))
            context.getSystemService(JobScheduler::class.java).enqueue(job.build(), item)
        }
    }

    @Volatile private var active: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        if (Build.VERSION.SDK_INT < 30) return false
        active = params
        worker.execute {
            while (active === params) {
                // A final empty dequeue tells Android to finish the job.
                val work = runCatching { params.dequeueWork() }.getOrNull() ?: break
                val delivery = work.intent?.getLongExtra("delivery", 0L) ?: 0L
                runCatching {
                    if (delivery != 0L) PushConversations.decorate(this, delivery) { active === params }
                }
                if (active === params) runCatching { params.completeWork(work) }.onFailure { return@execute }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        if (active === params) active = null
        return false
    }
}
