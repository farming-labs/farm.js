import Foundation
import LocalAuthentication
import Security
import WebKit

/// `native.DeviceKey` from `@farm.js/core/native`: P-256 keys in the Secure Enclave that sign only
/// after Face ID or Touch ID, for a passkey-style sign-in from web screens. The shell includes it
/// only when the app declares `mobile.permissions.biometrics`, whose sentence is the Face ID
/// usage string.
///
/// The private key is made inside the Secure Enclave and never leaves it. Each use needs the
/// biometrics enrolled when the key was made (`.biometryCurrentSet`), and the key is readable only
/// while the device is unlocked and never restored to another device
/// (`WhenUnlockedThisDeviceOnly`). Keys are tagged `<bundle id>.farm.devicekey.<name>`, so apps
/// never share one. Nothing here logs a key, the data, or a signature, and the bridge logs these
/// calls without their values.
///
/// The iOS Simulator makes Secure Enclave keys but refuses one bound to Face ID
/// (errSecAuthFailed), so a Simulator build binds the key to the app only and `sign` asks for
/// Face ID itself. Device builds never compile that path.
@MainActor
final class DeviceKeyPlugin: FarmAsyncPlugin {
    let name = "DeviceKey"
    let logsValues = false

    private let prefix: String
    /// True while `sign` waits for Face ID or Touch ID; the system shows one prompt at a time.
    private var signing = false

    init(bundleIdentifier: String? = Bundle.main.bundleIdentifier) {
        prefix = "\(bundleIdentifier ?? "app").farm.devicekey."
    }

    func callAsync(
        method: String,
        args: Any?,
        webView: WKWebView,
        reply: @escaping @Sendable (FarmCallReply) -> Void
    ) throws {
        guard let args = args as? [Any] else {
            throw DeviceKeyPlugin.invalid("DeviceKey.\(method) takes its arguments as an array.")
        }
        // Every argument is checked here, on the main thread, before any key is touched.
        switch method {
        case "status":
            try DeviceKeyPlugin.expect(method, args, count: 0)
            reply(.value(DeviceKeyPlugin.status()))
        case "create":
            try DeviceKeyPlugin.expect(method, args, count: 1)
            let tag = try keyTag(method, args[0])
            DeviceKeyPlugin.queue.async { reply(DeviceKeyPlugin.create(tag)) }
        case "publicKey":
            try DeviceKeyPlugin.expect(method, args, count: 1)
            let tag = try keyTag(method, args[0])
            DeviceKeyPlugin.queue.async { reply(DeviceKeyPlugin.publicKey(tag)) }
        case "sign":
            try DeviceKeyPlugin.expect(method, args, count: 3)
            let tag = try keyTag(method, args[0])
            let data = try DeviceKeyPlugin.data(args[1])
            let reason = try DeviceKeyPlugin.reason(args[2])
            guard !signing else {
                throw FarmCallError(
                    code: "canceled",
                    message: "DeviceKey.sign is already waiting for Face ID or Touch ID, so this call was canceled."
                )
            }
            signing = true
            let finish: @Sendable (FarmCallReply) -> Void = { [weak self] result in
                Task { @MainActor in
                    self?.signing = false
                    reply(result)
                }
            }
            DeviceKeyPlugin.queue.async { DeviceKeyPlugin.sign(tag, data, reason, finish) }
        case "remove":
            try DeviceKeyPlugin.expect(method, args, count: 1)
            let tag = try keyTag(method, args[0])
            DeviceKeyPlugin.queue.async { reply(DeviceKeyPlugin.remove(tag)) }
        default:
            throw FarmCallError(code: "unknown_method", message: "DeviceKey has no method \"\(method)\".")
        }
    }

    // MARK: Arguments

    /// At most 64 KiB to sign: a challenge, not a file.
    static let maxDataBytes = 65_536
    static let maxReasonLength = 200

    private static func invalid(_ message: String) -> FarmCallError {
        FarmCallError(code: "invalid_args", message: message)
    }

    private static func expect(_ method: String, _ args: [Any], count: Int) throws {
        guard args.count == count else {
            throw invalid(
                "DeviceKey.\(method) takes \(count) argument\(count == 1 ? "" : "s"), got \(args.count)."
            )
        }
    }

    /// The keychain tag of key `name`: 1 to 64 ASCII letters, digits, `.`, `-` or `_`.
    private func keyTag(_ method: String, _ value: Any) throws -> Data {
        guard let name = value as? String, DeviceKeyPlugin.isName(name) else {
            throw DeviceKeyPlugin.invalid(
                "DeviceKey.\(method) argument 1 (name) must be 1 to 64 letters, digits, dots, dashes or underscores."
            )
        }
        return Data((prefix + name).utf8)
    }

