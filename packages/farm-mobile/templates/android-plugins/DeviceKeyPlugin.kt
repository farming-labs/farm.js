package dev.farmjs.mobile.shell

import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.webkit.WebView
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/**
 * `native.DeviceKey` from `@farm.js/core/native`: P-256 keys in the Android Keystore that sign only
 * after a strong biometric (fingerprint, or face where the device rates it strong), for a
 * passkey-style sign-in from web screens. The shell includes it only when the app declares
 * `mobile.permissions.biometrics`.
 *
 * The private key is made inside the Keystore (StrongBox when the device has one) and never leaves
 * it. Every use needs a strong biometric, and enrolling a new one invalidates the key. Aliases are
 * `<application id>.farm.devicekey.<name>`, so apps never share one. Nothing here logs a key, the
 * data, or a signature, and the bridge logs these calls without their values.
 */
class DeviceKeyPlugin(private val activity: FragmentActivity) : FarmPlugin {
    override val name = "DeviceKey"
    override val logsValues = false

    private val prefix = "${activity.packageName}.farm.devicekey."

    /** True while `sign` shows the biometric prompt; there is one at a time. Main thread only. */
    private var signing = false

    override fun callAsync(method: String, args: Any?, webView: WebView, result: FarmCallResult) {
        val list = args as? JSONArray ?: throw invalid("DeviceKey.$method takes its arguments as an array.")
        // Every argument is checked here, on the main thread, before any key is touched.
        when (method) {
            "status" -> {
                expect(method, list, 0)
                result.resolve(status())
            }
            "create" -> {
                expect(method, list, 1)
                val alias = alias(method, list.opt(0))
                work(result) { create(alias) }
            }
            "publicKey" -> {
                expect(method, list, 1)
                val alias = alias(method, list.opt(0))
                work(result) { publicKey(alias) }
            }
            "sign" -> {
                expect(method, list, 3)
                val alias = alias(method, list.opt(0))
                val data = data(list.opt(1))
                val reason = reason(list.opt(2))
                if (signing) {
                    throw FarmCallException(
                        "canceled",
                        "DeviceKey.sign is already waiting for a biometric, so this call was canceled.",
                    )
                }
                sign(alias, data, reason, result)
            }
            "remove" -> {
                expect(method, list, 1)
                val alias = alias(method, list.opt(0))
                work(result) {
                    keyStore().deleteEntry(alias)
                    null
                }
            }
            else -> throw FarmCallException("unknown_method", "DeviceKey has no method \"$method\".")
        }
    }

    // Arguments

    private fun expect(method: String, args: JSONArray, count: Int) {
        if (args.length() != count) {
            throw invalid("DeviceKey.$method takes $count argument${if (count == 1) "" else "s"}, got ${args.length()}.")
        }
    }

    /** The Keystore alias of key `name`: 1 to 64 ASCII letters, digits, `.`, `-` or `_`. */
    private fun alias(method: String, value: Any?): String {
        val name = value as? String
        if (name == null || !NAME.matches(name)) {
            throw invalid("DeviceKey.$method argument 1 (name) must be 1 to 64 letters, digits, dots, dashes or underscores.")
        }
        return prefix + name
    }

    /** The bytes to sign. The message never repeats the value. */
    private fun data(value: Any?): ByteArray {
        val bytes = (value as? String)?.let { decode(it) }
        if (bytes == null || bytes.isEmpty() || bytes.size > MAX_DATA_BYTES) {
            throw invalid("DeviceKey.sign argument 2 (data) must be 1 byte to 64 KiB, as base64url.")
        }
        return bytes
    }

    private fun reason(value: Any?): String {
        val reason = value as? String
        if (reason == null || reason.isBlank() || reason.length > MAX_REASON_LENGTH) {
            throw invalid("DeviceKey.sign argument 3 (reason) must be 1 to 200 characters that say why, such as \"Sign in to Notes.\"")
        }
        return reason
    }

    // Keys

