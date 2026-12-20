import Foundation
import Security
import UIKit

/// Generic-password Keychain items for this app: the signed-in accounts and
/// their refresh tokens (one item per account), and App Attest key ids (one per
/// server). Readable after first unlock (push wakes and background refresh) and
/// never synced or backed up to another device.
enum KeychainStore {
    private static let service = "sh.opendesk.app"

    /// Stores `value`; false when the Keychain refused it.
    @discardableResult
    static func set(_ value: String, for account: String) -> Bool {
        #if DEBUG
        if DemoMode.isOn {
            DemoMode.setKeychainValue(value, for: account)
            return true
        }
        #endif
        let data = Data(value.utf8)
        let query = baseQuery(account)
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        guard status == errSecItemNotFound else { return status == errSecSuccess }
        var insert = query
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(insert as CFDictionary, nil) == errSecSuccess
    }

    /// The Keychain is closed until the first unlock after a restart; a launch in the
    /// background before it reads nothing.
    struct Locked: Error {}

    /// The item's value, or nil when there is none. Throws `Locked` while the Keychain is closed.
    static func read(_ account: String) throws -> String? {
        #if DEBUG
        if DemoMode.isOn { return DemoMode.keychainValue(account) }
        #endif
        var query = baseQuery(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecInteractionNotAllowed { throw Locked() }
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func get(_ account: String) -> String? {
        (try? read(account)) ?? nil
    }

    /// Returns once the Keychain can be read: at once, or at the first unlock after a restart.
    @MainActor
    static func waitUntilOpen() async {
        let opened = NotificationCenter.default.notifications(named: UIApplication.protectedDataDidBecomeAvailableNotification)
        if (try? read("keychain.probe")) != nil { return }
        for await _ in opened { return }
    }

    static func remove(_ account: String) {
        #if DEBUG
        if DemoMode.isOn { return DemoMode.setKeychainValue(nil, for: account) }
        #endif
        SecItemDelete(baseQuery(account) as CFDictionary)
    }

    private static func baseQuery(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}
