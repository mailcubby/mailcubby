package api_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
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

func newLocalMCPEnvWithOverrides(t *testing.T, overrides map[string]string) (*api.Server, *store.Store, *ingest.Ingestor, *events.Bus, *clock.Fake) {
	t.Helper()
	dataDir := t.TempDir()
	envMap := map[string]string{
		"MAILCUBBY_DATA_DIR": dataDir,
	}
	for k, v := range overrides {
		envMap[k] = v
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
	clk := clock.NewFake(time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC))
	bus := events.NewBus()
	t.Cleanup(bus.Close)
	ing := ingest.New(st, blobs, clk, bus, nil)
	srv := api.New(cfg, st, blobs, bus, api.Options{
		Version:  "0.3.0-test",
		Clock:    clk,
		Ingestor: ing,
	})
	t.Cleanup(srv.Close)
	return srv, st, ing, bus, clk
}

func doMCPReqWithContext(ctx context.Context, t *testing.T, h http.Handler, host string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal mcp body: %v", err)
	}
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "http://"+host+"/mcp", bytes.NewReader(b))
	req.Host = host
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func waitForCondition(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("condition not met within 2s")
}

func mcpToolCallPayload(id int, tool string, args map[string]any) map[string]any {
	return map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      tool,
			"arguments": args,
		},
	}
}

