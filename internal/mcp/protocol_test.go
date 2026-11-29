package mcp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/mailcubby/mailcubby/internal/auth"
	"github.com/mailcubby/mailcubby/internal/config"
)

func TestTruncateUTF8(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name      string
		in        string
		maxBytes  int
		wantTrunc bool
	}{
		{name: "shorter than limit", in: "hello", maxBytes: 10, wantTrunc: false},
		{name: "exact fit", in: "hello", maxBytes: 5, wantTrunc: false},
		{name: "ascii truncate", in: "hello world", maxBytes: 5, wantTrunc: true},
		{name: "2-byte diacritic boundary", in: "café", maxBytes: 4, wantTrunc: true},
		{name: "3-byte CJK boundary", in: "日本語テスト", maxBytes: 4, wantTrunc: true},
		{name: "4-byte emoji boundary", in: "hi 👋🎉!", maxBytes: 5, wantTrunc: true},
		{name: "zero limit no-op", in: "hello", maxBytes: 0, wantTrunc: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, trunc := TruncateUTF8(tc.in, tc.maxBytes)
			if trunc != tc.wantTrunc {
				t.Fatalf("TruncateUTF8(%q, %d) truncated = %v, want %v", tc.in, tc.maxBytes, trunc, tc.wantTrunc)
			}
			if !utf8.ValidString(got) {
				t.Fatalf("TruncateUTF8(%q, %d) produced invalid UTF-8: %q", tc.in, tc.maxBytes, got)
			}
			if tc.maxBytes > 0 && len(got) > tc.maxBytes {
				t.Fatalf("len(got) = %d > maxBytes %d", len(got), tc.maxBytes)
			}
			if !strings.HasPrefix(tc.in, got) {
				t.Fatalf("got %q is not a prefix of %q", got, tc.in)
			}
		})
	}
}

func TestAcceptsJSON(t *testing.T) {
	t.Parallel()

	cases := []struct {
		accept string
		want   bool
	}{
		{"", true},
		{"application/json", true},
		{"application/json, text/event-stream", true},
		{"text/event-stream, application/json;q=0.9", true},
		{"*/*", true},
		{"application/*", true},
		{"text/html, application/xhtml+xml", false},
		{"text/event-stream", false},
		{"application/json;q=0", false},
		{"*/*;q=0", false},
	}

	for _, tc := range cases {
		t.Run(tc.accept, func(t *testing.T) {
			t.Parallel()
			if got := AcceptsJSON(tc.accept); got != tc.want {
				t.Errorf("AcceptsJSON(%q) = %v, want %v", tc.accept, got, tc.want)
			}
		})
	}
}

func TestNegotiateProtocolVersion(t *testing.T) {
	t.Parallel()

	for _, v := range []string{"2025-11-25", "2025-06-18", "2025-03-26"} {
		if got := NegotiateProtocolVersion(v); got != v {
			t.Errorf("NegotiateProtocolVersion(%q) = %q, want %q", v, got, v)
		}
	}
	if got := NegotiateProtocolVersion("2099-01-01"); got != ProtocolVersionLatest {
		t.Errorf("NegotiateProtocolVersion(unknown) = %q, want %q", got, ProtocolVersionLatest)
	}
	if got := NegotiateProtocolVersion(""); got != ProtocolVersionLatest {
		t.Errorf("NegotiateProtocolVersion(empty) = %q, want %q", got, ProtocolVersionLatest)
	}
}

