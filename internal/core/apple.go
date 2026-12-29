package core

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/danielgtaylor/huma/v2"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/appattest"
	"github.com/useopendesk/opendesk/internal/config"
	"github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/httpx"
	"github.com/useopendesk/opendesk/internal/jobs"
)

// Sign in with Apple (contracts/api.md "Sign in with Apple", contracts/native.md). The web
// and desktop sign in through the OAuth flow with the Services ID; the iPhone app sends the
// identity token Apple gave it, whose audience is the app's bundle id. With the Sign in
// with Apple key, codes are redeemed for a refresh token, kept sealed so the grant can be
// revoked when the identity is unlinked or the account deleted.
const (
	appleIssuer = "https://appleid.apple.com"
	// appleNonceContext binds a native identity token to the server it was made for.
	appleNonceContext = "opendesk-apple/v1\n"
	// appleSecretTTL is the client secret's lifetime; a new one is made after appleSecretRenew.
	appleSecretTTL   = time.Hour
	appleSecretRenew = 50 * time.Minute
	// appleTokenMaxAge bounds how old a native identity token may be.
	appleTokenMaxAge = 10 * time.Minute
)

// appleOrigin serves Apple's endpoints (keys, token, revoke, authorize).
var appleOrigin = appleIssuer

// appleGrant is the refresh token a redeemed code gave, with the client it belongs to.
type appleGrant struct {
	ClientID     string `json:"c"`
	RefreshToken string `json:"t"`
}

type appleSecret struct {
	jwt string
	at  time.Time
}

type appleClient struct {
	// base is Apple's origin (a test server in tests); tokens are always issued by appleIssuer.
	base       string
	bundleIDs  []string
	servicesID string
	teamID     string
	keyID      string
	key        *ecdsa.PrivateKey
	http       *http.Client

	keysOnce sync.Once
	keys     oidc.KeySet

	mu      sync.Mutex
	secrets map[string]appleSecret
}

// newAppleClient is nil when nothing about Sign in with Apple is configured. The config
// loader has already refused a key that does not parse.
func newAppleClient(cfg *config.Config, hc *http.Client) *appleClient {
	if len(cfg.AppleBundleIDs) == 0 && cfg.AppleServicesID == "" && cfg.AppleKey == "" {
		return nil
	}
	a := &appleClient{base: appleOrigin, bundleIDs: cfg.AppleBundleIDs, servicesID: cfg.AppleServicesID,
		teamID: cfg.AppleTeamID, keyID: cfg.AppleKeyID, http: hc, secrets: map[string]appleSecret{}}
	if cfg.AppleKey != "" {
		if k, err := crypto.ParseP8("APPLE_KEY", cfg.AppleKey); err == nil {
			a.key = k
		}
	}
	return a
}

// native reports whether the iPhone app's Sign in with Apple is on.
func (a *appleClient) native() bool { return a != nil && len(a.bundleIDs) > 0 }

// canRedeem reports whether codes can be redeemed and tokens revoked (the key is set).
func (a *appleClient) canRedeem() bool {
	return a != nil && a.key != nil && a.teamID != "" && a.keyID != ""
}

func (a *appleClient) keySet() oidc.KeySet {
	a.keysOnce.Do(func() {
		if a.keys == nil {
			a.keys = oidc.NewRemoteKeySet(oidc.ClientContext(context.Background(), a.http), a.base+"/auth/keys")
		}
	})
	return a.keys
}

// appleNonce is the nonce claim a native identity token must carry for this server.
func appleNonce(apiURL, nonce string) string {
	sum := sha256.Sum256([]byte(appleNonceContext + strings.TrimRight(apiURL, "/") + "\n" + nonce))
	return hex.EncodeToString(sum[:])
}

type appleClaims struct {
	Subject        string `json:"sub"`
	Email          string `json:"email"`
	EmailVerified  any    `json:"email_verified"`
	IsPrivateEmail any    `json:"is_private_email"`
	Nonce          string `json:"nonce"`
}

