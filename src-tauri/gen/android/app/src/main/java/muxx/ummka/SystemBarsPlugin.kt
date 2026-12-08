package muxx.ummka

import android.app.Activity
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@TauriPlugin
class SystemBarsPlugin(private val host: Activity) : Plugin(host) {
    @Command
    fun setVideoFullscreen(invoke: Invoke) {
        val fullscreen = invoke.getArgs().getBoolean("fullscreen")
        host.runOnUiThread {
            val bars = WindowCompat.getInsetsController(host.window, host.window.decorView)
            if (fullscreen) bars.hide(WindowInsetsCompat.Type.systemBars())
            else bars.show(WindowInsetsCompat.Type.systemBars())
            invoke.resolve()
        }
    }

    @Command
    fun setDarkIcons(invoke: Invoke) {
        val dark = invoke.getArgs().getBoolean("dark")
        host.runOnUiThread {
            WindowCompat.getInsetsController(host.window, host.window.decorView)
                .isAppearanceLightStatusBars = dark
            invoke.resolve()
        }
    }
}
