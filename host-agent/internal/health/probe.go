package health

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

type State string

const (
	StateUp       State = "up"
	StateDegraded State = "degraded"
	StateDown     State = "down"
	StateUnknown  State = "unknown"
)

type Result struct {
	State      State   `json:"state"`
	HTTPStatus *int    `json:"http_status"`
	LatencyMS  *int64  `json:"latency_ms"`
	CheckedAt  string  `json:"checked_at"`
	Message    *string `json:"message"`
}

type Probe struct {
	Client *http.Client
	Now    func() time.Time
}

func NewProbe() Probe {
	return Probe{Client: newClient(), Now: time.Now}
}

func (p Probe) Check(ctx context.Context, target config.HealthConfig) Result {
	now := time.Now
	if p.Now != nil {
		now = p.Now
	}

	checkedAt := now().UTC().Format(time.RFC3339)
	started := now()

	parsed, err := url.Parse(target.URL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return unknown(checkedAt, "The health target is not a valid HTTP or HTTPS URL.")
	}

	if parsed.User != nil {
		return unknown(checkedAt, "The health target must not contain credentials.")
	}

	if parsed.Fragment != "" {
		return unknown(checkedAt, "The health target must not contain a fragment.")
	}

	if blockedHost(parsed.Hostname()) {
		return unknown(checkedAt, "The health target is a blocked address.")
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return unknown(checkedAt, "The health request could not be created.")
	}

	request.Header.Set("User-Agent", version.UserAgent)
	request.Header.Set("Accept", "*/*")

	timeout := time.Duration(target.EffectiveTimeoutMS()) * time.Millisecond
	client := p.Client
	if client == nil {
		client = newClient()
	}
	client = cloneWithTimeout(client, timeout)

	response, err := client.Do(request)
	latency := now().Sub(started).Milliseconds()
	latencyValue := latency

	if err != nil {
		message, state := classifyError(err)
		return Result{
			State:     state,
			LatencyMS: &latencyValue,
			CheckedAt: checkedAt,
			Message:   &message,
		}
	}
	defer response.Body.Close()

	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))

	status := response.StatusCode
	state := classifyStatus(status, target.ExpectedStatus)
	result := Result{
		State:      state,
		HTTPStatus: &status,
		LatencyMS:  &latencyValue,
		CheckedAt:  checkedAt,
	}

	if state == StateDegraded {
		message := "The service returned an unexpected HTTP status."
		result.Message = &message
	}

	return result
}

func classifyStatus(status int, expected *int) State {
	if expected != nil {
		if status == *expected {
			return StateUp
		}
		if status >= 500 {
			return StateDown
		}

		return StateDegraded
	}

	switch {
	case status >= 200 && status < 300:
		return StateUp
	case status >= 500:
		return StateDown
	default:
		return StateDegraded
	}
}

func classifyError(err error) (string, State) {
	var urlError *url.Error
	if errors.As(err, &urlError) {
		if urlError.Timeout() {
			return "The health target timed out.", StateUnknown
		}
	}

	var dnsError *net.DNSError
	if errors.As(err, &dnsError) {
		return "The health target name could not be resolved.", StateUnknown
	}

	var unknownAuthority x509.UnknownAuthorityError
	if errors.As(err, &unknownAuthority) {
		return "The health target certificate could not be verified.", StateUnknown
	}

	var hostnameError x509.HostnameError
	if errors.As(err, &hostnameError) {
		return "The health target certificate did not match the host.", StateUnknown
	}

	var certificateError x509.CertificateInvalidError
	if errors.As(err, &certificateError) {
		return "The health target certificate could not be verified.", StateUnknown
	}

	var netError net.Error
	if errors.As(err, &netError) && netError.Timeout() {
		return "The health target timed out.", StateUnknown
	}

	message := strings.ToLower(err.Error())
	if strings.Contains(message, "connection refused") ||
		strings.Contains(message, "connection reset") ||
		strings.Contains(message, "broken pipe") ||
		strings.Contains(message, "unexpected eof") ||
		strings.Contains(message, "eof") {
		return "The health target refused or reset the connection.", StateDown
	}

	return "The health target could not be verified.", StateUnknown
}

func unknown(checkedAt string, message string) Result {
	return Result{
		State:     StateUnknown,
		CheckedAt: checkedAt,
		Message:   &message,
	}
}

func blockedHost(host string) bool {
	if host == "" {
		return true
	}

	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}

	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() {
		return true
	}

	// The agent may probe loopback/private services, but never the cloud
	// metadata endpoint.
	return ip.Equal(net.ParseIP("169.254.169.254"))
}

// NewHTTPClient returns the agent's hardened HTTP client: no proxy, no
// redirects, TLS 1.2 minimum, and blocked-address checks while dialing.
func NewHTTPClient() *http.Client {
	return newClient()
}

func newClient() *http.Client {
	transport := &http.Transport{
		Proxy:                 nil,
		ForceAttemptHTTP2:     false,
		TLSHandshakeTimeout:   3 * time.Second,
		ResponseHeaderTimeout: 5 * time.Second,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
		DialContext:           dialResolved,
	}

	return &http.Client{
		Transport: transport,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// dialResolved resolves the configured host once, rejects every blocked
// result, and then dials the approved address. TLS verification still uses the
// original host because net/http derives the ServerName from the request URL.
func dialResolved(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}

	dialer := &net.Dialer{Timeout: 3 * time.Second}
	if ip := net.ParseIP(host); ip != nil {
		if blockedHost(host) {
			return nil, fmt.Errorf("blocked health target")
		}

		return dialer.DialContext(ctx, network, net.JoinHostPort(host, port))
	}

	addresses, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(addresses) == 0 {
		return nil, fmt.Errorf("health target name resolved to no addresses")
	}

	for _, resolved := range addresses {
		if blockedHost(resolved.IP.String()) {
			return nil, fmt.Errorf("blocked health target")
		}
	}

	var lastErr error
	for _, resolved := range addresses {
		connection, err := dialer.DialContext(ctx, network, net.JoinHostPort(resolved.IP.String(), port))
		if err == nil {
			return connection, nil
		}
		lastErr = err
	}

	return nil, lastErr
}

func cloneWithTimeout(client *http.Client, timeout time.Duration) *http.Client {
	clone := *client
	clone.Timeout = timeout

	return &clone
}

func FormatStatus(status int) string {
	return strconv.Itoa(status)
}