// verify checks an identity token: Apple's signature (RS256, keys cached by the key set),
// issuer, expiry, an audience among audiences and the nonce. It answers the identity and
// the audience the token was for.
func (a *appleClient) verify(ctx context.Context, raw string, audiences []string, nonce string, maxAge time.Duration) (*fedIdentity, string, error) {
	v := oidc.NewVerifier(appleIssuer, a.keySet(), &oidc.Config{SkipClientIDCheck: true, SupportedSigningAlgs: []string{oidc.RS256}})
	idt, err := v.Verify(ctx, raw)
	if err != nil {
		return nil, "", fmt.Errorf("verify identity token: %w", err)
	}
	aud := ""
	for _, x := range idt.Audience {
		if slices.Contains(audiences, x) {
			aud = x
			break
		}
	}
	if aud == "" {
		return nil, "", errors.New("identity token for another client")
	}
	if maxAge > 0 && (idt.IssuedAt.IsZero() || time.Since(idt.IssuedAt) > maxAge || time.Until(idt.IssuedAt) > time.Minute) {
		return nil, "", errors.New("identity token too old")
	}
	var c appleClaims
	if err := idt.Claims(&c); err != nil {
		return nil, "", err
	}
	if nonce == "" || !constantTimeEq(c.Nonce, nonce) {
		return nil, "", errors.New("identity token nonce mismatch")
	}
	if c.Subject == "" {
		return nil, "", errors.New("identity token without subject")
	}
	// Apple verifies every address it gives, a private relay address included.
	email := normEmail(c.Email)
	return &fedIdentity{Provider: "apple", Issuer: appleIssuer, Subject: c.Subject, Email: email,
		EmailVerified: email != "" && (truthy(c.EmailVerified) || truthy(c.IsPrivateEmail))}, aud, nil
}

// redeemedSubject is the subject of the identity token a code redemption answered for
// audience: Apple's signature, issuer, expiry and audience checked like any identity token.
func (a *appleClient) redeemedSubject(ctx context.Context, raw, audience string) (string, error) {
	if raw == "" {
		return "", errors.New("no id_token in token response")
	}
	v := oidc.NewVerifier(appleIssuer, a.keySet(), &oidc.Config{ClientID: audience, SupportedSigningAlgs: []string{oidc.RS256}})
	idt, err := v.Verify(ctx, raw)
	if err != nil {
		return "", fmt.Errorf("verify redeemed identity token: %w", err)
	}
	if idt.Subject == "" {
		return "", errors.New("redeemed identity token without subject")
	}
	return idt.Subject, nil
}

// clientSecret is the ES256 JWT Apple takes as client_secret for clientID, made once per
// appleSecretRenew and kept in memory only.
func (a *appleClient) clientSecret(clientID string) (string, error) {
	if !a.canRedeem() {
		return "", errors.New("sign in with apple key not configured")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if s, ok := a.secrets[clientID]; ok && time.Since(s.at) < appleSecretRenew {
		return s.jwt, nil
	}
	now := time.Now()
	tok := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"iss": a.teamID, "iat": now.Unix(),
		"exp": now.Add(appleSecretTTL).Unix(), "aud": appleIssuer, "sub": clientID})
	tok.Header["kid"] = a.keyID
	signed, err := tok.SignedString(a.key)
	if err != nil {
		return "", fmt.Errorf("sign client secret: %w", err)
	}
	a.secrets[clientID] = appleSecret{jwt: signed, at: now}
	return signed, nil
}

// post sends a form to one of Apple's endpoints and decodes the JSON answer. An error
// carries the status and Apple's error code, never the form.
func (a *appleClient) post(ctx context.Context, path string, form url.Values, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.base+path, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(body, &e)
		return &appleError{Status: resp.StatusCode, Code: e.Error}
	}
	if out == nil || len(body) == 0 {
		return nil
	}
	return json.Unmarshal(body, out)
}

