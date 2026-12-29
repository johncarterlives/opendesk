package core

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/riverqueue/river"

	"github.com/useopendesk/opendesk/internal/config"
	"github.com/useopendesk/opendesk/internal/crypto"
	"github.com/useopendesk/opendesk/internal/jobs"
)

const (
	testBundleID   = "sh.opendesk.app"
	testServicesID = "sh.opendesk.web"
	testTeamID     = "TEAM123456"
	testKeyID      = "KEY1234567"
)

// fakeApple stands in for appleid.apple.com: its keys, token and revoke endpoints.
type fakeApple struct {
	t      *testing.T
	srv    *httptest.Server
	signer *rsa.PrivateKey
	p8     *ecdsa.PrivateKey
	p8PEM  string

	mu      sync.Mutex
	codes   map[string]string // code -> client id it redeems for
	subs    map[string]string // code -> the Apple account it is for
	idToken string            // what /auth/token answers as id_token
	revoked []url.Values
	redeems []url.Values
}

func newFakeApple(t *testing.T) *fakeApple {
	t.Helper()
	signer, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	p8, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(p8)
	f := &fakeApple{t: t, signer: signer, p8: p8, p8PEM: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})),
		codes: map[string]string{}, subs: map[string]string{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /auth/keys", func(w http.ResponseWriter, r *http.Request) {
		pub := signer.PublicKey
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "apple-test", "use": "sig", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(pub.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(pub.E)).Bytes()),
		}}})
	})
	mux.HandleFunc("POST /auth/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		f.redeems = append(f.redeems, r.PostForm)
		client, ok := f.codes[r.PostForm.Get("code")]
		sub := f.subs[r.PostForm.Get("code")]
		delete(f.codes, r.PostForm.Get("code"))
		if !ok || client != r.PostForm.Get("client_id") || !f.secretOK(r.PostForm.Get("client_secret"), client) {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		idToken := f.idToken
		if sub != "" {
			// Apple answers a code with the identity token of the account it was issued to.
			idToken = f.token(jwt.MapClaims{"aud": client, "sub": sub})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "at", "token_type": "Bearer", "expires_in": 3600,
			"refresh_token": "rt-" + r.PostForm.Get("code"), "id_token": idToken})
	})
	mux.HandleFunc("POST /auth/revoke", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		f.mu.Lock()
		defer f.mu.Unlock()
		if !f.secretOK(r.PostForm.Get("client_secret"), r.PostForm.Get("client_id")) {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":"invalid_client"}`))
			return
		}
		f.revoked = append(f.revoked, r.PostForm)
	})
	f.srv = httptest.NewServer(mux)
	prev := appleOrigin
	appleOrigin = f.srv.URL
	t.Cleanup(func() {
		appleOrigin = prev
		f.srv.Close()
	})
	return f
}

// secretOK checks a client secret the way Apple does: ES256 with the key, kid, iss = team,
// sub = client id, aud = Apple.
func (f *fakeApple) secretOK(secret, clientID string) bool {
	tok, err := jwt.Parse(secret, func(t *jwt.Token) (any, error) { return &f.p8.PublicKey, nil },
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer(testTeamID), jwt.WithSubject(clientID),
		jwt.WithAudience(appleIssuer), jwt.WithExpirationRequired())
	return err == nil && tok.Header["kid"] == testKeyID
}

// token signs an identity token; claims override the defaults.
func (f *fakeApple) token(claims jwt.MapClaims) string {
	now := time.Now()
	c := jwt.MapClaims{"iss": appleIssuer, "aud": testBundleID, "sub": "001234.apple." + crypto.RandomString(8),
		"iat": now.Unix(), "exp": now.Add(10 * time.Minute).Unix(), "email_verified": "true"}
	for k, v := range claims {
		if v == nil {
			delete(c, k)
		} else {
			c[k] = v
		}
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, c)
	tok.Header["kid"] = "apple-test"
	s, err := tok.SignedString(f.signer)
	if err != nil {
		f.t.Fatal(err)
	}
	return s
}

func (f *fakeApple) code(clientID string) string {
	return f.codeFor(clientID, "")
}

// codeFor is an authorization code of the Apple account sub, redeemed for clientID.
func (f *fakeApple) codeFor(clientID, sub string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	c := "c" + crypto.RandomString(12)
	f.codes[c] = clientID
	f.subs[c] = sub
	return c
}

