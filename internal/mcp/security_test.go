package mcp

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestValidateLocalRequest(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		host    string
		baseURL string
		headers map[string][]string
		wantErr error
	}{
		{
			name: "localhost with port no origin",
			host: "localhost:8025",
		},
		{
			name: "localhost without port",
			host: "localhost",
		},
		{
			name: "localhost uppercase",
			host: "LOCALHOST:8025",
		},
		{
			name: "127.0.0.1 with port",
			host: "127.0.0.1:8025",
		},
		{
			name: "127.0.0.1 without port",
			host: "127.0.0.1",
		},
		{
			name: "ipv6 loopback with port",
			host: "[::1]:8025",
		},
		{
			name: "ipv6 loopback without port",
			host: "[::1]",
		},
		{
			name:    "configured BASE_URL host allowed",
			host:    "mail.dev.test:8443",
			baseURL: "https://mail.dev.test:8443",
		},
		{
			name:    "configured BASE_URL host without port",
			host:    "mail.dev.test",
			baseURL: "https://mail.dev.test",
		},
		{
			name:    "DNS rebinding evil host rejected",
			host:    "evil.example:8025",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "DNS rebinding localhost subdomain rejected",
			host:    "localhost.evil.example:8025",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "DNS rebinding 127.0.0.1 prefix rejected",
			host:    "127.0.0.1.evil.example:8025",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "non-loopback LAN IP rejected",
			host:    "192.168.1.50:8025",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "unbracketed IPv6 rejected",
			host:    "::1",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "invalid port rejected",
			host:    "localhost:99999",
			wantErr: ErrInvalidHost,
		},
		{
			name:    "host with userinfo rejected",
			host:    "user@localhost:8025",
			wantErr: ErrInvalidHost,
		},
		{
			name: "loopback Origin localhost allowed",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin":         {"http://localhost:5173"},
				"Sec-Fetch-Site": {"same-origin"},
			},
		},
		{
			name: "loopback Origin 127.0.0.1 allowed",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin":         {"http://127.0.0.1:3000"},
				"Sec-Fetch-Site": {"none"},
			},
		},
		{
			name: "loopback Origin IPv6 allowed",
			host: "[::1]:8025",
			headers: map[string][]string{
				"Origin": {"https://[::1]:8443"},
			},
		},
		{
			name:    "Origin matching BASE_URL allowed",
			host:    "127.0.0.1:8025",
			baseURL: "https://mail.dev.test",
			headers: map[string][]string{
				"Origin": {"https://mail.dev.test"},
			},
		},
		{
			name: "foreign Origin rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin": {"https://evil.example"},
			},
			wantErr: ErrInvalidOrigin,
		},
		{
			name: "Origin null rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin": {"null"},
			},
			wantErr: ErrInvalidOrigin,
		},
		{
			name: "Origin localhost lookalike rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin": {"http://localhost.evil.example:8025"},
			},
			wantErr: ErrInvalidOrigin,
		},
		{
			name: "multiple Origin headers rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Origin": {"http://localhost:8025", "https://evil.example"},
			},
			wantErr: ErrInvalidOrigin,
		},
		{
			name: "Sec-Fetch-Site cross-site rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Sec-Fetch-Site": {"cross-site"},
			},
			wantErr: ErrInvalidFetchSite,
		},
		{
			name: "Sec-Fetch-Site same-site rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Sec-Fetch-Site": {"same-site"},
			},
			wantErr: ErrInvalidFetchSite,
		},
		{
			name: "multiple Sec-Fetch-Site headers rejected",
			host: "localhost:8025",
			headers: map[string][]string{
				"Sec-Fetch-Site": {"same-origin", "cross-site"},
			},
			wantErr: ErrInvalidFetchSite,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "http://localhost:8025/mcp", http.NoBody)
			req.Host = tc.host
			for k, vals := range tc.headers {
				for _, v := range vals {
					req.Header.Add(k, v)
				}
			}
			err := ValidateLocalRequest(req, tc.baseURL)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("ValidateLocalRequest() err = %v, want %v", err, tc.wantErr)
			}
		})
	}
}

func TestValidateServerOrigin(t *testing.T) {
	t.Parallel()

	const base = "https://mail.example.test"

	cases := []struct {
		name    string
		origins []string
		baseURL string
		wantErr error
	}{
		{
			name:    "absent origin allowed",
			baseURL: base,
		},
		{
			name:    "exact match allowed",
			origins: []string{"https://mail.example.test"},
			baseURL: base,
		},
		{
			name:    "default port 443 normalized",
			origins: []string{"https://mail.example.test:443"},
			baseURL: base,
		},
		{
			name:    "wrong scheme rejected",
			origins: []string{"http://mail.example.test"},
			baseURL: base,
			wantErr: ErrInvalidOrigin,
		},
		{
			name:    "foreign origin rejected",
			origins: []string{"https://evil.example"},
			baseURL: base,
			wantErr: ErrInvalidOrigin,
		},
		{
			name:    "null origin rejected",
			origins: []string{"null"},
			baseURL: base,
			wantErr: ErrInvalidOrigin,
		},
		{
			name:    "blank origin header rejected",
			origins: []string{""},
			baseURL: base,
			wantErr: ErrInvalidOrigin,
		},
		{
			name:    "multiple origin headers rejected",
			origins: []string{"https://mail.example.test", "https://evil.example"},
			baseURL: base,
			wantErr: ErrInvalidOrigin,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "https://mail.example.test/mcp", http.NoBody)
			for _, o := range tc.origins {
				req.Header.Add("Origin", o)
			}
			err := ValidateServerOrigin(req, tc.baseURL)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("ValidateServerOrigin() err = %v, want %v", err, tc.wantErr)
			}
		})
	}
}
