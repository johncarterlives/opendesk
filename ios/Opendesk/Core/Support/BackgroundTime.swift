import UIKit

/// Asks iOS for time to finish work the app started in the foreground, so a request the
/// server has already acted on (a refresh that rotated the session) gets its answer stored
/// instead of being cut off when the app goes to the background.
enum BackgroundTime {
    static func run<T: Sendable>(_ name: String, _ work: @Sendable () async throws -> T) async throws -> T {
        let grant = await Grant.begin(name)
        defer { Task { @MainActor in grant.end() } }
        return try await work()
    }

    @MainActor
    private final class Grant {
        private var id: UIBackgroundTaskIdentifier = .invalid

        static func begin(_ name: String) -> Grant {
            let grant = Grant()
            grant.id = UIApplication.shared.beginBackgroundTask(withName: name) { grant.end() }
            return grant
        }

        func end() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
    }
}