    nonisolated static func isName(_ name: String) -> Bool {
        (1...64).contains(name.utf8.count) && name.utf8.allSatisfy { byte in
            (0x30...0x39).contains(byte) || (0x41...0x5A).contains(byte)
                || (0x61...0x7A).contains(byte) || byte == 0x2E || byte == 0x2D || byte == 0x5F
        }
    }

    /// The bytes to sign. The message never repeats the value.
    private static func data(_ value: Any) throws -> Data {
        guard let text = value as? String, let data = base64url(decoding: text),
              !data.isEmpty, data.count <= maxDataBytes
        else {
            throw invalid("DeviceKey.sign argument 2 (data) must be 1 byte to 64 KiB, as base64url.")
        }
        return data
    }

    private static func reason(_ value: Any) throws -> String {
        guard let reason = value as? String,
              !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              reason.count <= maxReasonLength
        else {
            throw invalid(
                "DeviceKey.sign argument 3 (reason) must be 1 to 200 characters that say why, such as \"Sign in to Notes.\""
            )
        }
        return reason
    }

    /// base64url, with or without `=` padding; nil for anything else.
    nonisolated static func base64url(decoding text: String) -> Data? {
        var body = Substring(text)
        while body.hasSuffix("=") { body = body.dropLast() }
        let padding = text.count - body.count
        guard padding <= 2, padding == 0 || text.count % 4 == 0, body.count % 4 != 1,
              body.utf8.allSatisfy({ byte in
                  (0x30...0x39).contains(byte) || (0x41...0x5A).contains(byte)
                      || (0x61...0x7A).contains(byte) || byte == 0x2D || byte == 0x5F
              })
        else { return nil }
        var standard = body.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        standard += String(repeating: "=", count: (4 - standard.count % 4) % 4)
        return Data(base64Encoded: standard)
    }

    /// Unpadded base64url.
    nonisolated static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: Keys

    /// Keychain work and the biometric prompt stay off the main thread.
    nonisolated private static let queue = DispatchQueue(
        label: "dev.farmjs.mobile.shell.DeviceKey",
        qos: .userInitiated
    )

    /// DER SubjectPublicKeyInfo for a P-256 key, up to its 65-byte point:
    /// SEQUENCE { SEQUENCE { id-ecPublicKey, prime256v1 }, BIT STRING }.
    nonisolated private static let publicKeyHeader = Data([
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01,
        0x06, 0x08, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
    ])

    /// The key's label records the enrollment it was made for, so a changed one reads as no key.
    nonisolated private static let statePrefix = "farm-devicekey-state:"

    /// What each use of the key needs: the enrolled biometrics, in the Secure Enclave.
    nonisolated private static var keyAccess: SecAccessControlCreateFlags {
        #if targetEnvironment(simulator)
        // The Simulator refuses a Secure Enclave key bound to biometrics; `sign` asks for Face ID.
        [.privateKeyUsage]
        #else
        [.privateKeyUsage, .biometryCurrentSet]
        #endif
    }

    /// Face ID, Touch ID or Optic ID on this device, and whether it can be used now. A lockout
    /// still counts as enrolled.
    nonisolated static func status() -> [String: Any] {
        let context = LAContext()
        var error: NSError?
        let ready = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        // biometryType is set once canEvaluatePolicy ran, also when it fails for want of enrollment.
        let biometry = kind(context.biometryType)
        let lockedOut = error?.domain == LAErrorDomain && error?.code == LAError.Code.biometryLockout.rawValue
        return ["biometry": biometry, "enrolled": biometry != "none" && (ready || lockedOut)]
    }

    nonisolated private static func kind(_ type: LABiometryType) -> String {
        switch type {
        case .faceID: return "faceID"
        case .touchID: return "touchID"
        case .none: return "none"
        default:
            if #available(iOS 17.0, *), type == .opticID { return "opticID" }
            return "biometric"
        }
    }

    nonisolated private static func query(_ tag: Data) -> [String: Any] {
        [
            kSecClass as String: kSecClassKey,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrApplicationTag as String: tag,
        ]
    }

