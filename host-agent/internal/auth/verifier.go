package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	HeaderKeyID       = "X-NLP-Key-Id"
	HeaderTimestamp   = "X-NLP-Timestamp"
	HeaderNonce       = "X-NLP-Nonce"
	HeaderRequestID   = "X-NLP-Request-Id"
	HeaderIdempotency = "Idempotency-Key"
	HeaderSignature   = "X-NLP-Signature"
	requestIDPattern  = `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
	maxTimestampSkew  = 300 * time.Second
	minimumNonceBytes = 16
)

var (
	requestIDRegexp = regexp.MustCompile(requestIDPattern)
	keyIDRegexp     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
)

type Replay interface {
	Accept(keyID, nonce string, now time.Time) (bool, error)
}

type Context struct {
	KeyID          string
	RequestID      string
	Nonce          string
	Timestamp      time.Time
	IdempotencyKey string
}

type VerifyOptions struct {
	Control bool
}

type Error struct {
	Code    string
	Message string
	Status  int
}

func (e *Error) Error() string {
	return e.Message
}

type Verifier struct {
	Keys   map[string][]byte
	Replay Replay
	Now    func() time.Time
}

func (v *Verifier) Verify(method, requestTarget string, headers http.Header, body []byte, options ...VerifyOptions) (Context, error) {
	now := time.Now().UTC()
	if v.Now != nil {
		now = v.Now().UTC()
	}

	keyID, err := singleHeader(headers, HeaderKeyID)
	if err != nil || !keyIDRegexp.MatchString(keyID) {
		return Context{}, authError("invalid key id")
	}

	requestID, err := singleHeader(headers, HeaderRequestID)
	if err != nil || !ValidRequestID(requestID) {
		return Context{}, &Error{Code: "invalid_request", Message: "A valid request ID is required.", Status: http.StatusBadRequest}
	}

	timestamp, err := singleHeader(headers, HeaderTimestamp)
	if err != nil {
		return Context{}, authError("missing timestamp")
	}

	seconds, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil || seconds <= 0 || timestamp != strconv.FormatInt(seconds, 10) {
		return Context{}, authError("invalid timestamp")
	}

	at := time.Unix(seconds, 0).UTC()
	if at.Before(now.Add(-maxTimestampSkew)) || at.After(now.Add(maxTimestampSkew)) {
		return Context{}, authError("stale timestamp")
	}

	nonce, err := singleHeader(headers, HeaderNonce)
	if err != nil {
		return Context{}, authError("missing nonce")
	}

	nonceBytes, err := base64.RawURLEncoding.DecodeString(nonce)
	if err != nil || len(nonceBytes) < minimumNonceBytes {
		return Context{}, authError("invalid nonce")
	}

	idempotency, err := optionalHeader(headers, HeaderIdempotency)
	if err != nil {
		return Context{}, &Error{Code: "invalid_request", Message: "The idempotency key is malformed.", Status: http.StatusBadRequest}
	}

	control := len(options) > 0 && options[0].Control
	if control {
		if idempotency == "" || !validUUIDv4(idempotency) {
			return Context{}, &Error{Code: "invalid_request", Message: "A UUIDv4 idempotency key is required for control requests.", Status: http.StatusBadRequest}
		}
	} else if idempotency != "" {
		return Context{}, &Error{Code: "invalid_request", Message: "This endpoint does not accept an idempotency key.", Status: http.StatusBadRequest}
	}

	signature, err := singleHeader(headers, HeaderSignature)
	if err != nil {
		return Context{}, authError("missing signature")
	}

	signatureBytes, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil {
		return Context{}, authError("invalid signature")
	}

	secret, ok := v.Keys[keyID]
	if !ok {
		return Context{}, authError("unknown key")
	}

	if !strings.HasPrefix(requestTarget, "/") {
		return Context{}, authError("invalid request target")
	}

	bodyHash := sha256.Sum256(body)
	canonical := strings.Join([]string{
		method,
		requestTarget,
		keyID,
		timestamp,
		nonce,
		requestID,
		idempotency,
		hex.EncodeToString(bodyHash[:]),
	}, "\n")

	mac := hmac.New(sha256.New, secret)
	_, _ = io.WriteString(mac, canonical)

	if subtle.ConstantTimeCompare(mac.Sum(nil), signatureBytes) != 1 {
		return Context{}, authError("signature mismatch")
	}

	if v.Replay == nil {
		return Context{}, &Error{Code: "unavailable", Message: "Replay protection is unavailable.", Status: http.StatusServiceUnavailable}
	}

	accepted, err := v.Replay.Accept(keyID, nonce, now)
	if err != nil {
		return Context{}, &Error{Code: "unavailable", Message: "Replay protection is unavailable.", Status: http.StatusServiceUnavailable}
	}
	if !accepted {
		return Context{}, authError("replayed nonce")
	}

	return Context{
		KeyID:          keyID,
		RequestID:      requestID,
		Nonce:          nonce,
		Timestamp:      at,
		IdempotencyKey: idempotency,
	}, nil
}

func ValidRequestID(value string) bool {
	return requestIDRegexp.MatchString(value)
}

func validUUIDv4(value string) bool {
	return requestIDRegexp.MatchString(value)
}

func ParseRequestID(headers http.Header) string {
	values := headers.Values(HeaderRequestID)
	if len(values) != 1 || !ValidRequestID(values[0]) {
		return ""
	}

	return values[0]
}

func Sign(method, requestTarget, keyID string, timestamp int64, nonce, requestID string, idempotency string, body []byte, secret []byte) string {
	bodyHash := sha256.Sum256(body)
	canonical := strings.Join([]string{
		method,
		requestTarget,
		keyID,
		strconv.FormatInt(timestamp, 10),
		nonce,
		requestID,
		idempotency,
		hex.EncodeToString(bodyHash[:]),
	}, "\n")

	mac := hmac.New(sha256.New, secret)
	_, _ = io.WriteString(mac, canonical)

	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func singleHeader(headers http.Header, name string) (string, error) {
	values := headers.Values(name)
	if len(values) != 1 || values[0] == "" || hasControlCharacters(values[0]) {
		return "", fmt.Errorf("missing or invalid %s", name)
	}

	return values[0], nil
}

func optionalHeader(headers http.Header, name string) (string, error) {
	values := headers.Values(name)
	if len(values) == 0 {
		return "", nil
	}
	if len(values) != 1 || hasControlCharacters(values[0]) {
		return "", fmt.Errorf("invalid %s", name)
	}

	return values[0], nil
}

func hasControlCharacters(value string) bool {
	for _, character := range value {
		if character < 0x20 || character == 0x7f {
			return true
		}
	}

	return false
}

func authError(message string) *Error {
	return &Error{Code: "authentication_failed", Message: "The request could not be authenticated.", Status: http.StatusUnauthorized}
}

var ErrInvalidRequest = errors.New("invalid request")
