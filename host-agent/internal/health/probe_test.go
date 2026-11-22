package health

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

func TestSetsTheAgentUserAgent(t *testing.T) {
	var header string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header = r.Header.Get("User-Agent")
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	result := NewProbe().Check(context.Background(), config.HealthConfig{URL: server.URL, TimeoutMS: 1000})

	if result.State != StateUp {
		t.Fatalf("state = %q, want up", result.State)
	}
	if header != version.UserAgent {
		t.Fatalf("user agent = %q, want %q", header, version.UserAgent)
	}
}

func TestClassifiesExpectedAndUnexpectedStatuses(t *testing.T) {
	tests := []struct {
		status   int
		expected *int
		want     State
	}{
		{200, nil, StateUp},
		{204, nil, StateUp},
		{401, nil, StateDegraded},
		{302, nil, StateDegraded},
		{500, nil, StateDown},
		{200, intPtr(204), StateDegraded},
		{204, intPtr(204), StateUp},
		{503, intPtr(200), StateDown},
	}

	for _, test := range tests {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(test.status)
		}))
		probe := NewProbe()
		result := probe.Check(context.Background(), config.HealthConfig{
			URL:            server.URL,
			ExpectedStatus: test.expected,
			TimeoutMS:      1000,
		})
		server.Close()

		if result.State != test.want {
			t.Errorf("status %d expected %v: state = %q, want %q", test.status, test.expected, result.State, test.want)
		}
	}
}

func TestDoesNotFollowRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()

	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusFound)
	}))
	defer redirect.Close()

	result := NewProbe().Check(context.Background(), config.HealthConfig{
		URL:       redirect.URL,
		TimeoutMS: 1000,
	})

	if result.State != StateDegraded {
		t.Fatalf("state = %q, want degraded", result.State)
	}
	if result.HTTPStatus == nil || *result.HTTPStatus != http.StatusFound {
		t.Fatalf("http status = %v, want 302", result.HTTPStatus)
	}
}

func TestResolvesHostnameBeforeDialing(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	url := strings.Replace(server.URL, "127.0.0.1", "localhost", 1)
	result := NewProbe().Check(context.Background(), config.HealthConfig{
		URL:       url,
		TimeoutMS: 1000,
	})

	if result.State != StateUp {
		t.Fatalf("state = %q, want up; message = %v", result.State, result.Message)
	}
}

func TestBlocksMetadataLiteral(t *testing.T) {
	result := NewProbe().Check(context.Background(), config.HealthConfig{
		URL:       "http://169.254.169.254/latest/meta-data",
		TimeoutMS: 1000,
	})

	if result.State != StateUnknown {
		t.Fatalf("state = %q, want unknown", result.State)
	}
}

func TestClassifiesRefusedConnectionAsDown(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	url := server.URL
	server.Close()

	result := NewProbe().Check(context.Background(), config.HealthConfig{
		URL:       url,
		TimeoutMS: 1000,
	})

	if result.State != StateDown {
		t.Fatalf("state = %q, want down; message = %v", result.State, result.Message)
	}
}

func intPtr(value int) *int {
	return &value
}
