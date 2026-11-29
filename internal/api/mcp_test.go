package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/mailcubby/mailcubby/internal/api"
	"github.com/mailcubby/mailcubby/internal/blob"
	"github.com/mailcubby/mailcubby/internal/clock"
	"github.com/mailcubby/mailcubby/internal/config"
	"github.com/mailcubby/mailcubby/internal/events"
	"github.com/mailcubby/mailcubby/internal/ingest"
	"github.com/mailcubby/mailcubby/internal/mcp"
	"github.com/mailcubby/mailcubby/internal/store"
	"github.com/mailcubby/mailcubby/internal/testutil"
)

func doMCPReq(t *testing.T, h http.Handler, method, path, host string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var bodyReader *bytes.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal mcp body: %v", err)
		}
		bodyReader = bytes.NewReader(b)
	} else {
		bodyReader = bytes.NewReader(nil)
	}
	req := httptest.NewRequestWithContext(t.Context(), method, "http://"+host+path, bodyReader)
	req.Host = host
	req.RemoteAddr = "127.0.0.1:54321"
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func newLocalMCPEnv(t *testing.T, enabled bool) (*api.Server, *store.Store, *ingest.Ingestor, *clock.Fake) {
	t.Helper()
	dataDir := t.TempDir()
	envMap := map[string]string{
		"MAILCUBBY_DATA_DIR": dataDir,
	}
	if !enabled {
		envMap["MAILCUBBY_MCP_ENABLED"] = "false"
	}
	cfg, err := config.Load(func(k string) (string, bool) {
		v, ok := envMap[k]
		return v, ok
	})
	if err != nil {
		t.Fatalf("config.Load: %v", err)
	}
	st := testutil.NewStore(t)
	blobs, err := blob.NewStore(dataDir, cfg.ZstdLevel)
	if err != nil {
		t.Fatalf("blob.NewStore: %v", err)
	}
	clk := clock.NewFake(time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC))
	bus := events.NewBus()
	t.Cleanup(bus.Close)
	ing := ingest.New(st, blobs, clk, bus, nil)
	srv := api.New(cfg, st, blobs, bus, api.Options{
		Version:  "0.3.0-test",
		Clock:    clk,
		Ingestor: ing,
	})
	t.Cleanup(srv.Close)
	return srv, st, ing, clk
}