// FR-125, FR-078: wait_for_message live delivery, since (ULID & RFC 3339), query
// filtering, fake-clock timeout, timeout_seconds cap min(60, APIWaitMaxTimeout),
// per-principal (4) & global (16) concurrency caps, ctx.Done(), and graceful shutdown.
func TestMCPWaitForMessageLiveTimeoutLimitsAndShutdown(t *testing.T) {
	t.Parallel()

	srv, st, ing, bus, clk := newLocalMCPEnvWithOverrides(t, map[string]string{
		"MAILCUBBY_API_WAIT_MAX_TIMEOUT": "15s",
	})
	h := srv.Handler()

	proj, err := st.CreateProject(t.Context(), store.CreateProjectParams{
		Slug:     "wait-shop",
		Name:     "Wait Shop",
		Color:    "blue",
		Settings: store.DefaultProjectSettings(),
		Now:      clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}

	// 1. Live wait with query filter: skips non-matching email, returns matching email.
	beforeSubs := bus.SubscriberCount()
	beforeTimers := clk.TimerCount()
	waitDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		waitDone <- doMCPReqWithContext(t.Context(), t, h, "localhost:8025",
			mcpToolCallPayload(1, "wait_for_message", map[string]any{
				"project":         "wait-shop",
				"query":           "verification",
				"timeout_seconds": 15,
			}), nil)
	}()
	waitForCondition(t, func() bool {
		return bus.SubscriberCount() > beforeSubs && clk.TimerCount() > beforeTimers
	})

	// Send non-matching message first.
	if _, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "news@shop.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: news@shop.test\r\nTo: user@example.test\r\nSubject: Weekly Newsletter\r\n\r\nUnrelated content.\r\n",
	)); err != nil {
		t.Fatalf("Ingest non-matching: %v", err)
	}
	clk.Advance(time.Second)

	// Send matching message.
	refs, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "auth@shop.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: auth@shop.test\r\nTo: user@example.test\r\nSubject: Your verification code\r\n\r\nCode: 774411\r\n",
	))
	if err != nil {
		t.Fatalf("Ingest matching: %v", err)
	}
	wantID := refs[0].ID.String()

	var liveRec *httptest.ResponseRecorder
	select {
	case liveRec = <-waitDone:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for wait_for_message live response")
	}
	if liveRec.Code != http.StatusOK {
		t.Fatalf("wait_for_message live status = %d; body=%s", liveRec.Code, liveRec.Body.String())
	}
	var liveOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool   `json:"untrusted_content"`
				Notice           string `json:"notice"`
				TimedOut         bool   `json:"timed_out"`
				Message          *struct {
					ID      string `json:"id"`
					Subject string `json:"subject"`
				} `json:"message"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(liveRec.Body.Bytes(), &liveOut); err != nil {
		t.Fatalf("unmarshal live wait: %v", err)
	}
	if liveOut.Result.IsError || !liveOut.Result.StructuredContent.UntrustedContent || liveOut.Result.StructuredContent.TimedOut {
		t.Fatalf("unexpected live wait result: %+v", liveOut)
	}
	if liveOut.Result.StructuredContent.Message == nil || liveOut.Result.StructuredContent.Message.ID != wantID {
		t.Fatalf("live wait message = %+v, want ID %s", liveOut.Result.StructuredContent.Message, wantID)
	}

	// 2. Existing message match with since=<RFC 3339> and since=<older ULID>.
	sinceTS := clk.Now().UTC().Add(-10 * time.Second).Format(time.RFC3339)
	recSinceTS := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(2, "wait_for_message", map[string]any{
			"project": "wait-shop",
			"query":   "verification",
			"since":   sinceTS,
		}), nil)
	if recSinceTS.Code != http.StatusOK || !strings.Contains(recSinceTS.Body.String(), wantID) || !strings.Contains(recSinceTS.Body.String(), `"timed_out":false`) {
		t.Fatalf("wait since RFC3339 = (%d, %s), want %s", recSinceTS.Code, recSinceTS.Body.String(), wantID)
	}

	// Send one more message after wantID and wait with since=wantID.
	clk.Advance(time.Second)
	refs2, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "auth@shop.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: auth@shop.test\r\nTo: user@example.test\r\nSubject: Second Event\r\n\r\nBody.\r\n",
	))
	if err != nil {
		t.Fatalf("Ingest second: %v", err)
	}
	wantID2 := refs2[0].ID.String()

	recSinceULID := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(3, "wait_for_message", map[string]any{
			"project": "wait-shop",
			"since":   wantID,
		}), nil)
	if recSinceULID.Code != http.StatusOK || !strings.Contains(recSinceULID.Body.String(), wantID2) {
		t.Fatalf("wait since ULID = (%d, %s), want %s", recSinceULID.Code, recSinceULID.Body.String(), wantID2)
	}

	// 3. Timeout with fake clock returns { timed_out: true, message: null }.
	beforeSubs = bus.SubscriberCount()
	beforeTimers = clk.TimerCount()
	timeoutDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		timeoutDone <- doMCPReqWithContext(t.Context(), t, h, "localhost:8025",
			mcpToolCallPayload(4, "wait_for_message", map[string]any{
				"project":         "wait-shop",
				"timeout_seconds": 5,
			}), nil)
	}()
	waitForCondition(t, func() bool {
		return bus.SubscriberCount() > beforeSubs && clk.TimerCount() > beforeTimers
	})
	clk.Advance(5 * time.Second)

	var timeoutRec *httptest.ResponseRecorder
	select {
	case timeoutRec = <-timeoutDone:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for fake-clock timeout response")
	}
	if timeoutRec.Code != http.StatusOK {
		t.Fatalf("timeout status = %d; body=%s", timeoutRec.Code, timeoutRec.Body.String())
	}
	if !strings.Contains(timeoutRec.Body.String(), `"timed_out":true`) || !strings.Contains(timeoutRec.Body.String(), `"message":null`) {
		t.Errorf("timeout response = %s, want timed_out:true and message:null", timeoutRec.Body.String())
	}

	// 4. Validation: timeout_seconds > min(60, APIWaitMaxTimeout=15s) or <= 0 returns isError: true.
	for _, badTimeout := range []int{0, -1, 16, 61} {
		rec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
			mcpToolCallPayload(5, "wait_for_message", map[string]any{
				"project":         "wait-shop",
				"timeout_seconds": badTimeout,
			}), nil)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"isError":true`) {
			t.Errorf("timeout_seconds=%d = (%d, %s), want isError:true", badTimeout, rec.Code, rec.Body.String())
		}
	}

	// 5. Per-principal concurrency cap (4) + ctx.Done() release under -race.
	baseSubs := bus.SubscriberCount()
	waitCtx, cancelWaits := context.WithCancel(t.Context())
	defer cancelWaits()
	var wg sync.WaitGroup
	for i := range mcp.MaxConcurrentWaitsPerPrincipal {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_ = doMCPReqWithContext(waitCtx, t, h, "localhost:8025",
				mcpToolCallPayload(100+idx, "wait_for_message", map[string]any{
					"project":         "wait-shop",
					"timeout_seconds": 15,
				}), nil)
		}(i)
	}
	waitForCondition(t, func() bool {
		return bus.SubscriberCount() >= baseSubs+mcp.MaxConcurrentWaitsPerPrincipal
	})

	// 5th concurrent wait for the same principal fails immediately with isError: true.
	fifthRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(105, "wait_for_message", map[string]any{
			"project":         "wait-shop",
			"timeout_seconds": 15,
		}), nil)
	if fifthRec.Code != http.StatusOK || !strings.Contains(fifthRec.Body.String(), `"isError":true`) || !strings.Contains(fifthRec.Body.String(), "too many concurrent") {
		t.Fatalf("5th concurrent wait = (%d, %s), want concurrency cap error", fifthRec.Code, fifthRec.Body.String())
	}

	cancelWaits()
	wg.Wait()
	waitForCondition(t, func() bool {
		return bus.SubscriberCount() == baseSubs
	})

	// 6. Graceful shutdown exits an in-flight wait immediately.
	beforeSubs = bus.SubscriberCount()
	shutdownDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		shutdownDone <- doMCPReqWithContext(t.Context(), t, h, "localhost:8025",
			mcpToolCallPayload(200, "wait_for_message", map[string]any{
				"project":         "wait-shop",
				"timeout_seconds": 15,
			}), nil)
	}()
	waitForCondition(t, func() bool {
		return bus.SubscriberCount() > beforeSubs
	})
	srv.BeginShutdown()

	select {
	case shutRec := <-shutdownDone:
		if shutRec.Code != http.StatusOK || !strings.Contains(shutRec.Body.String(), `"isError":true`) || !strings.Contains(shutRec.Body.String(), "shutting down") {
			t.Fatalf("shutdown wait = (%d, %s), want shutting down error", shutRec.Code, shutRec.Body.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("wait_for_message did not exit promptly on BeginShutdown()")
	}
}

// FR-125: verify server-mode global concurrent wait cap (16 across multiple API tokens) under -race.
func TestMCPWaitForMessageGlobalConcurrencyCap(t *testing.T) {
	t.Parallel()

	env := newServerModeEnvWithOverrides(t, map[string]string{
		"MAILCUBBY_MCP_ENABLED": "true",
	})
	h := env.srv.Handler()
	const pass = "correct-horse-battery-staple"

	admin := env.createUser(t, "waitcap@example.test", "Wait Cap", pass, true, true, false)
	proj, err := env.store.CreateProject(t.Context(), store.CreateProjectParams{
		Slug: "cap-proj", Name: "Cap Proj", Color: "blue", Settings: store.DefaultProjectSettings(), Now: env.clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	_ = proj

	cookie, csrf := loginAndGetCSRF(t, h, admin.Email, pass)
	tokens := make([]string, 5)
	for i := range 5 {
		rec := doReq(t, h, http.MethodPost, "/api/v1/tokens", map[string]any{
			"name": fmt.Sprintf("Wait Token %d", i), "scope": "read",
		}, cookie, csrfHeaders(csrf))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create token %d = %d", i, rec.Code)
		}
		var out struct {
			Token string `json:"token"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		tokens[i] = out.Token
	}

	baseSubs := env.bus.SubscriberCount()
	waitCtx, cancel := context.WithCancel(t.Context())
	defer cancel()

	var wg sync.WaitGroup
	// Spawn 16 concurrent waits: 4 per token for tokens[0..3].
	for tokIdx := range 4 {
		for j := range mcp.MaxConcurrentWaitsPerPrincipal {
			wg.Add(1)
			go func(tok string, id int) {
				defer wg.Done()
				_ = doMCPReqWithContext(waitCtx, t, h, "mail.example.test",
					mcpToolCallPayload(id, "wait_for_message", map[string]any{
						"project":         "cap-proj",
						"timeout_seconds": 30,
					}), map[string]string{"Authorization": "Bearer " + tok})
			}(tokens[tokIdx], tokIdx*10+j)
		}
	}
	waitForCondition(t, func() bool {
		return env.bus.SubscriberCount() >= baseSubs+mcp.MaxConcurrentWaitsGlobal
	})

	// 17th wait from a 5th distinct token hits the global cap of 16.
	rec17 := doReq(t, h, http.MethodPost, "/mcp",
		mcpToolCallPayload(999, "wait_for_message", map[string]any{
			"project":         "cap-proj",
			"timeout_seconds": 30,
		}), nil, map[string]string{"Authorization": "Bearer " + tokens[4]})
	if rec17.Code != http.StatusOK || !strings.Contains(rec17.Body.String(), `"isError":true`) || !strings.Contains(rec17.Body.String(), "too many concurrent") {
		t.Fatalf("17th global wait = (%d, %s), want global concurrency cap error", rec17.Code, rec17.Body.String())
	}

	cancel()
	wg.Wait()
	waitForCondition(t, func() bool {
		return env.bus.SubscriberCount() == baseSubs
	})
}

// FR-125: verify wait_for_message end-to-end over real loopback HTTP + SMTP delivery.
func TestMCPWaitForMessageOverRealHTTPAndSMTP(t *testing.T) {
	t.Parallel()

	srv := testutil.StartServer(t, nil)
	beforeSubs := srv.Bus.SubscriberCount()
	beforeTimers := srv.Clock.TimerCount()

	type mcpHTTPResult struct {
		status int
		body   []byte
		err    error
	}
	resCh := make(chan mcpHTTPResult, 1)
	go func() {
		payload, _ := json.Marshal(mcpToolCallPayload(1, "wait_for_message", map[string]any{
			"project":         "default",
			"query":           "magic-link",
			"timeout_seconds": 10,
		}))
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "http://"+srv.HTTPAddr+"/mcp", bytes.NewReader(payload))
		if err != nil {
			resCh <- mcpHTTPResult{err: err}
			return
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := (&http.Client{}).Do(req)
		if err != nil {
			resCh <- mcpHTTPResult{err: err}
			return
		}
		defer func() { _ = resp.Body.Close() }()
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(resp.Body)
		resCh <- mcpHTTPResult{status: resp.StatusCode, body: buf.Bytes()}
	}()

	waitForCondition(t, func() bool {
		return srv.Bus.SubscriberCount() > beforeSubs && srv.Clock.TimerCount() > beforeTimers
	})

	testutil.SendSMTP(t, srv.SMTPAddr, "noreply@example.test", []string{"dev@example.test"},
		[]byte("From: noreply@example.test\r\nTo: dev@example.test\r\nSubject: Your magic-link login\r\n\r\nSign in now.\r\n"))

	select {
	case res := <-resCh:
		if res.err != nil {
			t.Fatalf("POST /mcp wait_for_message failed: %v", res.err)
		}
		if res.status != http.StatusOK || !strings.Contains(string(res.body), `"timed_out":false`) || !strings.Contains(string(res.body), "Your magic-link login") {
			t.Fatalf("unexpected wait response: (%d, %s)", res.status, string(res.body))
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for real HTTP+SMTP wait_for_message")
	}
}

// FR-125, FR-079, FR-120: test get_message_links (strictly offline proof even when
// MAILCUBBY_LINK_CHECK_ENABLED=true + 200-link cap), get_message_html_check,
// get_message_headers (order, filter, 64 KiB cap), and get_message_html (UTF-8 truncation & 256 KiB cap).
func TestMCPInspectionToolsLinksHTMLCheckHeadersHTML(t *testing.T) {
	t.Parallel()

	// Spin up a local HTTP server that counts any incoming requests to PROVE
	// get_message_links never makes outbound HTTP requests even when active
	// link checking is enabled and 127.0.0.0/8 is allowlisted.
	var outboundHits atomic.Int64
	probeSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		outboundHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(probeSrv.Close)

	probeURL, err := url.Parse(probeSrv.URL)
	if err != nil {
		t.Fatalf("parse probe URL: %v", err)
	}
	probePort := probeURL.Port()

	srv, st, ing, _, clk := newLocalMCPEnvWithOverrides(t, map[string]string{
		"MAILCUBBY_LINK_CHECK_ENABLED":       "true",
		"MAILCUBBY_LINK_CHECK_ALLOW_CIDRS":   "127.0.0.0/8",
		"MAILCUBBY_LINK_CHECK_ALLOWED_PORTS": "80,443," + probePort,
	})
	h := srv.Handler()

	proj, err := st.CreateProject(t.Context(), store.CreateProjectParams{
		Slug:     "inspect",
		Name:     "Inspect",
		Color:    "blue",
		Settings: store.DefaultProjectSettings(),
		Now:      clk.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}

	// 1. Rich HTML message with links, CSS Grid (unsupported in Outlook Classic), duplicate Received headers, custom headers.
	rawRich := "Received: from hop1.example.test by mx1.example.test\r\n" +
		"Received: from hop2.example.test by mx2.example.test\r\n" +
		"From: Billing <billing@inspect.test>\r\n" +
		"To: user@example.test\r\n" +
		"Subject: Reset & Layout Check\r\n" +
		"List-Unsubscribe: <https://example.test/unsub>\r\n" +
		"X-Custom-Alpha: first-val\r\n" +
		"X-Custom-Beta: second-val\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: multipart/alternative; boundary=\"ALT\"\r\n\r\n" +
		"--ALT\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\n\r\n" +
		"Plain text link: https://example.test/plain\r\n" +
		"--ALT\r\n" +
		"Content-Type: text/html; charset=utf-8\r\n\r\n" +
		"<html><head><style>.grid{display:grid;}</style></head><body>" +
		"<div class=\"grid\"><p>Café résumé 🚀</p>" +
		"<a href=\"" + probeSrv.URL + "/reset?token=singleuse-123\">Reset password</a>" +
		"<a href=\"javascript:alert(1)\">Bad link</a>" +
		"</div></body></html>\r\n" +
		"--ALT--\r\n"

	refsRich, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "billing@inspect.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(rawRich))
	if err != nil {
		t.Fatalf("Ingest rich: %v", err)
	}
	richID := refsRich[0].ID.String()

	// 2. Text-only message (no HTML part).
	refsText, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "plain@inspect.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: plain@inspect.test\r\nTo: user@example.test\r\nSubject: Text Only\r\n\r\nJust plain text.\r\n",
	))
	if err != nil {
		t.Fatalf("Ingest text-only: %v", err)
	}
	textOnlyID := refsText[0].ID.String()

	// 3. Test get_message_links: extracts all 4 links + warnings, zero outbound HTTP calls!
	linksRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(1, "get_message_links", map[string]any{"project": "inspect", "id": richID}), nil)
	if linksRec.Code != http.StatusOK {
		t.Fatalf("get_message_links status = %d; body=%s", linksRec.Code, linksRec.Body.String())
	}
	var linksOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool   `json:"untrusted_content"`
				Notice           string `json:"notice"`
				Total            int    `json:"total"`
				Truncated        bool   `json:"truncated"`
				Links            []struct {
					URL      string   `json:"url"`
					Sources  []string `json:"sources"`
					Warnings []string `json:"warnings"`
				} `json:"links"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(linksRec.Body.Bytes(), &linksOut); err != nil {
		t.Fatalf("unmarshal get_message_links: %v", err)
	}
	if linksOut.Result.IsError || !linksOut.Result.StructuredContent.UntrustedContent {
		t.Fatalf("unexpected get_message_links result: %+v", linksOut)
	}
	if !strings.Contains(strings.ToLower(linksOut.Result.StructuredContent.Notice), "single-use") {
		t.Errorf("get_message_links notice missing single-use caution: %q", linksOut.Result.StructuredContent.Notice)
	}
	if linksOut.Result.StructuredContent.Total != 4 || len(linksOut.Result.StructuredContent.Links) != 4 || linksOut.Result.StructuredContent.Truncated {
		t.Fatalf("links = (total=%d len=%d trunc=%v), want (4, 4, false)", linksOut.Result.StructuredContent.Total, len(linksOut.Result.StructuredContent.Links), linksOut.Result.StructuredContent.Truncated)
	}
	if outboundHits.Load() != 0 {
		t.Fatalf("SECURITY FAILURE: get_message_links made %d outbound HTTP request(s), want 0", outboundHits.Load())
	}

	// 4. Test get_message_links 200-link cap.
	var manyLinksHTML strings.Builder
	manyLinksHTML.WriteString("<html><body>")
	for i := range 235 {
		fmt.Fprintf(&manyLinksHTML, `<a href="https://example.test/item/%03d">Item %d</a>`, i, i)
	}
	manyLinksHTML.WriteString("</body></html>")
	refsManyLinks, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "bulk@inspect.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: bulk@inspect.test\r\nTo: user@example.test\r\nSubject: Many Links\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"+manyLinksHTML.String(),
	))
	if err != nil {
		t.Fatalf("Ingest many links: %v", err)
	}
	manyLinksRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(2, "get_message_links", map[string]any{"project": "inspect", "id": refsManyLinks[0].ID.String()}), nil)
	var manyOut struct {
		Result struct {
			StructuredContent struct {
				Total     int   `json:"total"`
				Truncated bool  `json:"truncated"`
				Links     []any `json:"links"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(manyLinksRec.Body.Bytes(), &manyOut); err != nil {
		t.Fatalf("unmarshal many links: %v", err)
	}
	if manyOut.Result.IsError || len(manyOut.Result.StructuredContent.Links) != mcp.MaxMCPLinks || manyOut.Result.StructuredContent.Total != 235 || !manyOut.Result.StructuredContent.Truncated {
		t.Errorf("many links = (len=%d total=%d trunc=%v isErr=%v), want (200, 235, true, false)",
			len(manyOut.Result.StructuredContent.Links), manyOut.Result.StructuredContent.Total, manyOut.Result.StructuredContent.Truncated, manyOut.Result.IsError)
	}

	// 5. Test get_message_html_check: default only_issues=true, only_issues=false, client_family, invalid family, text-only error.
	hcDefault := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(3, "get_message_html_check", map[string]any{"project": "inspect", "id": richID}), nil)
	var hcOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool   `json:"untrusted_content"`
				ClientFamily     string `json:"client_family"`
				OnlyIssues       bool   `json:"only_issues"`
				Summary          struct {
					FeaturesCount int `json:"features_count"`
				} `json:"summary"`
				Clients []struct {
					Family string `json:"family"`
				} `json:"clients"`
				Features []struct {
					Slug    string `json:"slug"`
					Summary struct {
						Partial     int `json:"partial"`
						Unsupported int `json:"unsupported"`
					} `json:"summary"`
				} `json:"features"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(hcDefault.Body.Bytes(), &hcOut); err != nil {
		t.Fatalf("unmarshal html check default: %v", err)
	}
	if hcOut.Result.IsError || !hcOut.Result.StructuredContent.UntrustedContent || !hcOut.Result.StructuredContent.OnlyIssues || hcOut.Result.StructuredContent.ClientFamily != "all" {
		t.Fatalf("unexpected html check default: %+v", hcOut)
	}
	if len(hcOut.Result.StructuredContent.Features) == 0 {
		t.Fatalf("expected at least one compatibility issue for CSS Grid")
	}
	for _, f := range hcOut.Result.StructuredContent.Features {
		if f.Summary.Unsupported == 0 && f.Summary.Partial == 0 {
			t.Errorf("only_issues=true returned fully supported feature %q", f.Slug)
		}
	}

	hcOutlook := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(4, "get_message_html_check", map[string]any{
			"project":       "inspect",
			"id":            richID,
			"only_issues":   false,
			"client_family": "outlook",
		}), nil)
	var hcOutlookOut struct {
		Result struct {
			StructuredContent struct {
				ClientFamily string `json:"client_family"`
				OnlyIssues   bool   `json:"only_issues"`
				Clients      []struct {
					Family string `json:"family"`
				} `json:"clients"`
				Features []any `json:"features"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(hcOutlook.Body.Bytes(), &hcOutlookOut); err != nil {
		t.Fatalf("unmarshal html check outlook: %v", err)
	}
	if hcOutlookOut.Result.IsError || hcOutlookOut.Result.StructuredContent.OnlyIssues || hcOutlookOut.Result.StructuredContent.ClientFamily != "outlook" || len(hcOutlookOut.Result.StructuredContent.Clients) == 0 {
		t.Fatalf("unexpected outlook html check: %+v", hcOutlookOut)
	}
	for _, c := range hcOutlookOut.Result.StructuredContent.Clients {
		if c.Family != "outlook" {
			t.Errorf("unexpected client family %q when filtered to outlook", c.Family)
		}
	}
	if len(hcOutlookOut.Result.StructuredContent.Features) < len(hcOut.Result.StructuredContent.Features) {
		t.Errorf("only_issues=false returned fewer features than only_issues=true")
	}

	// Text-only message -> isError: true.
	hcTextOnly := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(5, "get_message_html_check", map[string]any{"project": "inspect", "id": textOnlyID}), nil)
	if hcTextOnly.Code != http.StatusOK || !strings.Contains(hcTextOnly.Body.String(), `"isError":true`) || !strings.Contains(hcTextOnly.Body.String(), "no HTML part") {
		t.Errorf("html check on text-only = (%d, %s), want isError:true no HTML part", hcTextOnly.Code, hcTextOnly.Body.String())
	}

	// Invalid client_family -> isError: true.
	hcBadFam := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(6, "get_message_html_check", map[string]any{"project": "inspect", "id": richID, "client_family": "invalid"}), nil)
	if hcBadFam.Code != http.StatusOK || !strings.Contains(hcBadFam.Body.String(), `"isError":true`) {
		t.Errorf("invalid client_family = (%d, %s), want isError:true", hcBadFam.Code, hcBadFam.Body.String())
	}

	// 6. Test get_message_headers: preserves order, case-insensitive filter, and 64 KiB cap.
	hdrAll := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(7, "get_message_headers", map[string]any{"project": "inspect", "id": richID}), nil)
	var hdrOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool            `json:"untrusted_content"`
				Truncated        bool            `json:"truncated"`
				Headers          []ingest.Header `json:"headers"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(hdrAll.Body.Bytes(), &hdrOut); err != nil {
		t.Fatalf("unmarshal headers: %v", err)
	}
	if hdrOut.Result.IsError || !hdrOut.Result.StructuredContent.UntrustedContent || hdrOut.Result.StructuredContent.Truncated {
		t.Fatalf("unexpected headers result: %+v", hdrOut)
	}
	if len(hdrOut.Result.StructuredContent.Headers) < 2 ||
		hdrOut.Result.StructuredContent.Headers[0].Name != "Received" || !strings.Contains(hdrOut.Result.StructuredContent.Headers[0].Value, "hop1") ||
		hdrOut.Result.StructuredContent.Headers[1].Name != "Received" || !strings.Contains(hdrOut.Result.StructuredContent.Headers[1].Value, "hop2") {
		t.Errorf("headers did not preserve original RFC 5322 order: %+v", hdrOut.Result.StructuredContent.Headers)
	}

	hdrFiltered := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(8, "get_message_headers", map[string]any{"project": "inspect", "id": richID, "filter": "x-custom"}), nil)
	var hdrFiltOut struct {
		Result struct {
			StructuredContent struct {
				Headers []ingest.Header `json:"headers"`
				Total   int             `json:"total"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(hdrFiltered.Body.Bytes(), &hdrFiltOut); err != nil {
		t.Fatalf("unmarshal filtered headers: %v", err)
	}
	if hdrFiltOut.Result.IsError || len(hdrFiltOut.Result.StructuredContent.Headers) != 2 || hdrFiltOut.Result.StructuredContent.Total != 2 {
		t.Fatalf("filtered headers = %+v, want 2 X-Custom-* headers", hdrFiltOut.Result.StructuredContent)
	}

	// Giant headers message (> 80 KiB) -> capped at 64 KiB + truncated: true.
	var bigHdrs strings.Builder
	bigHdrs.WriteString("From: a@b.test\r\nTo: c@d.test\r\nSubject: Many Headers\r\n")
	for i := range 100 {
		fmt.Fprintf(&bigHdrs, "X-Pad-%03d: %s\r\n", i, strings.Repeat("x", 900))
	}
	bigHdrs.WriteString("\r\nBody.\r\n")
	refsBigHdrs, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "a@b.test", RcptTo: []string{"c@d.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(bigHdrs.String()))
	if err != nil {
		t.Fatalf("Ingest big headers: %v", err)
	}
	bigHdrRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(9, "get_message_headers", map[string]any{"project": "inspect", "id": refsBigHdrs[0].ID.String()}), nil)
	var bigHdrOut struct {
		Result struct {
			StructuredContent struct {
				Headers   []ingest.Header `json:"headers"`
				Total     int             `json:"total"`
				Truncated bool            `json:"truncated"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(bigHdrRec.Body.Bytes(), &bigHdrOut); err != nil {
		t.Fatalf("unmarshal big headers: %v", err)
	}
	if bigHdrOut.Result.IsError || !bigHdrOut.Result.StructuredContent.Truncated || len(bigHdrOut.Result.StructuredContent.Headers) >= bigHdrOut.Result.StructuredContent.Total {
		t.Fatalf("expected truncated headers: %+v", bigHdrOut.Result.StructuredContent)
	}
	if bigHdrRec.Body.Len() > mcp.MaxResponseBodyBytes {
		t.Errorf("big headers response = %d bytes, exceeds 256 KiB cap", bigHdrRec.Body.Len())
	}

	// 7. Test get_message_html: raw HTML as text, max_bytes validation, UTF-8 truncation, text-only error, 256 KiB cap.
	bigHTML := "<html><body>" + strings.Repeat("<p>Template block café résumé 🚀 — <b>bold</b></p>", 3000) + "</body></html>" // ~150 KiB UTF-8
	refsBigHTML, err := ing.Ingest(t.Context(), ingest.Envelope{
		MailFrom: "html@inspect.test", RcptTo: []string{"user@example.test"},
	}, []ingest.Target{{ProjectID: proj.ID, ProjectSlug: proj.Slug}}, strings.NewReader(
		"From: html@inspect.test\r\nTo: user@example.test\r\nSubject: Big HTML\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"+bigHTML,
	))
	if err != nil {
		t.Fatalf("Ingest big HTML: %v", err)
	}
	bigHTMLID := refsBigHTML[0].ID.String()

	// Explicit max_bytes=1024 -> UTF-8 safe truncation, untrusted_content: true.
	htmlSmallRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(10, "get_message_html", map[string]any{"project": "inspect", "id": bigHTMLID, "max_bytes": 1024}), nil)
	var htmlSmallOut struct {
		Result struct {
			StructuredContent struct {
				UntrustedContent bool   `json:"untrusted_content"`
				Notice           string `json:"notice"`
				HTML             string `json:"html"`
				Truncated        bool   `json:"truncated"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(htmlSmallRec.Body.Bytes(), &htmlSmallOut); err != nil {
		t.Fatalf("unmarshal get_message_html: %v", err)
	}
	sc := htmlSmallOut.Result.StructuredContent
	if htmlSmallOut.Result.IsError || !sc.UntrustedContent || sc.Notice == "" || !sc.Truncated {
		t.Fatalf("unexpected get_message_html small result: %+v", htmlSmallOut)
	}
	if len(sc.HTML) > 1024 || !utf8.ValidString(sc.HTML) || !strings.HasPrefix(sc.HTML, "<html><body>") {
		t.Errorf("invalid truncated HTML: len=%d validUTF8=%v", len(sc.HTML), utf8.ValidString(sc.HTML))
	}

	// max_bytes=128 KiB still respects total 256 KiB JSON-RPC response cap cleanly.
	htmlMaxRec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(11, "get_message_html", map[string]any{"project": "inspect", "id": bigHTMLID, "max_bytes": mcp.MaxHTMLMaxBytes}), nil)
	if htmlMaxRec.Code != http.StatusOK || htmlMaxRec.Body.Len() > mcp.MaxResponseBodyBytes {
		t.Fatalf("get_message_html max_bytes=128KiB = (%d, %d bytes), exceeds 256 KiB cap", htmlMaxRec.Code, htmlMaxRec.Body.Len())
	}
	var htmlMaxOut struct {
		Result struct {
			StructuredContent struct {
				HTML      string `json:"html"`
				Truncated bool   `json:"truncated"`
			} `json:"structuredContent"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(htmlMaxRec.Body.Bytes(), &htmlMaxOut); err != nil {
		t.Fatalf("unmarshal max html: %v", err)
	}
	if htmlMaxOut.Result.IsError || !htmlMaxOut.Result.StructuredContent.Truncated || !utf8.ValidString(htmlMaxOut.Result.StructuredContent.HTML) {
		t.Errorf("max html result invalid: isError=%v truncated=%v validUTF8=%v", htmlMaxOut.Result.IsError, htmlMaxOut.Result.StructuredContent.Truncated, utf8.ValidString(htmlMaxOut.Result.StructuredContent.HTML))
	}

	// Out-of-range max_bytes and text-only message return isError: true.
	for _, bad := range []int{512, mcp.MaxHTMLMaxBytes + 1} {
		rec := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
			mcpToolCallPayload(12, "get_message_html", map[string]any{"project": "inspect", "id": bigHTMLID, "max_bytes": bad}), nil)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"isError":true`) {
			t.Errorf("max_bytes=%d = (%d, %s), want isError:true", bad, rec.Code, rec.Body.String())
		}
	}
	htmlTextOnly := doMCPReq(t, h, http.MethodPost, "/mcp", "localhost:8025",
		mcpToolCallPayload(13, "get_message_html", map[string]any{"project": "inspect", "id": textOnlyID}), nil)
	if htmlTextOnly.Code != http.StatusOK || !strings.Contains(htmlTextOnly.Body.String(), `"isError":true`) || !strings.Contains(htmlTextOnly.Body.String(), "no HTML part") {
		t.Errorf("get_message_html on text-only = (%d, %s), want isError:true no HTML part", htmlTextOnly.Code, htmlTextOnly.Body.String())
	}
}
