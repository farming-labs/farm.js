package dev.farmjs.mobile.shell

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.PermissionRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

/**
 * The Android permissions behind what web screens ask for: the microphone and camera
 * (`getUserMedia`) and location (`navigator.geolocation`). The app declares them in its manifest
 * with `mobile.permissions`; one it does not declare is refused without asking. Android asks the
 * user once and remembers the answer. Requests wait in line, one system dialog at a time.
 */
class WebPermissions(private val activity: AppCompatActivity) {
    private class Pending(val permissions: List<String>, val done: (Set<String>) -> Unit)

    private val declared: Set<String> = readDeclared()
    private val waiting = ArrayDeque<Pending>()
    private var asking: Pending? = null

    // Registered while the activity is created, as the Activity Result API requires.
    private val launcher = activity.registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        val pending = asking
        asking = null
        if (pending != null) pending.done(pending.permissions.filter(::held).toSet())
        next()
    }

    /** Calls [done] with those of [permissions] the app holds, after asking for missing ones. */
    fun request(permissions: List<String>, done: (Set<String>) -> Unit) {
        waiting.addLast(Pending(permissions.filter { it in declared }, done))
        next()
    }

    private fun next() {
        while (asking == null) {
            val pending = waiting.removeFirstOrNull() ?: return
            val missing = pending.permissions.filterNot(::held)
            if (missing.isEmpty()) {
                pending.done(pending.permissions.toSet())
            } else {
                asking = pending
                launcher.launch(missing.toTypedArray())
            }
        }
    }

    private fun held(permission: String): Boolean =
        ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED

    // The flags overload is API 33; the int one is deprecated there.
    @Suppress("DEPRECATION")
    private fun readDeclared(): Set<String> {
        val packageManager = activity.packageManager
        val info = if (Build.VERSION.SDK_INT >= 33) {
            packageManager.getPackageInfo(
                activity.packageName,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()),
            )
        } else {
            packageManager.getPackageInfo(activity.packageName, PackageManager.GET_PERMISSIONS)
        }
        return info.requestedPermissions?.toSet() ?: emptySet()
    }

    companion object {
        /** The Android permission each `getUserMedia` resource needs. */
        val CAPTURE = mapOf(
            PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
            PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
        )

        /** Either is enough for `navigator.geolocation`: Android 12 lets the user pick approximate. */
        val LOCATION = listOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
    }
}