func (f *fakeApple) configure(withKey bool) func(*config.Config) {
	return func(c *config.Config) {
		c.AppleBundleIDs = []string{testBundleID}
		if withKey {
			c.AppleServicesID, c.AppleTeamID, c.AppleKeyID, c.AppleKey = testServicesID, testTeamID, testKeyID, f.p8PEM
		}
	}
}

// appleSignIn is one native sign-in: a fresh nonce, a token for this server.
func (e *testEnv) appleSignIn(f *fakeApple, claims jwt.MapClaims, extra map[string]any) resp {
	nonce := crypto.RandomToken(32)
	c := jwt.MapClaims{"nonce": appleNonce(e.d.Cfg.APIURL, nonce), "sub": "001234.apple." + crypto.RandomString(8)}
	for k, v := range claims {
		c[k] = v
	}
	body := map[string]any{"identity_token": f.token(c), "authorization_code": f.codeFor(testBundleID, c["sub"].(string)), "nonce": nonce}
	for k, v := range extra {
		body[k] = v
	}
	return e.client().do("POST", "/v1/auth/apple/native", body, iosHeader...)
}

func TestAppleClientSecret(t *testing.T) {
	f := newFakeApple(t)
	a := newAppleClient(&config.Config{AppleTeamID: testTeamID, AppleKeyID: testKeyID, AppleKey: f.p8PEM}, http.DefaultClient)
	s1, err := a.clientSecret(testServicesID)
	if err != nil || !f.secretOK(s1, testServicesID) {
		t.Fatalf("secret: %v", err)
	}
	tok, _, _ := jwt.NewParser().ParseUnverified(s1, jwt.MapClaims{})
	exp, _ := tok.Claims.GetExpirationTime()
	if exp == nil || time.Until(exp.Time) > appleSecretTTL {
		t.Fatalf("exp %v", exp)
	}
	if s2, _ := a.clientSecret(testServicesID); s2 != s1 {
		t.Fatal("secret not reused")
	}
	if s3, _ := a.clientSecret(testBundleID); s3 == s1 || !f.secretOK(s3, testBundleID) {
		t.Fatal("secret shared between clients")
	}
	if (&appleClient{}).canRedeem() {
		t.Fatal("redeems without a key")
	}
}

func TestAppleVerify(t *testing.T) {
	f := newFakeApple(t)
	a := newAppleClient(&config.Config{AppleBundleIDs: []string{testBundleID}}, http.DefaultClient)
	ctx := context.Background()
	nonce := appleNonce("http://api.test", "n")
	verify := func(claims jwt.MapClaims) (*fedIdentity, error) {
		c := jwt.MapClaims{"nonce": nonce}
		for k, v := range claims {
			c[k] = v
		}
		id, _, err := a.verify(ctx, f.token(c), a.bundleIDs, nonce, appleTokenMaxAge)
		return id, err
	}
	id, err := verify(jwt.MapClaims{"email": "Abc123@PrivateRelay.AppleID.com", "email_verified": nil, "is_private_email": true})
	if err != nil || id.Issuer != appleIssuer || id.Provider != "apple" || id.Email != "abc123@privaterelay.appleid.com" || !id.EmailVerified {
		t.Fatalf("relay address: %+v %v", id, err)
	}
	if id, err := verify(jwt.MapClaims{"email": "a@example.com", "email_verified": true}); err != nil || !id.EmailVerified {
		t.Fatalf("verified bool: %+v %v", id, err)
	}
	if id, err := verify(jwt.MapClaims{"email": nil}); err != nil || id.EmailVerified {
		t.Fatalf("no email: %+v %v", id, err)
	}
	for name, c := range map[string]jwt.MapClaims{
		"another audience": {"aud": "com.example.other"},
		"another issuer":   {"iss": "https://evil.example"},
		"expired":          {"exp": time.Now().Add(-time.Minute).Unix()},
		"too old":          {"iat": time.Now().Add(-20 * time.Minute).Unix(), "exp": time.Now().Add(time.Minute).Unix()},
		"another nonce":    {"nonce": appleNonce("http://other.test", "n")},
		"no subject":       {"sub": ""},
	} {
		if _, err := verify(c); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	// Another key, and a token signed with a shared secret, are refused.
	other, _ := rsa.GenerateKey(rand.Reader, 2048)
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"iss": appleIssuer, "aud": testBundleID, "sub": "x",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(), "nonce": nonce})
	tok.Header["kid"] = "apple-test"
	forged, _ := tok.SignedString(other)
	if _, _, err := a.verify(ctx, forged, a.bundleIDs, nonce, appleTokenMaxAge); err == nil {
		t.Error("token of another key accepted")
	}
	hs := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"iss": appleIssuer, "aud": testBundleID, "sub": "x",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(), "nonce": nonce})
	hsTok, _ := hs.SignedString([]byte("secret"))
	if _, _, err := a.verify(ctx, hsTok, a.bundleIDs, nonce, appleTokenMaxAge); err == nil {
		t.Error("HS256 token accepted")
	}
}

