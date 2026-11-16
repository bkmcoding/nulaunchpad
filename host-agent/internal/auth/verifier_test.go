package auth

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type fixture struct {
	TestKey struct {
		KeyID           string `json:"key_id"`
		SecretBase64URL string `json:"secret_base64url"`
	} `json:"test_key"`
	Vectors []struct {
		ID                string `json:"id"`
		Method            string `json:"method"`
		Path              string `json:"path"`
		KeyID             string `json:"key_id"`
		Timestamp         string `json:"timestamp"`
		Nonce             string `json:"nonce"`
		RequestID         string `json:"request_id"`
		IdempotencyHeader bool   `json:"idempotency_header_present"`
		IdempotencyKey    string `json:"idempotency_key"`
		Signature         string `json:"signature"`
	} `json:"vectors"`
	NegativeVectors []struct {
		ID        string `json:"id"`
		Signature string `json:"signature"`
	} `json:"negative_vectors"`
}

type memoryReplay struct {
	seen map[string]bool
}

func (r *memoryReplay) Accept(keyID, nonce string, _ time.Time) (bool, error) {
	key := keyID + "\x00" + nonce
	if r.seen[key] {
		return false, nil
	}
	r.seen[key] = true

	return true, nil
}

func readFixture(t *testing.T) fixture {
	t.Helper()

	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "agent-hmac-vectors.json"))
	if err != nil {
		t.Fatal(err)
	}

	var data fixture
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}

	return data
}

func TestVerifiesReadOnlyVectors(t *testing.T) {
	data := readFixture(t)
	secret, err := base64.RawURLEncoding.DecodeString(data.TestKey.SecretBase64URL)
	if err != nil {
		t.Fatal(err)
	}

	for _, vector := range data.Vectors[:2] {
		t.Run(vector.ID, func(t *testing.T) {
			if vector.IdempotencyHeader {
				// V2 carries the header with an empty value, which is valid.
				if vector.IdempotencyKey != "" {
					t.Fatalf("unexpected non-empty idempotency key in read-only vector")
				}
			}

			headers := signedHeaders(vector.Method, vector.Path, vector.KeyID, vector.Timestamp, vector.Nonce, vector.RequestID, vector.Signature, vector.IdempotencyHeader)
			replay := &memoryReplay{seen: map[string]bool{}}
			verifier := Verifier{Keys: map[string][]byte{data.TestKey.KeyID: secret}, Replay: replay, Now: func() time.Time {
				return time.Unix(1763139200, 0).UTC()
			}}

			context, err := verifier.Verify(vector.Method, vector.Path, headers, nil)
			if err != nil {
				t.Fatalf("Verify() error = %v", err)
			}
			if context.RequestID != vector.RequestID {
				t.Fatalf("request id = %q, want %q", context.RequestID, vector.RequestID)
			}
		})
	}
}

func TestRejectsTamperedVectors(t *testing.T) {
	data := readFixture(t)
	secret, err := base64.RawURLEncoding.DecodeString(data.TestKey.SecretBase64URL)
	if err != nil {
		t.Fatal(err)
	}

	base := data.Vectors[0]
	for _, vector := range data.NegativeVectors {
		t.Run(vector.ID, func(t *testing.T) {
			headers := signedHeaders(base.Method, base.Path, base.KeyID, base.Timestamp, base.Nonce, base.RequestID, vector.Signature, false)
			verifier := Verifier{Keys: map[string][]byte{data.TestKey.KeyID: secret}, Replay: &memoryReplay{seen: map[string]bool{}}, Now: func() time.Time {
				return time.Unix(1763139200, 0).UTC()
			}}

			if _, err := verifier.Verify(base.Method, base.Path, headers, nil); err == nil {
				t.Fatal("Verify() accepted a negative vector")
			}
		})
	}
}

func TestRejectsControlIdempotencyOnReadOnlyRoute(t *testing.T) {
	data := readFixture(t)
	secret, err := base64.RawURLEncoding.DecodeString(data.TestKey.SecretBase64URL)
	if err != nil {
		t.Fatal(err)
	}

	vector := data.Vectors[2]
	headers := signedHeaders(vector.Method, vector.Path, vector.KeyID, vector.Timestamp, vector.Nonce, vector.RequestID, vector.Signature, true)
	headers.Set(HeaderIdempotency, vector.IdempotencyKey)
	verifier := Verifier{Keys: map[string][]byte{data.TestKey.KeyID: secret}, Replay: &memoryReplay{seen: map[string]bool{}}, Now: func() time.Time {
		return time.Unix(1763139320, 0).UTC()
	}}

	if _, err := verifier.Verify(vector.Method, vector.Path, headers, nil); err == nil {
		t.Fatal("read-only verifier accepted a non-empty idempotency key")
	}
}

func TestVerifiesControlVectorOnlyWithIdempotency(t *testing.T) {
	data := readFixture(t)
	secret, err := base64.RawURLEncoding.DecodeString(data.TestKey.SecretBase64URL)
	if err != nil {
		t.Fatal(err)
	}

	vector := data.Vectors[2]
	headers := signedHeaders(vector.Method, vector.Path, vector.KeyID, vector.Timestamp, vector.Nonce, vector.RequestID, vector.Signature, true)
	headers.Set(HeaderIdempotency, vector.IdempotencyKey)
	verifier := Verifier{Keys: map[string][]byte{data.TestKey.KeyID: secret}, Replay: &memoryReplay{seen: map[string]bool{}}, Now: func() time.Time {
		return time.Unix(1763139320, 0).UTC()
	}}

	context, err := verifier.Verify(vector.Method, vector.Path, headers, nil, VerifyOptions{Control: true})
	if err != nil {
		t.Fatalf("control Verify() error = %v", err)
	}
	if context.IdempotencyKey != vector.IdempotencyKey {
		t.Fatalf("idempotency key = %q", context.IdempotencyKey)
	}

	if _, err := verifier.Verify(vector.Method, vector.Path, headers, nil, VerifyOptions{Control: false}); err == nil {
		t.Fatal("read-only route accepted a control idempotency key")
	}
}

func TestControlRouteRequiresUUIDv4Idempotency(t *testing.T) {
	data := readFixture(t)
	secret, err := base64.RawURLEncoding.DecodeString(data.TestKey.SecretBase64URL)
	if err != nil {
		t.Fatal(err)
	}

	vector := data.Vectors[2]
	headers := signedHeaders(vector.Method, vector.Path, vector.KeyID, vector.Timestamp, vector.Nonce, vector.RequestID, vector.Signature, false)
	verifier := Verifier{Keys: map[string][]byte{data.TestKey.KeyID: secret}, Replay: &memoryReplay{seen: map[string]bool{}}, Now: func() time.Time {
		return time.Unix(1763139320, 0).UTC()
	}}

	if _, err := verifier.Verify(vector.Method, vector.Path, headers, nil, VerifyOptions{Control: true}); err == nil {
		t.Fatal("control route accepted a missing idempotency key")
	}
}

func signedHeaders(method, path, keyID, timestamp, nonce, requestID, signature string, includeIdempotency bool) http.Header {
	headers := make(http.Header)
	headers.Set("Content-Type", "application/json")
	headers.Set(HeaderKeyID, keyID)
	headers.Set(HeaderTimestamp, timestamp)
	headers.Set(HeaderNonce, nonce)
	headers.Set(HeaderRequestID, requestID)
	headers.Set(HeaderSignature, signature)
	if includeIdempotency {
		headers.Set(HeaderIdempotency, "")
	}

	return headers
}