func TestHandlerFramingAndProtocol(t *testing.T) {
	t.Parallel()

	newLocalHandler := func(enabled bool) *Handler {
		return NewHandler(Deps{
			Config: config.Config{
				Mode:       config.ModeLocal,
				MCPEnabled: enabled,
			},
			Version: "0.3.0-test",
		})
	}

	doPost := func(t *testing.T, h http.Handler, body []byte, hdrs map[string]string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "http://localhost:8025/mcp", bytes.NewReader(body))
		req.Host = "localhost:8025"
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hdrs {
			if v == "" {
				req.Header.Del(k)
			} else {
				req.Header.Set(k, v)
			}
		}
		ctx := auth.WithPrincipal(req.Context(), auth.LocalPrincipal())
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req.WithContext(ctx))
		return rec
	}

	t.Run("disabled returns 403 feature_disabled", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(false), []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}`), nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", rec.Code)
		}
		if !strings.Contains(rec.Body.String(), `"feature_disabled"`) {
			t.Errorf("body = %s, want feature_disabled", rec.Body.String())
		}
	})

	t.Run("non-json Content-Type returns 415", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{}`), map[string]string{"Content-Type": "text/plain"})
		if rec.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("status = %d, want 415", rec.Code)
		}
	})

	t.Run("incompatible Accept returns 406", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}`), map[string]string{"Accept": "text/html"})
		if rec.Code != http.StatusNotAcceptable {
			t.Fatalf("status = %d, want 406", rec.Code)
		}
	})

	t.Run("unsupported MCP-Protocol-Version returns 400", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}`), map[string]string{"MCP-Protocol-Version": "1999-01-01"})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
	})

	t.Run("body exceeding 64 KiB returns 413", func(t *testing.T) {
		t.Parallel()
		big := []byte(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"` + strings.Repeat("a", MaxRequestBodyBytes+100) + `"}}`)
		rec := doPost(t, newLocalHandler(true), big, nil)
		if rec.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("status = %d, want 413", rec.Code)
		}
	})

	t.Run("batching array rejected with -32600", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`[{"jsonrpc":"2.0","id":1,"method":"ping"}]`), nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
		var out jsonrpcResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if out.Error == nil || out.Error.Code != codeInvalidRequest {
			t.Fatalf("error = %+v, want -32600", out.Error)
		}
	})

	t.Run("null id rejected with -32600", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":null,"method":"ping"}`), nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
		var out jsonrpcResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.Error == nil || out.Error.Code != codeInvalidRequest {
			t.Fatalf("error = %+v, want -32600", out.Error)
		}
	})

	t.Run("trailing JSON data rejected with -32700", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}{"extra":1}`), nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
		var out jsonrpcResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.Error == nil || out.Error.Code != codeParseError {
			t.Fatalf("error = %+v, want -32700", out.Error)
		}
	})

	t.Run("notifications return 202 with empty body", func(t *testing.T) {
		t.Parallel()
		for _, method := range []string{"notifications/initialized", "notifications/cancelled"} {
			rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","method":"`+method+`"}`), nil)
			if rec.Code != http.StatusAccepted {
				t.Fatalf("%s status = %d, want 202", method, rec.Code)
			}
			if rec.Body.Len() != 0 {
				t.Errorf("%s body = %q, want empty", method, rec.Body.String())
			}
			if cc := rec.Header().Get("Cache-Control"); cc != "private, no-store" {
				t.Errorf("Cache-Control = %q, want private, no-store", cc)
			}
		}
	})

	t.Run("initialize negotiates version and returns instructions", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":"init-1","method":"initialize","params":{"protocolVersion":"2025-06-18"}}`), map[string]string{
			"Accept":               "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-06-18",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		var out struct {
			JSONRPC string           `json:"jsonrpc"`
			ID      string           `json:"id"`
			Result  initializeResult `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if out.ID != "init-1" || out.Result.ProtocolVersion != "2025-06-18" {
			t.Fatalf("unexpected initialize result: %+v", out)
		}
		if out.Result.ServerInfo.Name != "mailcubby" || out.Result.ServerInfo.Version != "0.3.0-test" {
			t.Errorf("serverInfo = %+v", out.Result.ServerInfo)
		}
		if !strings.Contains(strings.ToLower(out.Result.Instructions), "untrusted") {
			t.Errorf("instructions missing untrusted-data warning: %q", out.Result.Instructions)
		}
	})

	t.Run("tools/list returns all 8 read-only tools with expected annotations", func(t *testing.T) {
		t.Parallel()
		// FR-125: verify all 8 v1 read-only MCP tools and per-tool idempotentHint.
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var out struct {
			Result toolsListResult `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		wantIdempotent := map[string]bool{
			"list_projects":          true,
			"list_messages":          true,
			"get_message":            true,
			"wait_for_message":       false,
			"get_message_links":      true,
			"get_message_html_check": true,
			"get_message_headers":    true,
			"get_message_html":       true,
		}
		if len(out.Result.Tools) != len(wantIdempotent) {
			t.Fatalf("len(tools) = %d, want %d", len(out.Result.Tools), len(wantIdempotent))
		}
		seen := make(map[string]bool, len(out.Result.Tools))
		for _, tool := range out.Result.Tools {
			wantIdemp, known := wantIdempotent[tool.Name]
			if !known {
				t.Errorf("unexpected tool %q in tools/list", tool.Name)
				continue
			}
			seen[tool.Name] = true
			if !tool.Annotations.ReadOnlyHint || tool.Annotations.DestructiveHint || tool.Annotations.OpenWorldHint || tool.Annotations.IdempotentHint != wantIdemp {
				t.Errorf("tool %s annotations = %+v, want readOnly=true destructive=false openWorld=false idempotent=%v", tool.Name, tool.Annotations, wantIdemp)
			}
		}
		for name := range wantIdempotent {
			if !seen[name] {
				t.Errorf("missing tool %q from tools/list", name)
			}
		}
	})

	t.Run("unknown method returns -32601", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":3,"method":"resources/list"}`), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var out jsonrpcResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.Error == nil || out.Error.Code != codeMethodNotFound {
			t.Fatalf("error = %+v, want -32601", out.Error)
		}
	})

	t.Run("unknown tool returns -32602", func(t *testing.T) {
		t.Parallel()
		rec := doPost(t, newLocalHandler(true), []byte(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"delete_all"}}`), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var out jsonrpcResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if out.Error == nil || out.Error.Code != codeInvalidParams {
			t.Fatalf("error = %+v, want -32602", out.Error)
		}
	})
}