// Native sign-in: a new account, the nonce bound to this server and spent once, the grant
// kept sealed; then the same identity signs in again.
func TestAppleNativeSignIn(t *testing.T) {
	f := newFakeApple(t)
	e := newEnv(t, f.configure(true))
	ctx := context.Background()

	cfg := e.client().do("GET", "/v1/auth/config", nil)
	native, _ := cfg.Body["native"].(map[string]any)
	if native["apple"] != true || !strings.Contains(string(cfg.Raw), `"id":"apple"`) {
		t.Fatalf("config: %s", cfg.Raw)
	}

	sub := "001234.apple." + crypto.RandomString(8)
	relay := strings.ToLower(crypto.RandomString(10)) + "@privaterelay.appleid.com"
	r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": relay, "is_private_email": "true"}, map[string]any{"name": "Ada Lovelace"})
	if r.Status != 200 || r.str("access_token") == "" || r.str("refresh_token") == "" {
		t.Fatalf("new account: %d %s", r.Status, r.Raw)
	}
	var name, client string
	var sealed []byte
	if err := e.d.DB.Pool.QueryRow(ctx, `SELECT u.name, i.token_client_id, i.refresh_token_enc FROM identities i JOIN users u ON u.id = i.user_id
		WHERE i.issuer = $1 AND i.subject = $2 AND u.email = $3 AND u.email_verified_at IS NOT NULL`, appleIssuer, sub, relay).Scan(&name, &client, &sealed); err != nil {
		t.Fatal(err)
	}
	if plain, err := e.d.Box.Open(sealed); err != nil || !strings.HasPrefix(string(plain), "rt-") || client != testBundleID || name != "Ada Lovelace" {
		t.Fatalf("stored grant: %q %q %v", client, name, err)
	}

	// Again: the same account, the newer grant; Apple gives no name this time.
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": relay}, nil); r.Status != 200 || r.str("user", "email") != relay {
		t.Fatalf("again: %d %s", r.Status, r.Raw)
	}

	// The nonce works once, and a token made for another server does not work here.
	nonce := crypto.RandomToken(32)
	tok := f.token(jwt.MapClaims{"sub": sub, "email": relay, "nonce": appleNonce(e.d.Cfg.APIURL, nonce)})
	body := map[string]any{"identity_token": tok, "authorization_code": f.codeFor(testBundleID, sub), "nonce": nonce}
	if r := e.client().do("POST", "/v1/auth/apple/native", body, iosHeader...); r.Status != 200 {
		t.Fatalf("first use: %d %s", r.Status, r.Raw)
	}
	body["authorization_code"] = f.codeFor(testBundleID, sub)
	if r := e.client().do("POST", "/v1/auth/apple/native", body, iosHeader...); r.Status != 400 || r.str("code") != "invalid_apple_token" {
		t.Fatalf("replayed nonce: %d %s", r.Status, r.Raw)
	}
	other := crypto.RandomToken(32)
	if r := e.client().do("POST", "/v1/auth/apple/native", map[string]any{
		"identity_token":     f.token(jwt.MapClaims{"sub": sub, "email": relay, "nonce": appleNonce("https://other.example", other)}),
		"authorization_code": f.codeFor(testBundleID, sub), "nonce": other}, iosHeader...); r.Status != 400 {
		t.Fatalf("token for another server: %d %s", r.Status, r.Raw)
	}
	// A code Apple does not redeem refuses the sign-in, as does a missing one.
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": relay}, map[string]any{"authorization_code": "spent"}); r.Status != 400 {
		t.Fatalf("bad code: %d %s", r.Status, r.Raw)
	}
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": relay}, map[string]any{"authorization_code": ""}); r.Status != 400 {
		t.Fatalf("no code: %d %s", r.Status, r.Raw)
	}

	// A code of another Apple account is refused, and the grant it gave is revoked.
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": relay},
		map[string]any{"authorization_code": f.codeFor(testBundleID, "001234.apple.other")}); r.Status != 400 || r.str("code") != "invalid_apple_token" {
		t.Fatalf("code of another account: %d %s", r.Status, r.Raw)
	}
	e.runAppleRevokes(t, 1)

	// Signup off: a new Apple user is refused, and the grant the sign-in gave is revoked.
	e.d.Cfg.SignupEnabled = false
	if r := e.appleSignIn(f, jwt.MapClaims{"email": uniqueEmail(t, "closed")}, nil); r.Status != 403 || r.str("code") != "signup_disabled" {
		t.Fatalf("signup off: %d %s", r.Status, r.Raw)
	}
	e.runAppleRevokes(t, 1)
	e.d.Cfg.SignupEnabled = true
	if r := e.appleSignIn(f, jwt.MapClaims{"email": nil}, nil); r.Status != 422 || r.str("code") != "email_unverified" {
		t.Fatalf("no email: %d %s", r.Status, r.Raw)
	}
	e.runAppleRevokes(t, 1)
}

