import AuthenticationServices
import SwiftUI

/// Apple's own Sign in with Apple button, black in light mode and white in dark, the
/// height of the other ways in. A tap opens Apple's sheet with a nonce bound to this
/// server, then signs in with what it returns (`SignInFlow.signInWithApple`). Closing
/// the sheet is quiet.
struct AppleSignInButton: View {
    @Environment(SignInFlow.self) private var flow
    @Environment(\.colorScheme) private var scheme
    var label: SignInWithAppleButton.Label = .signIn
    /// Another way in is running: the button waits.
    var disabled = false
    var onBusy: (Bool) -> Void = { _ in }
    var onOutcome: (SignInOutcome) -> Void
    var onError: (String) -> Void

    @State private var nonce = ""
    @State private var busy = false

    var body: some View {
        SignInWithAppleButton(label, onRequest: prepare, onCompletion: finish)
            .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
            // The style is read once; a new scheme draws a new button.
            .id(scheme)
            .frame(height: 50)
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous))
            .overlay {
                if busy {
                    RoundedRectangle(cornerRadius: Theme.Radius.control, style: .continuous)
                        .fill(scheme == .dark ? Color.white : Color.black)
                        .overlay { ProgressView().controlSize(.small).tint(scheme == .dark ? .black : .white) }
                }
            }
            #if DEBUG
            .overlay {
                // The demo answers on the device: Apple's sheet would leave it.
                if DemoMode.isOn {
                    Color.clear.contentShape(Rectangle()).onTapGesture { Task { await demo() } }
                }
            }
            #endif
            .disabled(disabled || busy)
            .opacity(disabled && !busy ? 0.6 : 1)
    }

    private func prepare(_ request: ASAuthorizationAppleIDRequest) {
        nonce = SignInFlow.appleNonce()
        request.requestedScopes = [.fullName, .email]
        request.nonce = flow.appleRequestNonce(nonce)
    }

    private func finish(_ result: Result<ASAuthorization, Error>) {
        switch result {
        case let .success(authorization):
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
                  let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) })
            else {
                Haptics.error()
                onError("Sign in with Apple didn't finish. Try again.")
                return
            }
            let name = credential.fullName.map { PersonNameComponentsFormatter().string(from: $0) }
            Task { await signIn(token: token, code: code, name: name?.isEmpty == false ? name : nil) }
        case let .failure(error):
            if let auth = error as? ASAuthorizationError, auth.code == .canceled { return }
            Haptics.error()
            onError("Sign in with Apple didn't finish. Try again.")
        }
    }

    private func signIn(token: String, code: String, name: String?) async {
        guard !busy else { return }
        busy = true
        onBusy(true)
        defer {
            busy = false
            onBusy(false)
        }
        do {
            let outcome = try await flow.signInWithApple(identityToken: token, authorizationCode: code, nonce: nonce, name: name)
            onOutcome(outcome)
        } catch {
            Haptics.error()
            onError(error.userMessage)
        }
    }

    #if DEBUG
    private func demo() async {
        nonce = SignInFlow.appleNonce()
        await signIn(token: "demo-apple-identity", code: "demo-apple-code", name: nil)
    }
    #endif
}
