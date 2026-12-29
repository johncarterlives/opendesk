import SwiftUI

/// The providers that sign this person in (Apple, Google and the rest), each with
/// the address it gave and a way to unlink it.
struct AccountIdentitiesSection: View {
    @Environment(AppEnvironment.self) private var env
    @Environment(AccountStore.self) private var store
    @State private var confirm: AccountConfirm?

    var body: some View {
        AccountSection(title: "Linked sign-ins", footer: "Providers that sign you in to this account.") {
            if !store.identitiesLoaded {
                SkeletonRows(count: 1)
            } else if store.identities.isEmpty {
                AccountRow(symbol: "link", tone: .gray, title: "No linked sign-ins", subtitle: store.identitiesError ?? "Sign in with a provider such as Apple or Google to link it here.")
            } else {
                ForEach(Array(store.identities.enumerated()), id: \.element.id) { index, identity in
                    if index > 0 { AccountDivider() }
                    row(identity)
                }
            }
        }
        .task { if !store.identitiesLoaded { await store.loadIdentities() } }
        .accountConfirm($confirm)
    }

    private func row(_ identity: LinkedSignIn) -> some View {
        HStack(spacing: 12) {
            ProviderGlyph(id: identity.provider)
                .foregroundStyle(Theme.fg)
                .frame(width: 30, height: 30)
                .background(Theme.active, in: RoundedRectangle(cornerRadius: 30 * 0.28, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 30 * 0.28, style: .continuous).strokeBorder(Theme.line, lineWidth: 0.5))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(identity.providerName)
                    .font(ODFont.sans(15.5))
                    .foregroundStyle(Theme.fg)
                Text(detail(identity))
                    .font(ODFont.footnote)
                    .foregroundStyle(Theme.fg3)
                    .lineLimit(2)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 8)
            Menu {
                Button("Unlink", systemImage: "link.badge.minus", role: .destructive) {
                    confirm = AccountConfirm(
                        title: "Unlink \(identity.providerName)?",
                        message: "\(identity.providerName) will no longer sign you in to this account.",
                        confirmTitle: "Unlink"
                    ) { await unlink(identity) }
                }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.fg3)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Actions for \(identity.providerName)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .frame(minHeight: 52)
    }

    private func detail(_ identity: LinkedSignIn) -> String {
        var parts: [String] = []
        if !identity.email.isEmpty {
            parts.append(identity.isRelayAddress ? "\(identity.email) (Hide My Email)" : identity.email)
        }
        if let created = identity.createdAt { parts.append("Linked \(Format.shortDate(created))") }
        return parts.joined(separator: " · ")
    }

    private func unlink(_ identity: LinkedSignIn) async {
        do {
            try await store.guarded {
                try await store.unlinkIdentity(identity)
                env.toasts.show("Sign-in unlinked", kind: .success)
            }
        } catch {
            env.toasts.error(error)
        }
    }
}
