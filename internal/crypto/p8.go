package crypto

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"strings"
)

// ParseP8 reads an Apple .p8 signing key (APNs, Sign in with Apple) in whichever form it
// was pasted: PEM, PEM with escaped newlines, or base64 of the PEM. name is the setting it
// came from; errors name the setting, never the value.
func ParseP8(name, value string) (*ecdsa.PrivateKey, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil, errors.New(name + " is empty")
	}
	var pemBytes []byte
	if strings.Contains(value, "-----BEGIN") {
		pemBytes = []byte(strings.ReplaceAll(value, `\n`, "\n"))
	} else {
		decoded, err := base64.StdEncoding.DecodeString(strings.Join(strings.Fields(value), ""))
		if err != nil {
			return nil, errors.New(name + " is neither PEM nor base64-encoded PEM")
		}
		pemBytes = decoded
	}
	block, _ := pem.Decode(pemBytes)
	if block == nil {
		return nil, errors.New(name + " is not PEM encoded")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, errors.New(name + " is not a PKCS#8 private key")
	}
	k, ok := parsed.(*ecdsa.PrivateKey)
	if !ok || k.Curve != elliptic.P256() {
		return nil, errors.New(name + " is not a P-256 key (an Apple .p8 key)")
	}
	return k, nil
}