// appleError is a refusal from Apple: its status and error code.
type appleError struct {
	Status int
	Code   string
}

func (e *appleError) Error() string {
	return fmt.Sprintf("apple: status %d %s", e.Status, e.Code)
}

type appleTokens struct {
	RefreshToken string `json:"refresh_token"`
	IDToken      string `json:"id_token"`
}

// redeem trades an authorization code for Apple's tokens. redirectURI is the web flow's
// callback; the iPhone app's codes have none.
func (a *appleClient) redeem(ctx context.Context, clientID, code, redirectURI string) (*appleTokens, error) {
	secret, err := a.clientSecret(clientID)
	if err != nil {
		return nil, err
	}
	form := url.Values{"client_id": {clientID}, "client_secret": {secret}, "code": {code}, "grant_type": {"authorization_code"}}
	if redirectURI != "" {
		form.Set("redirect_uri", redirectURI)
	}
	var t appleTokens
	if err := a.post(ctx, "/auth/token", form, &t); err != nil {
		return nil, fmt.Errorf("redeem code: %w", err)
	}
	return &t, nil
}

// revoke ends a grant at Apple. A token Apple no longer knows is already revoked.
func (a *appleClient) revoke(ctx context.Context, g appleGrant) error {
	secret, err := a.clientSecret(g.ClientID)
	if err != nil {
		return err
	}
	err = a.post(ctx, "/auth/revoke", url.Values{"client_id": {g.ClientID}, "client_secret": {secret},
		"token": {g.RefreshToken}, "token_type_hint": {"refresh_token"}}, nil)
	var ae *appleError
	if errors.As(err, &ae) && ae.Status == http.StatusBadRequest && ae.Code == "invalid_grant" {
		return nil
	}
	return err
}

// webIdentity finishes the web flow: redeems the code with the Services ID and verifies
// the identity token that comes back against the nonce the flow started with.
func (a *appleClient) webIdentity(ctx context.Context, code, nonce, redirectURI string) (*fedIdentity, error) {
	t, err := a.redeem(ctx, a.servicesID, code, redirectURI)
	if err != nil {
		return nil, err
	}
	if t.IDToken == "" {
		return nil, errors.New("no id_token in token response")
	}
	id, _, err := a.verify(ctx, t.IDToken, []string{a.servicesID}, nonce, 0)
	if err != nil {
		return nil, err
	}
	if t.RefreshToken != "" {
		id.Grant = &appleGrant{ClientID: a.servicesID, RefreshToken: t.RefreshToken}
	}
	return id, nil
}

// appleFormName is the name in the user member Apple posts on the first authorization.
func appleFormName(raw string) string {
	if raw == "" || len(raw) > 4096 {
		return ""
	}
	var u struct {
		Name struct {
			FirstName string `json:"firstName"`
			LastName  string `json:"lastName"`
		} `json:"name"`
	}
	if json.Unmarshal([]byte(raw), &u) != nil {
		return ""
	}
	name := strings.TrimSpace(u.Name.FirstName + " " + u.Name.LastName)
	if len(name) > 200 {
		return ""
	}
	return name
}