// ADR 0011, FR-125: local mode lifecycle, anti-DNS-rebinding/Origin protections, HTTP method
// handling (405/404), features.mcp in /meta, and core tools (list_projects, list_messages, get_message).
func TestMCPLocalModeLifecycleAndSecurity(t *testing.T) {
	t.Parallel()

	srv, st, ing, clk := newLocalMCPEnv(t, true)
	h := srv.Handler()

	// GET /api/v1/meta reports features.mcp = true in local mode.
	metaRec := doReq(t, h, http.MethodGet, "/api/v1/meta", nil, nil, nil)
	if metaRec.Code != http.StatusOK {
		t.Fatalf("GET /meta = %d, want 200", metaRec.Code)
	}
	var meta struct {
		Features struct {
			MCP bool `json:"mcp"`
		} `json:"features"`
	}
	if err := json.Unmarshal(metaRec.Body.Bytes(), &meta); err != nil {
		t.Fatalf("unmarshal meta: %v", err)
	}
	if !meta.Features.MCP {
		t.Fatalf("meta.features.mcp = false, want true in local mode")
	}

	proj, err := st.CreateProject(t.Context(), store.CreateProjectParams{
		Slug:     "shop",
		Name:     "Shop",
		Color:    "blue",
		Settings: store.DefaultProjectSettings(),
		Now:      clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}

	// Seed 2 messages (1 with HTML+text+attachment+UTF-8+tags+auth_user, 1 simpler message for pagination/search).
	authUser := "shop-local-user"
	longBody := strings.Repeat("Notice: verification code 482910 — café résumé naïve! 🚀 ", 60) // > 3 KiB UTF-8
	raw1 := "From: Billing <billing@shop.test>\r\n" +
		"To: customer@example.test\r\n" +
		"Subject: Monthly invoice café\r\n" +
		"X-Tags: invoice, urgent\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: multipart/mixed; boundary=\"MIX\"\r\n\r\n" +
		"--MIX\r\n" +
		"Content-Type: multipart/alternative; boundary=\"ALT\"\r\n\r\n" +
		"--ALT\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\n\r\n" +
		longBody + "\r\n" +
		"--ALT\r\n" +
		"Content-Type: text/html; charset=utf-8\r\n\r\n" +
		"<html><body><p>SECRET_RAW_HTML_MARKER</p></body></html>\r\n" +
		"--ALT--\r\n" +
		"--MIX\r\n" +
		"Content-Type: application/pdf\r\n" +
		"Content-Disposition: attachment; filename=\"invoice.pdf\"\r\n\r\n" +
		"%PDF-1.4\r\nBINARY_ATTACHMENT_PAYLOAD_SHOULD_NOT_APPEAR\r\n" +
		"--MIX--\r\n"

	refs1, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "billing@shop.test",
		RcptTo:   []string{"customer@example.test"},
		AuthUser: authUser,
		RemoteIP: "127.0.0.1",
		HELO:     "app.local",
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(raw1))
	if err != nil {
		t.Fatalf("Ingest 1: %v", err)
	}
	msg1ID := refs1[0].ID.String()

	clk.Advance(time.Second)
	refs2, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "alerts@shop.test",
		RcptTo:   []string{"ops@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: alerts@shop.test\r\nTo: ops@example.test\r\nSubject: Second Notice\r\nX-Tags: ops\r\n\r\nDisk usage warning.\r\n",
	))
	if err != nil {
		t.Fatalf("Ingest 2: %v", err)
	}
	msg2ID := refs2[0].ID.String()

	// 1. initialize -> notifications/initialized -> ping -> tools/list.
	initRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": "2025-11-25"},
	}, map[string]string{"Accept": "application/json, text/event-stream"})
	if initRec.Code != http.StatusOK {
		t.Fatalf("initialize status = %d, want 200; body=%s", initRec.Code, initRec.Body.String())
	}
	if !strings.Contains(initRec.Body.String(), `"protocolVersion":"2025-11-25"`) {
		t.Errorf("initialize body = %s", initRec.Body.String())
	}

	notifRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	}, nil)
	if notifRec.Code != http.StatusAccepted || notifRec.Body.Len() != 0 {
		t.Fatalf("notifications/initialized = (%d, %q), want (202, empty)", notifRec.Code, notifRec.Body.String())
	}

	listToolsRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	}, nil)
	if listToolsRec.Code != http.StatusOK || !strings.Contains(listToolsRec.Body.String(), `"list_projects"`) || !strings.Contains(listToolsRec.Body.String(), `"get_message"`) {
		t.Fatalf("tools/list = (%d, %s)", listToolsRec.Code, listToolsRec.Body.String())
	}

	// 2. tools/call list_projects.
	lpRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params":  map[string]any{"name": "list_projects", "arguments": map[string]any{}},
	}, nil)
	if lpRec.Code != http.StatusOK {
		t.Fatalf("list_projects status = %d, want 200", lpRec.Code)
	}
	var lpOut struct {
		Result struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			StructuredContent struct {
				Projects []struct {
					Slug         string `json:"slug"`
					Role         string `json:"role"`
					MessageCount int64  `json:"message_count"`
				} `json:"projects"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(lpRec.Body.Bytes(), &lpOut); err != nil {
		t.Fatalf("unmarshal list_projects: %v", err)
	}
	if lpOut.Result.IsError || len(lpOut.Result.Content) != 1 || len(lpOut.Result.StructuredContent.Projects) != 1 {
		t.Fatalf("unexpected list_projects result: %+v", lpOut)
	}
	if lpOut.Result.StructuredContent.Projects[0].Slug != "shop" || lpOut.Result.StructuredContent.Projects[0].MessageCount != 2 {
		t.Errorf("project = %+v, want slug=shop count=2", lpOut.Result.StructuredContent.Projects[0])
	}

	// 3. tools/call list_messages with pagination (limit=1) and FTS5 search + tag filter.
	lmPage1 := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "list_messages",
			"arguments": map[string]any{"project": "shop", "limit": 1},
		},
	}, nil)
	if lmPage1.Code != http.StatusOK {
		t.Fatalf("list_messages page 1 status = %d", lmPage1.Code)
	}
	var lm1 struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool    `json:"untrusted_content"`
				Notice           string  `json:"notice"`
				NextCursor       *string `json:"next_cursor"`
				Items            []struct {
					ID string `json:"id"`
				} `json:"items"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(lmPage1.Body.Bytes(), &lm1); err != nil {
		t.Fatalf("unmarshal list_messages: %v", err)
	}
	if lm1.Result.IsError || !lm1.Result.StructuredContent.UntrustedContent || lm1.Result.StructuredContent.Notice == "" {
		t.Fatalf("expected untrusted_content envelope: %+v", lm1)
	}
	if len(lm1.Result.StructuredContent.Items) != 1 || lm1.Result.StructuredContent.Items[0].ID != msg2ID || lm1.Result.StructuredContent.NextCursor == nil {
		t.Fatalf("page 1 = %+v, want newest msg2ID with next_cursor", lm1.Result.StructuredContent)
	}

	// Follow cursor to page 2 -> msg1ID.
	lmPage2 := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "list_messages",
			"arguments": map[string]any{"project": "shop", "limit": 1, "cursor": *lm1.Result.StructuredContent.NextCursor},
		},
	}, nil)
	if lmPage2.Code != http.StatusOK || !strings.Contains(lmPage2.Body.String(), msg1ID) {
		t.Fatalf("list_messages page 2 = (%d, %s), want msg1ID", lmPage2.Code, lmPage2.Body.String())
	}

	// Search with diacritic folding + tag operator.
	lmSearch := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "list_messages",
			"arguments": map[string]any{"project": "shop", "query": "cafe has:attachment", "tag": "invoice"},
		},
	}, nil)
	if lmSearch.Code != http.StatusOK || !strings.Contains(lmSearch.Body.String(), msg1ID) || strings.Contains(lmSearch.Body.String(), msg2ID) {
		t.Fatalf("list_messages search = (%d, %s), want only msg1ID", lmSearch.Code, lmSearch.Body.String())
	}

	// 4. tools/call get_message with max_text_bytes truncation, untrusted_content, never marks seen, no raw HTML or binary bytes.
	gmRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      7,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "get_message",
			"arguments": map[string]any{"project": "shop", "id": msg1ID, "max_text_bytes": 1024},
		},
	}, nil)
	if gmRec.Code != http.StatusOK {
		t.Fatalf("get_message status = %d; body=%s", gmRec.Code, gmRec.Body.String())
	}
	gmRaw := gmRec.Body.String()
	if strings.Contains(gmRaw, "SECRET_RAW_HTML_MARKER") {
		t.Errorf("get_message must never return raw HTML")
	}
	if strings.Contains(gmRaw, "BINARY_ATTACHMENT_PAYLOAD_SHOULD_NOT_APPEAR") {
		t.Errorf("get_message must never return binary attachment bytes")
	}
	var gmOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool   `json:"untrusted_content"`
				Notice           string `json:"notice"`
				Message          struct {
					ID            string `json:"id"`
					Seen          bool   `json:"seen"`
					Text          string `json:"text"`
					TextTruncated bool   `json:"text_truncated"`
					Attachments   []struct {
						Filename    string `json:"filename"`
						ContentType string `json:"content_type"`
					} `json:"attachments"`
					Envelope *struct {
						MailFrom string  `json:"mail_from"`
						AuthUser *string `json:"auth_user"`
					} `json:"envelope"`
				} `json:"message"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(gmRec.Body.Bytes(), &gmOut); err != nil {
		t.Fatalf("unmarshal get_message: %v", err)
	}
	sc := gmOut.Result.StructuredContent
	if gmOut.Result.IsError || !sc.UntrustedContent || sc.Notice == "" {
		t.Fatalf("unexpected get_message envelope: %+v", gmOut)
	}
	if !sc.Message.TextTruncated || len(sc.Message.Text) > 1024 || !utf8.ValidString(sc.Message.Text) {
		t.Errorf("text truncation invalid: truncated=%v len=%d validUTF8=%v", sc.Message.TextTruncated, len(sc.Message.Text), utf8.ValidString(sc.Message.Text))
	}
	if sc.Message.Seen {
		t.Errorf("get_message must not mark message seen")
	}
	if len(sc.Message.Attachments) != 1 || sc.Message.Attachments[0].Filename != "invoice.pdf" {
		t.Errorf("attachments = %+v", sc.Message.Attachments)
	}
	if sc.Message.Envelope == nil || sc.Message.Envelope.AuthUser == nil || *sc.Message.Envelope.AuthUser != authUser {
		t.Errorf("local mode envelope = %+v, want auth_user=%q", sc.Message.Envelope, authUser)
	}
	// Verify DB row is still unseen.
	dbMsg, err := st.GetMessageByID(t.Context(), proj.ID, msg1ID)
	if err != nil || dbMsg.Seen {
		t.Fatalf("DB message seen = %v (err=%v), want false", dbMsg.Seen, err)
	}

	// 5. Unsupported HTTP methods on /mcp -> 405 with Allow: POST; subpaths -> JSON 404.
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		rec := doMCPReq(t, h, method, "/mcp", "localhost:8025", nil, nil)
		if rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("%s /mcp status = %d, want 405", method, rec.Code)
		}
		if allow := rec.Header().Get("Allow"); allow != http.MethodPost {
			t.Errorf("%s /mcp Allow = %q, want POST", method, allow)
		}
	}
	subRec := doMCPReq(t, h, http.MethodPost, "/mcp/subpath", "localhost:8025", map[string]any{}, nil)
	if subRec.Code != http.StatusNotFound || !strings.Contains(subRec.Body.String(), `"not_found"`) {
		t.Errorf("POST /mcp/subpath = (%d, %s), want JSON 404", subRec.Code, subRec.Body.String())
	}

	// 6. Anti-DNS-rebinding & Origin protections in local mode.
	for _, tc := range []struct {
		name    string
		host    string
		headers map[string]string
	}{
		{name: "DNS rebinding foreign host", host: "evil.example:8025"},
		{name: "foreign Origin", host: "localhost:8025", headers: map[string]string{"Origin": "https://evil.example"}},
		{name: "Origin null", host: "localhost:8025", headers: map[string]string{"Origin": "null"}},
		{name: "Sec-Fetch-Site cross-site", host: "localhost:8025", headers: map[string]string{"Sec-Fetch-Site": "cross-site"}},
	} {
		rec := doMCPReq(t, h, http.MethodPost, "/mcp", tc.host, map[string]any{"jsonrpc": "2.0", "id": 99, "method": "ping"}, tc.headers)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s: status = %d, want 403; body=%s", tc.name, rec.Code, rec.Body.String())
		}
	}

	// 7. Local mode with MAILCUBBY_MCP_ENABLED=false returns 403 feature_disabled (and meta.features.mcp=false).
	disabledSrv, _, _, _ := newLocalMCPEnv(t, false)
	dMetaRec := doReq(t, disabledSrv.Handler(), http.MethodGet, "/api/v1/meta", nil, nil, nil)
	if !strings.Contains(dMetaRec.Body.String(), `"mcp":false`) {
		t.Errorf("disabled local meta = %s, want mcp:false", dMetaRec.Body.String())
	}
	dRec := doMCPReq(t, disabledSrv.Handler(), http.MethodPost, "/mcp", "localhost:8025", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"}, nil)
	if dRec.Code != http.StatusForbidden || !strings.Contains(dRec.Body.String(), `"feature_disabled"`) {
		t.Errorf("disabled local POST /mcp = (%d, %s), want 403 feature_disabled", dRec.Code, dRec.Body.String())
	}
}

// ADR 0011: server mode defaults to disabled, enforces Bearer-only auth (PermMCP),
// returns 401 with WWW-Authenticate for anonymous callers even without Origin, rejects
// cookies and foreign Origins with 403, and returns 403 feature_disabled when disabled.
func TestMCPServerModeAuthAndFeatureToggle(t *testing.T) {
	t.Parallel()

	const pass = "correct-horse-battery-staple"

	// Default server mode (MAILCUBBY_MCP_ENABLED unset -> false).
	disabledEnv := newServerModeEnv(t)
	dh := disabledEnv.srv.Handler()
	admin := disabledEnv.createUser(t, "admin@mcp.test", "Admin", pass, true, true, false)
	adminCookie, adminCSRF := loginAndGetCSRF(t, dh, admin.Email, pass)
	tokRec := doReq(t, dh, http.MethodPost, "/api/v1/tokens", map[string]any{
		"name": "MCP Token", "scope": "read",
	}, adminCookie, csrfHeaders(adminCSRF))
	var tokOut struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tokOut)

	// /api/v1/meta reports features.mcp = false by default in server mode.
	metaRec := doReq(t, dh, http.MethodGet, "/api/v1/meta", nil, nil, nil)
	if !strings.Contains(metaRec.Body.String(), `"mcp":false`) {
		t.Fatalf("server default meta = %s, want mcp:false", metaRec.Body.String())
	}

	pingPayload := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"}

	// Anonymous without Origin -> 401 + WWW-Authenticate (not 403!).
	anonRec := doReq(t, dh, http.MethodPost, "/mcp", pingPayload, nil, nil)
	if anonRec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous POST /mcp without Origin = %d, want 401; body=%s", anonRec.Code, anonRec.Body.String())
	}
	if wa := anonRec.Header().Get("WWW-Authenticate"); wa != `Bearer realm="mailcubby"` {
		t.Errorf("WWW-Authenticate = %q, want Bearer realm=\"mailcubby\"", wa)
	}

	// Invalid Bearer token -> 401 + WWW-Authenticate.
	badTokRec := doReq(t, dh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
		"Authorization": "Bearer mailcubby_invalidtoken0000000000000000000000000000",
	})
	if badTokRec.Code != http.StatusUnauthorized {
		t.Fatalf("invalid bearer POST /mcp = %d, want 401", badTokRec.Code)
	}

	// Cookie session -> 403 (even with valid Origin + CSRF).
	cookieRec := doReq(t, dh, http.MethodPost, "/mcp", pingPayload, adminCookie, csrfHeaders(adminCSRF))
	if cookieRec.Code != http.StatusForbidden {
		t.Fatalf("cookie POST /mcp = %d, want 403; body=%s", cookieRec.Code, cookieRec.Body.String())
	}

	// Foreign Origin -> 403 (even with valid Bearer token).
	for _, badOrigin := range []string{"https://evil.example", "null"} {
		forRec := doReq(t, dh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
			"Authorization": "Bearer " + tokOut.Token,
			"Origin":        badOrigin,
		})
		if forRec.Code != http.StatusForbidden {
			t.Errorf("Origin=%q POST /mcp = %d, want 403", badOrigin, forRec.Code)
		}
	}

	// Valid Bearer token while disabled -> 403 feature_disabled.
	disTokRec := doReq(t, dh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
		"Authorization": "Bearer " + tokOut.Token,
	})
	if disTokRec.Code != http.StatusForbidden || !strings.Contains(disTokRec.Body.String(), `"feature_disabled"`) {
		t.Fatalf("valid bearer on disabled server = (%d, %s), want 403 feature_disabled", disTokRec.Code, disTokRec.Body.String())
	}

	// Enabled server mode -> valid Bearer succeeds, GET/DELETE return 405 Allow: POST.
	enabledEnv := newServerModeEnvWithOverrides(t, map[string]string{"MAILCUBBY_MCP_ENABLED": "true"})
	eh := enabledEnv.srv.Handler()
	eAdmin := enabledEnv.createUser(t, "admin@mcp2.test", "Admin", pass, true, true, false)
	eCookie, eCSRF := loginAndGetCSRF(t, eh, eAdmin.Email, pass)
	eTokRec := doReq(t, eh, http.MethodPost, "/api/v1/tokens", map[string]any{
		"name": "MCP Enabled Token", "scope": "read",
	}, eCookie, csrfHeaders(eCSRF))
	var eTok struct {
		TokenInfo struct {
			ID int64 `json:"id"`
		} `json:"token_info"`
		Token string `json:"token"`
	}
	_ = json.Unmarshal(eTokRec.Body.Bytes(), &eTok)

	okRec := doReq(t, eh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
		"Authorization": "Bearer " + eTok.Token,
	})
	if okRec.Code != http.StatusOK {
		t.Fatalf("enabled server POST /mcp = %d, want 200; body=%s", okRec.Code, okRec.Body.String())
	}

	// Matching Origin with Bearer also succeeds.
	okOrigRec := doReq(t, eh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
		"Authorization": "Bearer " + eTok.Token,
		"Origin":        testBaseURL,
	})
	if okOrigRec.Code != http.StatusOK {
		t.Fatalf("matching Origin POST /mcp = %d, want 200", okOrigRec.Code)
	}

	// Revoking token immediately returns 401 on the next MCP request (stateless!).
	revRec := doReq(t, eh, http.MethodDelete, "/api/v1/tokens/"+jsonNumber(eTok.TokenInfo.ID), nil, eCookie, csrfHeaders(eCSRF))
	if revRec.Code != http.StatusNoContent {
		t.Fatalf("revoke token = %d, want 204", revRec.Code)
	}
	afterRev := doReq(t, eh, http.MethodPost, "/mcp", pingPayload, nil, map[string]string{
		"Authorization": "Bearer " + eTok.Token,
	})
	if afterRev.Code != http.StatusUnauthorized {
		t.Fatalf("POST /mcp after token revoke = %d, want 401", afterRev.Code)
	}

	// GET and DELETE on /mcp return 405 Allow: POST.
	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		rec := doReq(t, eh, method, "/mcp", nil, nil, nil)
		if rec.Code != http.StatusMethodNotAllowed || rec.Header().Get("Allow") != http.MethodPost {
			t.Errorf("server %s /mcp = (%d, Allow=%q), want (405, POST)", method, rec.Code, rec.Header().Get("Allow"))
		}
	}
}

// ADR 0011, FR-050, FR-066: verify viewer_hide_technical, zero auth_user for all
// API tokens, project-scoped TokenProjectID enforcement, and project.admin_access audit.
func TestMCPServerModeRBACViewerHideTechnicalAndAuthUser(t *testing.T) {
	t.Parallel()

	env := newServerModeEnvWithOverrides(t, map[string]string{"MAILCUBBY_MCP_ENABLED": "true"})
	h := env.srv.Handler()
	const pass = "correct-horse-battery-staple"

	adminUser := env.createUser(t, "admin@rbac.test", "Admin", pass, true, true, false)
	ownerUser := env.createUser(t, "owner@rbac.test", "Owner", pass, false, true, false)
	memberUser := env.createUser(t, "member@rbac.test", "Member", pass, false, false, false)
	viewerUser := env.createUser(t, "viewer@rbac.test", "Viewer", pass, false, false, false)

	// Project 1: viewer_hide_technical = true (default).
	projHide, err := env.store.CreateProject(t.Context(), store.CreateProjectParams{
		Slug: "proj-hide", Name: "Hide Tech", Color: "blue", Settings: store.DefaultProjectSettings(), Now: env.clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject(hide): %v", err)
	}
	// Project 2: viewer_hide_technical = false.
	showSettings := store.DefaultProjectSettings()
	showSettings.ViewerHideTechnical = false
	projShow, err := env.store.CreateProject(t.Context(), store.CreateProjectParams{
		Slug: "proj-show", Name: "Show Tech", Color: "green", Settings: showSettings, Now: env.clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject(show): %v", err)
	}

	for _, p := range []store.Project{projHide, projShow} {
		for _, m := range []struct {
			uid  int64
			role string
		}{
			{ownerUser.ID, "owner"},
			{memberUser.ID, "member"},
			{viewerUser.ID, "viewer"},
		} {
			if _, err := env.store.AddProjectMember(t.Context(), p.ID, m.uid, m.role, env.clk.Now().UTC()); err != nil {
				t.Fatalf("AddProjectMember: %v", err)
			}
		}
	}

	seedWithAuthUser := func(p store.Project) string {
		t.Helper()
		smtpUser := p.Slug + "-secretcred1"
		raw := "From: noreply@example.test\r\n" +
			"To: user@example.test\r\n" +
			"Subject: Technical Check\r\n" +
			"X-Debug-Header: secret-hdr-val\r\n" +
			"MIME-Version: 1.0\r\n" +
			"Content-Type: multipart/alternative; boundary=\"ALT\"\r\n\r\n" +
			"--ALT\r\n" +
			"Content-Type: text/plain; charset=utf-8\r\n\r\n" +
			"Hello world https://example.test/check\r\n" +
			"--ALT\r\n" +
			"Content-Type: text/html; charset=utf-8\r\n\r\n" +
			"<html><head><style>.g{display:grid;}</style></head><body><a href=\"https://example.test/check\">Link</a></body></html>\r\n" +
			"--ALT--\r\n"
		refs, err := env.ing.Ingest(t.Context(), ingest.Envelope{
			MailFrom: "noreply@example.test",
			RcptTo:   []string{"user@example.test"},
			AuthUser: smtpUser,
			RemoteIP: "198.51.100.42",
			HELO:     "mailer.example.test",
		}, []ingest.Target{{ProjectID: p.ID, ProjectSlug: p.Slug}}, strings.NewReader(raw))
		if err != nil {
			t.Fatalf("Ingest(%s): %v", p.Slug, err)
		}
		return refs[0].ID.String()
	}

	msgHideID := seedWithAuthUser(projHide)
	msgShowID := seedWithAuthUser(projShow)

	makeToken := func(u store.User, scope, projectSlug string) string {
		t.Helper()
		c, csrf := loginAndGetCSRF(t, h, u.Email, pass)
		body := map[string]any{"name": u.Name + "-" + scope + "-" + projectSlug, "scope": scope}
		if projectSlug != "" {
			body["project"] = projectSlug
		}
		rec := doReq(t, h, http.MethodPost, "/api/v1/tokens", body, c, csrfHeaders(csrf))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create token(%s, %s, %s) = %d; body=%s", u.Email, scope, projectSlug, rec.Code, rec.Body.String())
		}
		var out struct {
			Token string `json:"token"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Token
	}

	viewerTok := makeToken(viewerUser, "read", "")
	memberReadTok := makeToken(memberUser, "read", "")
	ownerWriteTok := makeToken(ownerUser, "write", "")
	adminWriteTok := makeToken(adminUser, "write", "")
	scopedOwnerTok := makeToken(ownerUser, "read", "proj-hide")

	getMsg := func(token, slug, id string) (map[string]any, bool) {
		t.Helper()
		rec := doReq(t, h, http.MethodPost, "/mcp", map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      "get_message",
				"arguments": map[string]any{"project": slug, "id": id},
			},
		}, nil, map[string]string{"Authorization": "Bearer " + token})
		if rec.Code != http.StatusOK {
			t.Fatalf("get_message status = %d; body=%s", rec.Code, rec.Body.String())
		}
		var out struct {
			Result struct {
				StructuredContent struct {
					Message map[string]any `json:"message"`
				} `json:"structuredContent"`
				IsError bool `json:"isError"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal get_message: %v", err)
		}
		return out.Result.StructuredContent.Message, out.Result.IsError
	}

	// 1. Viewer with viewer_hide_technical=true: envelope & parse_warnings omitted.
	msg, isErr := getMsg(viewerTok, "proj-hide", msgHideID)
	if isErr {
		t.Fatalf("viewer get_message(proj-hide) failed unexpectedly")
	}
	if _, hasEnv := msg["envelope"]; hasEnv {
		t.Errorf("viewer with viewer_hide_technical=true must not see envelope")
	}
	if _, hasWarn := msg["parse_warnings"]; hasWarn {
		t.Errorf("viewer with viewer_hide_technical=true must not see parse_warnings")
	}

	// 2. Viewer with viewer_hide_technical=false: envelope & parse_warnings included, auth_user omitted.
	msg, isErr = getMsg(viewerTok, "proj-show", msgShowID)
	if isErr {
		t.Fatalf("viewer get_message(proj-show) failed unexpectedly")
	}
	envObj, hasEnv := msg["envelope"].(map[string]any)
	if !hasEnv {
		t.Fatalf("viewer with viewer_hide_technical=false should see envelope")
	}
	if _, hasAuthUser := envObj["auth_user"]; hasAuthUser {
		t.Errorf("envelope.auth_user must be omitted for viewer token, got %v", envObj["auth_user"])
	}

	// 3. Member's read token with viewer_hide_technical=true (FR-066): sees envelope & parse_warnings, zero auth_user.
	msg, isErr = getMsg(memberReadTok, "proj-hide", msgHideID)
	if isErr {
		t.Fatalf("member read token get_message(proj-hide) failed unexpectedly")
	}
	envObj, hasEnv = msg["envelope"].(map[string]any)
	if !hasEnv {
		t.Fatalf("member read token should see envelope even when viewer_hide_technical=true (FR-066)")
	}
	if _, hasAuthUser := envObj["auth_user"]; hasAuthUser {
		t.Errorf("envelope.auth_user must be omitted for member read token")
	}

	// 4. Owner write token & Admin write token: sees envelope, STILL omits auth_user (ActionReadSMTP denied to tokens).
	for name, tok := range map[string]string{"owner-write": ownerWriteTok, "admin-write": adminWriteTok} {
		msg, isErr = getMsg(tok, "proj-hide", msgHideID)
		if isErr {
			t.Fatalf("%s get_message failed", name)
		}
		envObj, hasEnv = msg["envelope"].(map[string]any)
		if !hasEnv {
			t.Fatalf("%s missing envelope", name)
		}
		if _, hasAuthUser := envObj["auth_user"]; hasAuthUser {
			t.Errorf("%s must never see envelope.auth_user (ADR 0011)", name)
		}
	}

	// 5. Verify admin implicit access via MCP wrote a project.admin_access audit entry.
	entries, err := env.store.ListAuditEntries(t.Context(), 100)
	if err != nil {
		t.Fatalf("ListAuditEntries: %v", err)
	}
	foundAdminAudit := false
	for _, e := range entries {
		if e.Action == "project.admin_access" && e.ProjectID != nil && *e.ProjectID == projHide.ID {
			foundAdminAudit = true
			break
		}
	}
	if !foundAdminAudit {
		t.Errorf("expected project.admin_access audit entry for implicit admin MCP access")
	}

	// 6. Project-scoped token sees only proj-hide in list_projects and gets "project not found" for proj-show.
	lpRec := doReq(t, h, http.MethodPost, "/mcp", map[string]any{
		"jsonrpc": "2.0", "id": 10, "method": "tools/call",
		"params": map[string]any{"name": "list_projects", "arguments": map[string]any{}},
	}, nil, map[string]string{"Authorization": "Bearer " + scopedOwnerTok})
	if lpRec.Code != http.StatusOK || !strings.Contains(lpRec.Body.String(), "proj-hide") || strings.Contains(lpRec.Body.String(), "proj-show") {
		t.Fatalf("scoped token list_projects = (%d, %s), want only proj-hide", lpRec.Code, lpRec.Body.String())
	}
	_, isErr = getMsg(scopedOwnerTok, "proj-show", msgShowID)
	if !isErr {
		t.Fatalf("scoped token accessing proj-show must fail with project not found")
	}

	// 7. FR-125, FR-066: verify technical gating (viewer_hide_technical) on the 4 inspection tools
	// for viewer tokens vs member read tokens, and verify wait_for_message remains allowed for viewers.
	callTool := func(token, tool string, args map[string]any) (string, bool) {
		t.Helper()
		rec := doReq(t, h, http.MethodPost, "/mcp", map[string]any{
			"jsonrpc": "2.0", "id": 20, "method": "tools/call",
			"params": map[string]any{"name": tool, "arguments": args},
		}, nil, map[string]string{"Authorization": "Bearer " + token})
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d; body=%s", tool, rec.Code, rec.Body.String())
		}
		var out struct {
			Result struct {
				IsError bool `json:"isError"`
			} `json:"result"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Body.String(), out.Result.IsError
	}

	techTools := []string{"get_message_links", "get_message_html_check", "get_message_headers", "get_message_html"}
	for _, tool := range techTools {
		// Viewer with viewer_hide_technical=true -> denied.
		body, failed := callTool(viewerTok, tool, map[string]any{"project": "proj-hide", "id": msgHideID})
		if !failed || !strings.Contains(body, "technical details are hidden") {
			t.Errorf("viewer on proj-hide %s = (isErr=%v, %s), want technical hidden error", tool, failed, body)
		}
		// Viewer with viewer_hide_technical=false -> allowed.
		body, failed = callTool(viewerTok, tool, map[string]any{"project": "proj-show", "id": msgShowID})
		if failed {
			t.Errorf("viewer on proj-show %s failed unexpectedly: %s", tool, body)
		}
		// Member's read token with viewer_hide_technical=true -> allowed (FR-066).
		body, failed = callTool(memberReadTok, tool, map[string]any{"project": "proj-hide", "id": msgHideID})
		if failed {
			t.Errorf("member read token on proj-hide %s failed unexpectedly (FR-066): %s", tool, body)
		}
	}

	// wait_for_message is NOT gated by viewer_hide_technical.
	sincePast := env.clk.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	body, failed := callTool(viewerTok, "wait_for_message", map[string]any{
		"project": "proj-hide",
		"since":   sincePast,
	})
	if failed || !strings.Contains(body, msgHideID) {
		t.Errorf("viewer wait_for_message on proj-hide = (isErr=%v, %s), want msgHideID", failed, body)
	}
}