// An existing password account links only after its password; TOTP asks for the code.
func TestAppleLinksPasswordAccount(t *testing.T) {
	f := newFakeApple(t)
	e := newEnv(t, f.configure(true))
	ctx := context.Background()
	_, email := e.signup("applelink")
	sub := "001234.apple." + crypto.RandomString(8)

	r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": email}, nil)
	if r.Status != 200 || r.Body["link_required"] != true || r.str("link_token") == "" || r.str("access_token") != "" {
		t.Fatalf("link required: %d %s", r.Status, r.Raw)
	}
	if n := e.count(`SELECT count(*) FROM identities WHERE subject = $1`, sub); n != 0 {
		t.Fatal("bound before the password")
	}
	if w := e.client().do("POST", "/v1/auth/oauth/link", map[string]any{"link_token": r.str("link_token"), "password": "wrong password here"}); w.Status != 401 {
		t.Fatalf("wrong password: %d %s", w.Status, w.Raw)
	}
	if _, err := e.d.DB.Pool.Exec(ctx, `UPDATE users SET totp_enabled = true WHERE email = $1`, email); err != nil {
		t.Fatal(err)
	}
	l := e.client().do("POST", "/v1/auth/oauth/link", map[string]any{"link_token": r.str("link_token"), "password": goodPassword}, iosHeader...)
	if l.Status != 200 || l.Body["mfa_required"] != true {
		t.Fatalf("link: %d %s", l.Status, l.Raw)
	}
	var client string
	var sealed []byte
	if err := e.d.DB.Pool.QueryRow(ctx, `SELECT token_client_id, refresh_token_enc FROM identities WHERE subject = $1`, sub).Scan(&client, &sealed); err != nil {
		t.Fatal(err)
	}
	if plain, err := e.d.Box.Open(sealed); err != nil || client != testBundleID || !strings.HasPrefix(string(plain), "rt-") {
		t.Fatalf("grant after link: %q %v", client, err)
	}
	if subj, _ := e.lastMail(email); !strings.Contains(subj, "sign-in method was added") {
		t.Fatalf("security mail: %q", subj)
	}
	// Linked now: Apple alone signs in, still through the second factor.
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": email}, nil); r.Status != 200 || r.Body["mfa_required"] != true {
		t.Fatalf("after link: %d %s", r.Status, r.Raw)
	}
}