    /// A new key for `tag` in place of any old one, as its public key.
    nonisolated static func create(_ tag: Data) -> FarmCallReply {
        let context = LAContext()
        var error: NSError?
        // A key bound to the enrolled biometrics needs some to be enrolled.
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return .failure(failure(error))
        }
        var cfError: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            keyAccess,
            &cfError
        ) else {
            return .failure(keychainError("make the key's access control", cfError?.takeRetainedValue()))
        }
        SecItemDelete(query(tag) as CFDictionary)
        var key: [String: Any] = [
            kSecAttrIsPermanent as String: true,
            kSecAttrApplicationTag as String: tag,
            kSecAttrAccessControl as String: access,
        ]
        if let state = context.evaluatedPolicyDomainState {
            key[kSecAttrLabel as String] = statePrefix + state.base64EncodedString()
        }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: key,
        ]
        guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &cfError) else {
            return .failure(keychainError("make the key in the Secure Enclave", cfError?.takeRetainedValue()))
        }
        guard let publicKey = publicKeyInfo(privateKey) else {
            SecItemDelete(query(tag) as CFDictionary)
            return .failure(FarmCallError(code: "native_error", message: "The new key has no P-256 public key."))
        }
        return .value(publicKey)
    }

    /// The public key of `tag`, or null when there is none or the enrolled biometrics changed.
    nonisolated static func publicKey(_ tag: Data) -> FarmCallReply {
        let found: Found
        switch find(tag, context: nil) {
        case .missing: return .value(nil)
        case .failed(let error): return .failure(error)
        case .found(let item): found = item
        }
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        if changed(found.label, context) { return .value(nil) }
        guard let publicKey = publicKeyInfo(found.key) else {
            return .failure(FarmCallError(code: "native_error", message: "The key has no P-256 public key."))
        }
        return .value(publicKey)
    }

    nonisolated static func remove(_ tag: Data) -> FarmCallReply {
        let status = SecItemDelete(query(tag) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            return .failure(keychainError("remove the key", status: status))
        }
        return .value(nil)
    }

    /// Face ID or Touch ID with `reason`, then an ECDSA P-256 SHA-256 signature over `data`, DER
    /// encoded (X9.62), as base64url.
    nonisolated static func sign(
        _ tag: Data,
        _ data: Data,
        _ reason: String,
        _ reply: @escaping @Sendable (FarmCallReply) -> Void
    ) {
        let context = LAContext()
        // The key takes biometrics only, so the prompt offers no passcode.
        context.localizedFallbackTitle = ""
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            return reply(.failure(failure(error)))
        }
        let found: Found
        switch find(tag, context: nil) {
        case .missing: return reply(.failure(noKey))
        case .failed(let error): return reply(.failure(error))
        case .found(let item): found = item
        }
        if changed(found.label, context) { return reply(.failure(noKey)) }
        let signer = Signer(context: context, tag: tag, data: data)
        #if targetEnvironment(simulator)
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { ok, error in
            reply(ok ? signer.sign() : .failure(failure(error)))
        }
        #else
        guard let access = found.access ?? SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            keyAccess,
            nil
        ) else {
            return reply(.failure(FarmCallError(code: "native_error", message: "The key has no access control.")))
        }
        context.evaluateAccessControl(access, operation: .useKeySign, localizedReason: reason) { ok, error in
            reply(ok ? signer.sign() : .failure(failure(error)))
        }
        #endif
    }

    /// The authenticated context and what to sign with it, handed to LocalAuthentication's reply.
    private final class Signer: @unchecked Sendable {
        private let context: LAContext
        private let tag: Data
        private let data: Data

        init(context: LAContext, tag: Data, data: Data) {
            self.context = context
            self.tag = tag
            self.data = data
        }

        func sign() -> FarmCallReply {
            // The context is authenticated now; never prompt a second time.
            context.interactionNotAllowed = true
            let key: SecKey
            switch DeviceKeyPlugin.find(tag, context: context) {
            case .missing: return .failure(DeviceKeyPlugin.noKey)
            case .failed(let error): return .failure(error)
            case .found(let item): key = item.key
            }
            var cfError: Unmanaged<CFError>?
            guard let signature = SecKeyCreateSignature(
                key,
                .ecdsaSignatureMessageX962SHA256,
                data as CFData,
                &cfError
            ) as Data? else {
                return .failure(DeviceKeyPlugin.signingError(cfError?.takeRetainedValue()))
            }
            return .value(DeviceKeyPlugin.base64url(signature))
        }
    }

    private struct Found {
        let key: SecKey
        let access: SecAccessControl?
        let label: String?
    }

    private enum Lookup {
        case found(Found)
        case missing
        case failed(FarmCallError)
    }

    /// The private key `tag` names. With `context`, the key signs with that context's
    /// authentication.
    nonisolated private static func find(_ tag: Data, context: LAContext?) -> Lookup {
        var search = query(tag)
        search[kSecReturnRef as String] = true
        search[kSecReturnAttributes as String] = true
        if let context { search[kSecUseAuthenticationContext as String] = context }
        var item: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        if status == errSecItemNotFound { return .missing }
        guard status == errSecSuccess, let attributes = item as? [String: Any],
              let value = attributes[kSecValueRef as String],
              CFGetTypeID(value as CFTypeRef) == SecKeyGetTypeID()
        else {
            return .failed(keychainError("read the key", status: status))
        }
        var access: SecAccessControl?
        if let control = attributes[kSecAttrAccessControl as String],
           CFGetTypeID(control as CFTypeRef) == SecAccessControlGetTypeID() {
            access = unsafeDowncast(control as CFTypeRef, to: SecAccessControl.self)
        }
        return .found(Found(
            key: unsafeDowncast(value as CFTypeRef, to: SecKey.self),
            access: access,
            label: attributes[kSecAttrLabel as String] as? String
        ))
    }

    /// True when the biometrics enrolled now are not the ones the key was made for. `context` has
    /// run canEvaluatePolicy; without biometrics to compare, the key's own access control decides.
    nonisolated private static func changed(_ label: String?, _ context: LAContext) -> Bool {
        guard let label, label.hasPrefix(statePrefix),
              let state = context.evaluatedPolicyDomainState
        else { return false }
        return label != statePrefix + state.base64EncodedString()
    }

    nonisolated private static func publicKeyInfo(_ privateKey: SecKey) -> String? {
        guard let publicKey = SecKeyCopyPublicKey(privateKey),
              let point = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
              point.count == 65, point.first == 0x04
        else { return nil }
        return base64url(publicKeyHeader + point)
    }

    // MARK: Errors

    nonisolated static let noKey = FarmCallError(
        code: "no_key",
        message: "There is no key with that name, or the enrolled Face ID or Touch ID changed since it was made. Make a new one with DeviceKey.create."
    )

    /// A LocalAuthentication error as the code web screens read.
    nonisolated private static func failure(_ error: Error?) -> FarmCallError {
        guard let error = error as NSError?, error.domain == LAErrorDomain,
              let code = LAError.Code(rawValue: error.code)
        else {
            return FarmCallError(
                code: "native_error",
                message: "Face ID or Touch ID failed: \(error?.localizedDescription ?? "unknown error")."
            )
        }
        switch code {
        case .userCancel, .appCancel, .systemCancel, .userFallback, .notInteractive, .authenticationFailed:
            return FarmCallError(code: "canceled", message: "Face ID or Touch ID was canceled or did not match.")
        case .biometryLockout:
            return FarmCallError(
                code: "locked_out",
                message: "Face ID or Touch ID is locked after too many attempts. Unlock the device with its passcode, then try again."
            )
        case .biometryNotEnrolled, .biometryNotAvailable, .passcodeNotSet:
            return FarmCallError(
                code: "unavailable",
                message: "Face ID or Touch ID is not set up or not available on this device."
            )
        default:
            return FarmCallError(code: "native_error", message: "Face ID or Touch ID failed: \(error.localizedDescription).")
        }
    }

    /// A failed signature: LocalAuthentication's reason when there is one (it may be nested), a
    /// key that is gone, or the keychain's own error.
    nonisolated static func signingError(_ error: CFError?) -> FarmCallError {
        var current = error.map { $0 as Error as NSError }
        while let nested = current {
            if nested.domain == LAErrorDomain { return failure(nested) }
            if nested.domain == NSOSStatusErrorDomain, nested.code == Int(errSecItemNotFound) { return noKey }
            if nested.domain == NSOSStatusErrorDomain, nested.code == Int(errSecUserCanceled) {
                return failure(LAError(.userCancel))
            }
            current = nested.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return keychainError("sign", error)
    }

    nonisolated private static func keychainError(_ action: String, _ error: CFError?) -> FarmCallError {
        let nsError = error.map { $0 as Error as NSError }
        return FarmCallError(
            code: "native_error",
            message: "Could not \(action): \(nsError.map { "\($0.domain) \($0.code)" } ?? "unknown error")."
        )
    }

    nonisolated private static func keychainError(_ action: String, status: OSStatus) -> FarmCallError {
        FarmCallError(code: "native_error", message: "Could not \(action): OSStatus \(status).")
    }
}