    /** Whether this device has a strong biometric, and whether one is enrolled and usable now. */
    private fun status(): JSONObject {
        val (biometry, enrolled) = when (BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)) {
            BiometricManager.BIOMETRIC_SUCCESS -> "biometric" to true
            // Older Android versions may not say; the prompt then decides.
            BiometricManager.BIOMETRIC_STATUS_UNKNOWN -> "biometric" to true
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED,
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE,
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> "biometric" to false
            else -> "none" to false
        }
        return JSONObject().put("biometry", biometry).put("enrolled", enrolled)
    }

    private fun create(alias: String): String {
        // The Keystore refuses a key that needs a biometric for every use while none is enrolled.
        unavailableReason()?.let { throw it }
        val store = keyStore()
        store.deleteEntry(alias)
        val pair = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            activity.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        ) {
            try {
                generate(alias, strongBox = true)
            } catch (_: StrongBoxUnavailableException) {
                generate(alias, strongBox = false)
            }
        } else {
            generate(alias, strongBox = false)
        }
        return encode(pair.public.encoded)
    }

    private fun generate(alias: String, strongBox: Boolean): java.security.KeyPair {
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // A strong biometric for every use. Before Android 11 the default timeout of -1 means
            // the same: every use, by biometric.
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) spec.setIsStrongBoxBacked(true)
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
        generator.initialize(spec.build())
        return generator.generateKeyPair()
    }

    /** The public key of [alias], or null when there is none or enrolled biometrics changed. */
    private fun publicKey(alias: String): String? {
        val store = keyStore()
        val certificate = store.getCertificate(alias) ?: return null
        val key = store.getKey(alias, null) as? PrivateKey ?: return null
        // Initializing a signature is how the Keystore reports a key a new enrollment invalidated.
        try {
            Signature.getInstance(ALGORITHM).initSign(key)
        } catch (_: KeyPermanentlyInvalidatedException) {
            return null
        }
        return encode(certificate.publicKey.encoded)
    }

    private fun sign(alias: String, data: ByteArray, reason: String, reply: FarmCallResult) {
        unavailableReason()?.let { throw it }
        val key = keyStore().getKey(alias, null) as? PrivateKey ?: throw noKey()
        val signature = Signature.getInstance(ALGORITHM)
        try {
            signature.initSign(key)
        } catch (_: KeyPermanentlyInvalidatedException) {
            throw noKey()
        }
        signing = true
        val prompt = BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    signing = false
                    val signer = result.cryptoObject?.signature
                    if (signer == null) {
                        reply.reject("native_error", "The biometric prompt returned no signature.")
                        return
                    }
                    work(reply) {
                        signer.update(data)
                        encode(signer.sign())
                    }
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    signing = false
                    val (code, message) = promptError(errorCode, errString)
                    reply.reject(code, message)
                }

                // A biometric that did not match keeps the prompt open for another try.
                override fun onAuthenticationFailed() = Unit
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(activity.applicationInfo.loadLabel(activity.packageManager))
            .setSubtitle(reason)
            .setNegativeButtonText(activity.getString(android.R.string.cancel))
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .build()
        try {
            prompt.authenticate(info, BiometricPrompt.CryptoObject(signature))
        } catch (error: Exception) {
            signing = false
            throw error
        }
    }

    /** Why no strong biometric can be used now, or null when one can. */
    private fun unavailableReason(): FarmCallException? =
        when (BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG)) {
            BiometricManager.BIOMETRIC_SUCCESS, BiometricManager.BIOMETRIC_STATUS_UNKNOWN -> null
            else -> FarmCallException(
                "unavailable",
                "No fingerprint or other strong biometric is set up or available on this device.",
            )
        }

    private fun promptError(code: Int, message: CharSequence): Pair<String, String> = when (code) {
        BiometricPrompt.ERROR_USER_CANCELED,
        BiometricPrompt.ERROR_NEGATIVE_BUTTON,
        BiometricPrompt.ERROR_CANCELED,
        BiometricPrompt.ERROR_TIMEOUT,
        -> "canceled" to "The biometric prompt was canceled: $message"
        BiometricPrompt.ERROR_LOCKOUT,
        BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
        -> "locked_out" to "Biometrics are locked after too many attempts: $message"
        BiometricPrompt.ERROR_NO_BIOMETRICS,
        BiometricPrompt.ERROR_HW_NOT_PRESENT,
        BiometricPrompt.ERROR_HW_UNAVAILABLE,
        BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL,
        BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED,
        -> "unavailable" to "Biometrics are not available: $message"
        else -> "native_error" to "The biometric prompt failed ($code): $message"
    }

    /** Runs [block] on the worker and answers with its value, or its error's code. */
    private fun work(result: FarmCallResult, block: () -> Any?) {
        worker.execute {
            try {
                result.resolve(block())
            } catch (error: FarmCallException) {
                result.reject(error.code, error.message ?: error.code)
            } catch (_: KeyPermanentlyInvalidatedException) {
                result.reject("no_key", NO_KEY)
            } catch (error: Exception) {
                // The exception's class only: Keystore messages never carry key material, but
                // nothing here should rely on that.
                result.reject("native_error", "DeviceKey failed: ${error.javaClass.simpleName}.")
            }
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun invalid(message: String) = FarmCallException("invalid_args", message)

    private fun noKey() = FarmCallException("no_key", NO_KEY)

    companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALGORITHM = "SHA256withECDSA"
        private const val MAX_DATA_BYTES = 65_536
        private const val MAX_REASON_LENGTH = 200
        private const val NO_KEY =
            "There is no key with that name, or the enrolled biometrics changed since it was made. Make a new one with DeviceKey.create."
        private val NAME = Regex("^[A-Za-z0-9._-]{1,64}$")

        /** Keystore work stays off the main thread, one call at a time, for every activity. */
        private val worker = Executors.newSingleThreadExecutor()
        private val BASE64URL = Regex("^[A-Za-z0-9_-]*$")

        /** Unpadded base64url. */
        fun encode(bytes: ByteArray): String =
            Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)

        /** base64url, with or without `=` padding; null for anything else. */
        fun decode(text: String): ByteArray? {
            val body = text.trimEnd('=')
            val padding = text.length - body.length
            if (padding > 2 || (padding > 0 && text.length % 4 != 0) || body.length % 4 == 1) return null
            if (!BASE64URL.matches(body)) return null
            return try {
                Base64.decode(body, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}
