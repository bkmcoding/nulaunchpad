package selfcheck

import (
	"context"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

func TestVerifyHostSignsRequestAndReadsHost(t *testing.T) {
	secret := []byte("0123456789abcdef0123456789abcdef")
	keys := []config.LoadedKey{{ID: "test-key", Secret: secret}}

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.RequestURI() != "/v1/host" {
			t.Errorf("request = %s %s, want GET /v1/host", r.Method, r.URL.RequestURI())
			w.WriteHeader(http.StatusBadRequest)
			return
		}

		keyID := r.Header.Get(auth.HeaderKeyID)
		timestamp, err := strconv.ParseInt(r.Header.Get(auth.HeaderTimestamp), 10, 64)
		if err != nil {
			t.Errorf("timestamp: %v", err)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		nonce := r.Header.Get(auth.HeaderNonce)
		requestID := r.Header.Get(auth.HeaderRequestID)
		want := auth.Sign(http.MethodGet, "/v1/host", keyID, timestamp, nonce, requestID, "", nil, secret)
		if got := r.Header.Get(auth.HeaderSignature); got != want {
			t.Errorf("signature = %q, want %q", got, want)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}

		w.Header().Set(auth.HeaderRequestID, requestID)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = io.WriteString(w, `{"api_version":"1.3","agent_version":"`+version.AgentVersion+`","signing_revision":2}`)
	}))
	defer server.Close()

	host, err := VerifyHost(context.Background(), config.Config{}, keys, server.URL, serverCertFile(t, server))
	if err != nil {
		t.Fatalf("VerifyHost: %v", err)
	}
	if host.APIVersion != "1.3" || host.AgentVersion != version.AgentVersion || host.SigningRevision != 2 {
		t.Fatalf("unexpected host: %#v", host)
	}
}

func TestVerifyHostRejectsADifferentAgentVersion(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(auth.HeaderRequestID, r.Header.Get(auth.HeaderRequestID))
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"api_version":"1.3","agent_version":"0.0.1","signing_revision":2}`)
	}))
	defer server.Close()

	_, err := VerifyHost(
		context.Background(),
		config.Config{},
		[]config.LoadedKey{{ID: "test-key", Secret: []byte("0123456789abcdef0123456789abcdef")}},
		server.URL,
		serverCertFile(t, server),
	)
	if err == nil {
		t.Fatal("VerifyHost accepted an agent version that is not the installed one")
	}
}

func TestVerifyHostRejectsNonOKResponse(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()

	_, err := VerifyHost(
		context.Background(),
		config.Config{},
		[]config.LoadedKey{{ID: "test-key", Secret: []byte("0123456789abcdef0123456789abcdef")}},
		server.URL,
		serverCertFile(t, server),
	)
	if err == nil {
		t.Fatal("VerifyHost accepted a 401 response")
	}
}

func TestLoadRejectsInvalidConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, []byte("listen = \"0.0.0.0:9443\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, _, err := Load(path); err == nil {
		t.Fatal("Load accepted an unspecified listen address")
	}
}

func serverCertFile(t *testing.T, server *httptest.Server) string {
	t.Helper()

	certificate := server.Certificate()
	if certificate == nil {
		t.Fatal("test server has no certificate")
	}
	path := filepath.Join(t.TempDir(), "ca.pem")
	encoded := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certificate.Raw})
	if err := os.WriteFile(path, encoded, 0o600); err != nil {
		t.Fatal(err)
	}

	return path
}