// sealGrant and openGrant carry a grant through a link token (one_time_tokens.data).
func (s *svc) sealGrant(g *appleGrant) (string, error) {
	b, err := json.Marshal(g)
	if err != nil {
		return "", err
	}
	sealed, err := s.d.Box.Seal(b)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (s *svc) openGrant(v string) *appleGrant {
	if v == "" {
		return nil
	}
	sealed, err := base64.RawURLEncoding.DecodeString(v)
	if err != nil {
		return nil
	}
	b, err := s.d.Box.Open(sealed)
	if err != nil {
		return nil
	}
	var g appleGrant
	if json.Unmarshal(b, &g) != nil || g.ClientID == "" || g.RefreshToken == "" {
		return nil
	}
	return &g
}

func errAppleToken() *httpx.Error {
	return httpx.E(400, "invalid_apple_token", "Sign in with Apple could not be verified. Try again.")
}

// appleNativeBody is what the iPhone app sends after Apple's sheet.
type appleNativeBody struct {
	IdentityToken     string          `json:"identity_token" maxLength:"8192" doc:"ASAuthorizationAppleIDCredential.identityToken, UTF-8"`
	AuthorizationCode string          `json:"authorization_code,omitempty" maxLength:"2048" doc:"ASAuthorizationAppleIDCredential.authorizationCode; required when the server holds the Sign in with Apple key"`
	Nonce             string          `json:"nonce" pattern:"^[A-Za-z0-9._~-]{32,128}$" doc:"The raw nonce; the request to Apple carried hex(SHA256(\"opendesk-apple/v1\\n\" + API_URL + \"\\n\" + nonce))"`
	Name              string          `json:"name,omitempty" maxLength:"200" doc:"The name Apple gave the app on the first authorization"`
	AppAttest         *appAttestProof `json:"app_attest,omitempty" doc:"Native requests: an App Attest proof (action login) in place of turnstile_token"`
	RedirectTo        string          `json:"redirect_to,omitempty" maxLength:"1000"`
}

func (s *svc) registerApple(api huma.API) {
	register(s, api, huma.Operation{OperationID: "auth-apple-native", Method: http.MethodPost, Path: "/v1/auth/apple/native",
		Summary: "Sign in with Apple from the iPhone app", Tags: []string{"Auth"}, Security: []map[string][]string{}},
		func(ctx context.Context, in *struct{ Body appleNativeBody }) (*authOut, error) {
			return s.handleAppleNative(ctx, &in.Body)
		})
}

func (s *svc) handleAppleNative(ctx context.Context, in *appleNativeBody) (*authOut, error) {
	a := s.oauth.apple
	if !a.native() {
		return nil, httpx.E(404, "apple_off", "Sign in with Apple is not set up on this server.")
	}
	ri := requestInfo(ctx)
	if err := s.limitShared(ctx, "login:ip:"+ri.IP, loginPerIP, loginWindow); err != nil {
		return nil, err
	}
	if err := s.humanCheck(ctx, ri, appattest.ActionLogin, "", in.AppAttest); err != nil {
		return nil, httpx.Wrap(err)
	}
	if a.canRedeem() && in.AuthorizationCode == "" {
		return nil, errAppleToken()
	}
	// A nonce works once: the token it names cannot be presented again.
	if !s.d.Limiter.Shared(ctx, "apple:nonce:"+in.Nonce, 1, appleTokenMaxAge+5*time.Minute) {
		return nil, errAppleToken()
	}
	id, aud, err := a.verify(ctx, in.IdentityToken, a.bundleIDs, appleNonce(s.d.Cfg.APIURL, in.Nonce), appleTokenMaxAge)
	if err != nil {
		s.d.Log.Info("apple sign-in refused", "reason", err.Error(), "ip", ri.IP)
		return nil, errAppleToken()
	}
	if a.canRedeem() {
		t, err := a.redeem(ctx, aud, in.AuthorizationCode, "")
		if err != nil {
			s.d.Log.Warn("apple sign-in refused", "reason", err.Error(), "ip", ri.IP)
			return nil, errAppleToken()
		}
		// The code is the same Apple account's as the identity token: its grant is kept on that identity.
		sub, err := a.redeemedSubject(ctx, t.IDToken, aud)
		if err == nil && !constantTimeEq(sub, id.Subject) {
			err = errors.New("authorization code of another account")
		}
		if err != nil {
			s.d.Log.Warn("apple sign-in refused", "reason", err.Error(), "ip", ri.IP)
			s.dropGrant(ctx, &appleGrant{ClientID: aud, RefreshToken: t.RefreshToken})
			return nil, errAppleToken()
		}
		if t.RefreshToken != "" {
			id.Grant = &appleGrant{ClientID: aud, RefreshToken: t.RefreshToken}
		}
	}
	id.Name = strings.TrimSpace(in.Name)
	code, errCode := s.resolveIdentity(ctx, id, safeRedirectPath(s.d.Cfg.AppURL, in.RedirectTo), "", ri)
	switch errCode {
	case "":
	case "email_unverified":
		return nil, httpx.E(422, "email_unverified", "Apple did not share an email address for this account.")
	case "signup_disabled":
		return nil, httpx.E(403, "signup_disabled", "Sign up is by invitation only on this instance.")
	default:
		return nil, httpx.Wrap(errors.New("apple sign-in: " + errCode))
	}
	o, err := consumeOneTime(ctx, s.d.DB.Pool, ottOAuthLogin, code)
	if err != nil {
		return nil, httpx.Wrap(err)
	}
	return s.finishLoginCode(ctx, o, ri)
}

// dropGrant enqueues the revocation of a grant that no identity keeps (a sign-in that
// ends without an account), so Apple does not list the app as connected.
func (s *svc) dropGrant(ctx context.Context, g *appleGrant) {
	if g == nil || g.RefreshToken == "" {
		return
	}
	sealed, err := s.d.Box.Seal([]byte(g.RefreshToken))
	if err == nil {
		_, err = s.d.Jobs.Insert(ctx, jobs.AppleRevokeArgs{ClientID: g.ClientID, Token: sealed}, &river.InsertOpts{MaxAttempts: 12})
	}
	if err != nil {
		s.d.Log.Error("apple grant revocation not queued", "err", err)
	}
}

// revokeAppleGrants enqueues the revocation of the user's Apple grants (one identity, or
// all with uuid.Nil) in tx, before the rows go.
func (s *svc) revokeAppleGrants(ctx context.Context, tx pgx.Tx, uid, identityID uuid.UUID) error {
	rows, err := tx.Query(ctx, `SELECT token_client_id, refresh_token_enc FROM identities
		WHERE user_id = $1 AND ($2 = '00000000-0000-0000-0000-000000000000'::uuid OR id = $2) AND refresh_token_enc IS NOT NULL`, uid, identityID)
	if err != nil {
		return err
	}
	grants, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (jobs.AppleRevokeArgs, error) {
		var a jobs.AppleRevokeArgs
		err := r.Scan(&a.ClientID, &a.Token)
		return a, err
	})
	if err != nil {
		return err
	}
	for _, g := range grants {
		if _, err := s.d.Jobs.InsertTx(ctx, tx, g, &river.InsertOpts{MaxAttempts: 12}); err != nil {
			return err
		}
	}
	return nil
}

type appleRevokeWorker struct {
	river.WorkerDefaults[jobs.AppleRevokeArgs]
	s *svc
}

func (w *appleRevokeWorker) Timeout(*river.Job[jobs.AppleRevokeArgs]) time.Duration {
	return time.Minute
}

func (w *appleRevokeWorker) Work(ctx context.Context, job *river.Job[jobs.AppleRevokeArgs]) error {
	a := w.s.oauth.apple
	if !a.canRedeem() {
		w.s.d.Log.Warn("apple grant not revoked: the Sign in with Apple key is not configured")
		return nil
	}
	token, err := w.s.d.Box.Open(job.Args.Token)
	if err != nil {
		return river.JobCancel(errors.New("apple revoke: token does not open"))
	}
	if err := a.revoke(ctx, appleGrant{ClientID: job.Args.ClientID, RefreshToken: string(token)}); err != nil {
		var ae *appleError
		if errors.As(err, &ae) && ae.Status == http.StatusBadRequest && ae.Code == "invalid_client" {
			return river.JobCancel(err)
		}
		return err
	}
	return nil
}