// Unlinking an Apple identity, or deleting the account, revokes its grant at Apple.
func TestAppleRevocation(t *testing.T) {
	f := newFakeApple(t)
	e := newEnv(t, f.configure(true))
	ctx := context.Background()
	sub := "001234.apple." + crypto.RandomString(8)
	email := uniqueEmail(t, "applerevoke")
	r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": email}, nil)
	if r.Status != 200 {
		t.Fatalf("sign in: %d %s", r.Status, r.Raw)
	}
	u := e.client()
	u.token = r.str("access_token")

	list := u.do("GET", "/v1/me/identities", nil)
	var ids []CoreIdentity
	_ = json.Unmarshal(list.Raw, &ids)
	if list.Status != 200 || len(ids) != 1 || ids[0].Provider != "apple" || ids[0].Email != email {
		t.Fatalf("list: %d %s", list.Status, list.Raw)
	}
	// The only way in stays.
	if d := u.do("DELETE", "/v1/me/identities/"+ids[0].ID.String(), nil); d.Status != 409 || d.str("code") != "last_sign_in" {
		t.Fatalf("last sign-in: %d %s", d.Status, d.Raw)
	}
	// With another way in, it goes, and its grant is revoked.
	e.exec(`INSERT INTO identities (user_id, provider, issuer, subject, email) SELECT user_id, 'github', $2, $3, email FROM identities WHERE subject = $1`,
		sub, githubIssuer, "gh-"+sub)
	if d := u.do("DELETE", "/v1/me/identities/"+ids[0].ID.String(), nil); d.Status != 204 {
		t.Fatalf("unlink: %d %s", d.Status, d.Raw)
	}
	if subj, _ := e.lastMail(email); !strings.Contains(subj, "sign-in method was removed") {
		t.Fatalf("security mail: %q", subj)
	}
	e.runAppleRevokes(t, 1)
	if len(f.revoked) != 1 || f.revoked[0].Get("client_id") != testBundleID || !strings.HasPrefix(f.revoked[0].Get("token"), "rt-") ||
		f.revoked[0].Get("token_type_hint") != "refresh_token" {
		t.Fatalf("revoked: %v", f.revoked)
	}

	// Signing in with Apple again links a new identity; deleting the account revokes it too.
	r = e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": email}, nil)
	if r.Status != 200 || r.str("access_token") == "" {
		t.Fatalf("again: %d %s", r.Status, r.Raw)
	}
	u.token = r.str("access_token")
	if d := u.do("DELETE", "/v1/me", map[string]any{}); d.Status != 204 {
		t.Fatalf("delete account: %d %s", d.Status, d.Raw)
	}
	e.runAppleRevokes(t, 1)
	if len(f.revoked) != 2 {
		t.Fatalf("revoked after delete: %v", f.revoked)
	}
	var left int
	_ = e.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM identities WHERE subject = $1`, sub).Scan(&left)
	if left != 0 {
		t.Fatal("identity outlived the account")
	}
}

// runAppleRevokes runs the queued revocations (want of them) with the worker.
func (e *testEnv) runAppleRevokes(t *testing.T, want int) {
	t.Helper()
	ctx := context.Background()
	rows, err := e.d.DB.Pool.Query(ctx, `DELETE FROM river_job WHERE kind = $1 RETURNING args`, jobs.AppleRevokeArgs{}.Kind())
	if err != nil {
		t.Fatal(err)
	}
	var args []jobs.AppleRevokeArgs
	for rows.Next() {
		var raw []byte
		var a jobs.AppleRevokeArgs
		if err := rows.Scan(&raw); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		args = append(args, a)
	}
	rows.Close()
	if len(args) != want {
		t.Fatalf("revocations queued: %d, want %d", len(args), want)
	}
	w := &appleRevokeWorker{s: e.s}
	for _, a := range args {
		if strings.Contains(string(a.Token), "rt-") {
			t.Fatal("job carries the token unsealed")
		}
		if err := w.Work(ctx, &river.Job[jobs.AppleRevokeArgs]{Args: a}); err != nil {
			t.Fatal(err)
		}
	}
}

// Without the key, the iPhone app still signs in (the bundle ids are enough) and no grant
// is kept; the web lists no Apple provider.
func TestAppleNativeWithoutKey(t *testing.T) {
	f := newFakeApple(t)
	e := newEnv(t, f.configure(false))
	cfg := e.client().do("GET", "/v1/auth/config", nil)
	if strings.Contains(string(cfg.Raw), `"id":"apple"`) {
		t.Fatalf("web provider without a key: %s", cfg.Raw)
	}
	sub := "001234.apple." + crypto.RandomString(8)
	if r := e.appleSignIn(f, jwt.MapClaims{"sub": sub, "email": uniqueEmail(t, "nokey")}, map[string]any{"authorization_code": ""}); r.Status != 200 {
		t.Fatalf("sign in: %d %s", r.Status, r.Raw)
	}
	if n := e.count(`SELECT count(*) FROM identities WHERE subject = $1 AND refresh_token_enc IS NULL`, sub); n != 1 {
		t.Fatalf("identity: %d", n)
	}
	off := newEnv(t)
	if r := off.client().do("POST", "/v1/auth/apple/native", map[string]any{"identity_token": "x", "nonce": crypto.RandomToken(32)}, iosHeader...); r.Status != 404 {
		t.Fatalf("off: %d %s", r.Status, r.Raw)
	}
}

// The web flow: form_post, no PKCE at Apple, the POST callback becomes a GET that carries
// the browser-binding cookie, and the code redeems with the Services ID.
func TestAppleWebFlow(t *testing.T) {
	f := newFakeApple(t)
	e := newEnv(t, f.configure(true))
	start := httptest.NewRecorder()
	e.s.oauthStart(start, chiCtx(httptest.NewRequest("GET", "/v1/auth/oauth/apple/start?redirect_to=/inbox", nil), "provider", "apple"))
	loc, _ := url.Parse(start.Header().Get("Location"))
	q := loc.Query()
	if loc.Path != "/auth/authorize" || q.Get("response_mode") != "form_post" || q.Get("scope") != "name email" || q.Get("client_id") != testServicesID ||
		q.Get("nonce") == "" || q.Get("code_challenge") != "" || q.Get("redirect_uri") != "http://api.test/v1/auth/oauth/apple/callback" {
		t.Fatalf("authorize: %s", loc)
	}
	var bind *http.Cookie
	for _, c := range start.Result().Cookies() {
		if c.Name == oauthBindCookie {
			bind = c
		}
	}
	if bind == nil || bind.SameSite != http.SameSiteLaxMode {
		t.Fatalf("bind cookie: %+v", bind)
	}

	email := uniqueEmail(t, "appleweb")
	f.idToken = f.token(jwt.MapClaims{"aud": testServicesID, "email": email, "nonce": q.Get("nonce")})
	code := f.code(testServicesID)
	form := url.Values{"state": {q.Get("state")}, "code": {code}, "user": {`{"name":{"firstName":"Grace","lastName":"Hopper"},"email":"` + email + `"}`}}
	post := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/v1/auth/oauth/apple/callback", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	e.s.oauthFormPost(post, chiCtx(req, "provider", "apple"))
	next, _ := url.Parse(post.Header().Get("Location"))
	if post.Code != http.StatusSeeOther || next.Path != "/v1/auth/oauth/apple/callback" || next.Query().Get("code") != code || next.Query().Get("name") != "Grace Hopper" {
		t.Fatalf("form post: %d %s", post.Code, next)
	}

	// Without the cookie (a cross-site POST would carry none) the state is refused.
	cb := func(withCookie bool) string {
		req := httptest.NewRequest("GET", next.String(), nil)
		if withCookie {
			req.AddCookie(&http.Cookie{Name: oauthBindCookie, Value: bind.Value})
		}
		w := httptest.NewRecorder()
		e.s.oauthCallback(w, chiCtx(req, "provider", "apple"))
		return w.Header().Get("Location")
	}
	if got := cb(false); !strings.Contains(got, "error=invalid_state") {
		t.Fatalf("no cookie: %s", got)
	}
	got, _ := url.Parse(cb(true))
	if got.Path != "/auth/callback" || got.Query().Get("code") == "" {
		t.Fatalf("callback: %s", got)
	}
	if len(f.redeems) == 0 || f.redeems[len(f.redeems)-1].Get("redirect_uri") != "http://api.test/v1/auth/oauth/apple/callback" {
		t.Fatalf("redeem: %v", f.redeems)
	}
	x := e.client().do("POST", "/v1/auth/oauth/exchange", map[string]any{"code": got.Query().Get("code")})
	if x.Status != 200 || x.str("user", "name") != "Grace Hopper" || x.str("user", "email") != email {
		t.Fatalf("exchange: %d %s", x.Status, x.Raw)
	}
	if n := e.count(`SELECT count(*) FROM identities WHERE email = $1 AND token_client_id = $2 AND refresh_token_enc IS NOT NULL`, email, testServicesID); n != 1 {
		t.Fatalf("web grant: %d", n)
	}
	// A provider that posts nothing back answers 404 on POST.
	w := httptest.NewRecorder()
	e.s.oauthFormPost(w, chiCtx(httptest.NewRequest("POST", "/v1/auth/oauth/github/callback", nil), "provider", "github"))
	if w.Code != 404 {
		t.Fatalf("github post: %d", w.Code)
	}
}
