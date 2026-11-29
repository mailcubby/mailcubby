package mcp

import (
	"crypto/subtle"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

var (
	// ErrInvalidHost is returned when a local-mode MCP request carries a non-loopback
	// Host header that does not match MAILCUBBY_BASE_URL (anti-DNS-rebinding, ADR 0011).
	ErrInvalidHost = errors.New("invalid request host")
	// ErrInvalidOrigin is returned when an MCP request carries a disallowed or null Origin header.
	ErrInvalidOrigin = errors.New("invalid request origin")
	// ErrInvalidFetchSite is returned when a local-mode MCP request carries a cross-site Sec-Fetch-Site header.
	ErrInvalidFetchSite = errors.New("cross-site request rejected")
)

// ValidateLocalRequest enforces ADR 0011 anti-DNS-rebinding and cross-origin
// defenses for MAILCUBBY_MODE=local:
//   - Host must be loopback (localhost, 127.0.0.1, ::1, with or without port)
//     or match the host of MAILCUBBY_BASE_URL when configured.
//   - Sec-Fetch-Site, if present, must be "same-origin" or "none".
//   - Origin, if present, must not be "null" and must be a loopback origin or
//     match MAILCUBBY_BASE_URL.
func ValidateLocalRequest(r *http.Request, baseURL string) error {
	if !isAllowedLocalHost(r.Host, baseURL) {
		return ErrInvalidHost
	}

	if err := validateLocalSecFetchSite(r.Header.Values("Sec-Fetch-Site")); err != nil {
		return err
	}

	if err := validateLocalOrigin(r.Header.Values("Origin"), baseURL); err != nil {
		return err
	}

	return nil
}

// ValidateServerOrigin enforces ADR 0011 Origin validation for MAILCUBBY_MODE=server:
// absent Origin is allowed (native CLI/IDE Bearer clients), while any present Origin
// must not be "null" and must match MAILCUBBY_BASE_URL.
func ValidateServerOrigin(r *http.Request, baseURL string) error {
	origins := r.Header.Values("Origin")
	if len(origins) == 0 {
		return nil
	}
	if len(origins) > 1 {
		return ErrInvalidOrigin
	}
	raw := strings.TrimSpace(origins[0])
	if raw == "" || strings.EqualFold(raw, "null") {
		return ErrInvalidOrigin
	}
	if !originMatchesBaseURL(raw, baseURL) {
		return ErrInvalidOrigin
	}
	return nil
}

func validateLocalSecFetchSite(values []string) error {
	if len(values) == 0 {
		return nil
	}
	if len(values) > 1 {
		return ErrInvalidFetchSite
	}
	v := strings.ToLower(strings.TrimSpace(values[0]))
	if v == "same-origin" || v == "none" {
		return nil
	}
	return ErrInvalidFetchSite
}

func validateLocalOrigin(values []string, baseURL string) error {
	if len(values) == 0 {
		return nil
	}
	if len(values) > 1 {
		return ErrInvalidOrigin
	}
	raw := strings.TrimSpace(values[0])
	if raw == "" || strings.EqualFold(raw, "null") {
		return ErrInvalidOrigin
	}
	originHost, ok := parseStrictOriginHost(raw)
	if !ok {
		return ErrInvalidOrigin
	}
	if isLoopbackHostname(originHost) {
		return nil
	}
	if baseURL != "" && originMatchesBaseURL(raw, baseURL) {
		return nil
	}
	return ErrInvalidOrigin
}

func isAllowedLocalHost(hostHeader, baseURL string) bool {
	hostname, ok := extractHostHeaderHostname(hostHeader)
	if !ok {
		return false
	}
	if isLoopbackHostname(hostname) {
		return true
	}
	if baseURL == "" {
		return false
	}
	u, err := url.Parse(baseURL)
	if err != nil {
		return false
	}
	baseHost := strings.ToLower(u.Hostname())
	if baseHost == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(hostname), []byte(baseHost)) == 1
}

// extractHostHeaderHostname parses an HTTP Host header value ("host" or "host:port",
// including bracketed IPv6 "[::1]" or "[::1]:8025") and returns the lowercase hostname.
func extractHostHeaderHostname(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, " \t\r\n/@\\?#") {
		return "", false
	}

	var host, port string
	switch {
	case strings.HasPrefix(s, "["):
		if strings.HasSuffix(s, "]") {
			host = s[1 : len(s)-1]
		} else {
			h, p, err := net.SplitHostPort(s)
			if err != nil {
				return "", false
			}
			host, port = h, p
		}
	case strings.Count(s, ":") == 1:
		h, p, err := net.SplitHostPort(s)
		if err != nil {
			return "", false
		}
		host, port = h, p
	case strings.Contains(s, ":"):
		// Unbracketed IPv6 or malformed multi-colon host header.
		return "", false
	default:
		host = s
	}

	if host == "" {
		return "", false
	}
	if port != "" && !isValidPort(port) {
		return "", false
	}
	return strings.ToLower(host), true
}

func isLoopbackHostname(lowerHost string) bool {
	return lowerHost == "localhost" || lowerHost == "127.0.0.1" || lowerHost == "::1"
}

func isValidPort(port string) bool {
	if port == "" {
		return false
	}
	n, err := strconv.Atoi(port)
	return err == nil && n >= 1 && n <= 65535
}

func parseStrictOriginHost(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", false
	}
	if u.Host == "" {
		return "", false
	}
	if p := u.Port(); p != "" && !isValidPort(p) {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return "", false
	}
	return host, true
}

func originMatchesBaseURL(rawOrigin, baseURL string) bool {
	baseCanon, ok := canonicalOrigin(baseURL)
	if !ok {
		return false
	}
	reqCanon, ok := canonicalOrigin(rawOrigin)
	if !ok {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(reqCanon), []byte(baseCanon)) == 1
}

func canonicalOrigin(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return "", false
	}
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return "", false
	}
	port := u.Port()
	if port != "" && !isValidPort(port) {
		return "", false
	}
	if (scheme == "http" && port == "80") || (scheme == "https" && port == "443") {
		port = ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port != "" {
		return scheme + "://" + host + ":" + port, true
	}
	return scheme + "://" + host, true
}