// ADR 0011: server mode enforces MAILCUBBY_API_RATE_LIMIT per API token on POST /mcp.
func TestMCPServerModeRateLimit(t *testing.T) {
	t.Parallel()

	env := newServerModeEnvWithOverrides(t, map[string]string{
		"MAILCUBBY_MCP_ENABLED":    "true",
		"MAILCUBBY_API_RATE_LIMIT": "3/1m",
	})
	h := env.srv.Handler()
	const pass = "correct-horse-battery-staple"
	user := env.createUser(t, "rlmcp@example.test", "RL MCP", pass, true, true, false)
	c, csrf := loginAndGetCSRF(t, h, user.Email, pass)
	tokRec := doReq(t, h, http.MethodPost, "/api/v1/tokens", map[string]any{
		"name": "MCP RL Token", "scope": "read",
	}, c, csrfHeaders(csrf))
	var tok struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(tokRec.Body.Bytes(), &tok)

	hdrs := map[string]string{"Authorization": "Bearer " + tok.Token}
	ping := map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"}
	for i := range 3 {
		rec := doReq(t, h, http.MethodPost, "/mcp", ping, nil, hdrs)
		if rec.Code != http.StatusOK {
			t.Fatalf("MCP request %d status = %d, want 200", i+1, rec.Code)
		}
	}
	rec := doReq(t, h, http.MethodPost, "/mcp", ping, nil, hdrs)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("4th MCP request status = %d, want 429; body=%s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Errorf("missing Retry-After header on 429")
	}
}

// ADR 0011: 256 KiB total JSON-RPC response cap holds even when max_text_bytes=128 KiB.
func TestMCPResponseSizeCap256KiB(t *testing.T) {
	t.Parallel()

	srv, st, ing, clk := newLocalMCPEnv(t, true)
	proj, err := st.CreateProject(t.Context(), store.CreateProjectParams{
		Slug: "big", Name: "Big", Color: "slate", Settings: store.DefaultProjectSettings(), Now: clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	bigText := strings.Repeat("Hello world — long test line with UTF-8 café résumé! ", 3000) // ~150 KiB UTF-8
	refs, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "a@b.test",
		RcptTo:   []string{"c@d.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: a@b.test\r\nTo: c@d.test\r\nSubject: Large Body\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n"+bigText,
	))
	if err != nil {
		t.Fatalf("Ingest: %v", err)
	}

	rec := doMCPReq(t, srv.Handler(), http.MethodPost, "/mcp", "localhost:8025", map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "get_message",
			"arguments": map[string]any{"project": "big", "id": refs[0].ID.String(), "max_text_bytes": mcp.MaxTextMaxBytes},
		},
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("get_message status = %d, want 200; body=%s", rec.Code, rec.Body.String())
	}
	if rec.Body.Len() > mcp.MaxResponseBodyBytes {
		t.Fatalf("response size = %d, exceeds 256 KiB cap (%d)", rec.Body.Len(), mcp.MaxResponseBodyBytes)
	}
	var out struct {
		Result struct {
			StructuredContent struct {
				Message struct {
					Text          string `json:"text"`
					TextTruncated bool   `json:"text_truncated"`
				} `json:"message"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if out.Result.IsError || !out.Result.StructuredContent.Message.TextTruncated {
		t.Fatalf("expected truncated non-error response: isError=%v truncated=%v", out.Result.IsError, out.Result.StructuredContent.Message.TextTruncated)
	}
	if !utf8.ValidString(out.Result.StructuredContent.Message.Text) {
		t.Errorf("truncated text is not valid UTF-8")
	}
}

func jsonNumber(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
