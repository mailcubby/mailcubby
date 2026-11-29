package mcp

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/oklog/ulid/v2"

	"github.com/mailcubby/mailcubby/internal/compat"
	"github.com/mailcubby/mailcubby/internal/config"
	"github.com/mailcubby/mailcubby/internal/ingest"
)

// FR-125: verify per-principal (4) and global (16) concurrent wait_for_message limits.
func TestWaitLimiterConcurrencyAndRelease(t *testing.T) {
	t.Parallel()

	lim := newWaitLimiter(MaxConcurrentWaitsPerPrincipal, MaxConcurrentWaitsGlobal)

	// Per-principal cap of 4.
	var p1Releases []func()
	for i := range MaxConcurrentWaitsPerPrincipal {
		rel, err := lim.acquire("token:1")
		if err != nil {
			t.Fatalf("acquire #%d failed: %v", i+1, err)
		}
		p1Releases = append(p1Releases, rel)
	}
	if _, err := lim.acquire("token:1"); err == nil {
		t.Fatalf("5th acquire for token:1 succeeded, want per-principal limit error")
	}

	// Idempotent double release only frees 1 slot.
	p1Releases[0]()
	p1Releases[0]()
	relExtra, err := lim.acquire("token:1")
	if err != nil {
		t.Fatalf("acquire after release failed: %v", err)
	}
	if _, err := lim.acquire("token:1"); err == nil {
		t.Fatalf("expected per-principal limit to still block 5th active wait after double release")
	}

	// Fill up to global cap (16) across 4 distinct principals (4 each).
	var allReleases []func()
	allReleases = append(allReleases, p1Releases[1:]...)
	allReleases = append(allReleases, relExtra)
	for p := 2; p <= 4; p++ {
		key := fmt.Sprintf("token:%d", p)
		for range MaxConcurrentWaitsPerPrincipal {
			rel, err := lim.acquire(key)
			if err != nil {
				t.Fatalf("acquire(%s) failed: %v", key, err)
			}
			allReleases = append(allReleases, rel)
		}
	}

	// 17th global wait from a brand-new principal must fail.
	if _, err := lim.acquire("token:5"); err == nil {
		t.Fatalf("17th global acquire succeeded, want global limit error")
	}

	// Releasing 1 slot frees space globally.
	allReleases[0]()
	rel5, err := lim.acquire("token:5")
	if err != nil {
		t.Fatalf("acquire(token:5) after global slot freed failed: %v", err)
	}
	rel5()
	for _, r := range allReleases[1:] {
		r()
	}

	// Concurrent stress under -race.
	var maxObserved atomic.Int64
	var current atomic.Int64
	var wg sync.WaitGroup
	for g := range 32 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			key := fmt.Sprintf("token:%d", id%6)
			for range 50 {
				rel, acqErr := lim.acquire(key)
				if acqErr != nil {
					continue
				}
				cur := current.Add(1)
				for {
					prev := maxObserved.Load()
					if cur <= prev || maxObserved.CompareAndSwap(prev, cur) {
						break
					}
				}
				current.Add(-1)
				rel()
			}
		}(g)
	}
	wg.Wait()
	if maxObserved.Load() > MaxConcurrentWaitsGlobal {
		t.Errorf("observed %d concurrent waits, exceeds global cap %d", maxObserved.Load(), MaxConcurrentWaitsGlobal)
	}
}

// FR-125: verify wait_for_message timeout cap honors min(60, MAILCUBBY_API_WAIT_MAX_TIMEOUT).
func TestMaxWaitSecondsCap(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name    string
		apiWait time.Duration
		wantMax int
	}{
		{name: "default 120s caps at 60s", apiWait: 120 * time.Second, wantMax: 60},
		{name: "zero defaults to 120s -> 60s", apiWait: 0, wantMax: 60},
		{name: "shorter api wait 15s wins", apiWait: 15 * time.Second, wantMax: 15},
		{name: "exact 60s", apiWait: 60 * time.Second, wantMax: 60},
		{name: "sub-second clamps to 1s", apiWait: 500 * time.Millisecond, wantMax: 1},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			h := NewHandler(Deps{
				Config: config.Config{
					Mode:              config.ModeLocal,
					MCPEnabled:        true,
					APIWaitMaxTimeout: tc.apiWait,
				},
			})
			if got := h.maxWaitSeconds(); got != tc.wantMax {
				t.Errorf("maxWaitSeconds() = %d, want %d", got, tc.wantMax)
			}
		})
	}
}

// FR-125: verify parseWaitSince accepts empty, "now", ULID, and RFC 3339 timestamps.
func TestParseWaitSince(t *testing.T) {
	t.Parallel()

	id := ulid.Make().String()

	if mode, _, _, err := parseWaitSince(""); err != nil || mode != waitSinceNow {
		t.Errorf("empty since = (%v, %v), want waitSinceNow", mode, err)
	}
	if mode, _, _, err := parseWaitSince("NOW"); err != nil || mode != waitSinceNow {
		t.Errorf("NOW since = (%v, %v), want waitSinceNow", mode, err)
	}
	if mode, gotID, _, err := parseWaitSince(id); err != nil || mode != waitSinceULID || gotID != id {
		t.Errorf("ULID since = (%v, %q, %v), want waitSinceULID", mode, gotID, err)
	}
	if mode, _, ts, err := parseWaitSince("2026-11-28T12:00:00Z"); err != nil || mode != waitSinceTime || ts.IsZero() {
		t.Errorf("RFC3339 since = (%v, %v, %v), want waitSinceTime", mode, ts, err)
	}
	if _, _, _, err := parseWaitSince("not-a-timestamp"); err == nil {
		t.Errorf("invalid since expected error, got nil")
	}
}

// FR-125: verify filterHTMLCheckReport filters by client_family and only_issues
// without mutating the cached compat.Report.
func TestFilterHTMLCheckReport(t *testing.T) {
	t.Parallel()

	report := compat.Report{
		Score: 75.0,
		Summary: compat.ReportSummary{
			SupportedPct:   66.7,
			PartialPct:     16.7,
			UnsupportedPct: 16.6,
			Supported:      4,
			Partial:        1,
			Unsupported:    1,
			FeaturesCount:  2,
		},
		Dataset: compat.DatasetMeta{Source: "caniemail.com", License: "MIT"},
		Clients: []compat.ClientInfo{
			{ID: "gmail.desktop-webmail", Family: "gmail", Name: "Gmail", Weight: 10},
			{ID: "outlook.windows", Family: "outlook", Name: "Outlook Classic", Weight: 8},
			{ID: "outlook.outlook-com", Family: "outlook", Name: "Outlook.com", Weight: 8},
		},
		Features: []compat.FeatureResult{
			{
				Slug:     "css-grid",
				Title:    "CSS Grid",
				Category: "css",
				Count:    1,
				Summary:  compat.FeatureSummary{Supported: 1, Partial: 1, Unsupported: 1},
				Support: []compat.ClientSupport{
					{ClientID: "gmail.desktop-webmail", Status: compat.StatusSupported},
					{ClientID: "outlook.windows", Status: compat.StatusUnsupported, Notes: []string{"Not supported"}},
					{ClientID: "outlook.outlook-com", Status: compat.StatusPartial},
				},
			},
			{
				Slug:     "html-p",
				Title:    "<p> element",
				Category: "html",
				Count:    3,
				Summary:  compat.FeatureSummary{Supported: 3},
				Support: []compat.ClientSupport{
					{ClientID: "gmail.desktop-webmail", Status: compat.StatusSupported},
					{ClientID: "outlook.windows", Status: compat.StatusSupported},
					{ClientID: "outlook.outlook-com", Status: compat.StatusSupported},
				},
			},
		},
	}

	// Default: all families, only_issues=true -> returns only css-grid.
	allIssues := filterHTMLCheckReport("shop", "01JTEST", report, "all", true)
	if !allIssues.UntrustedContent || allIssues.Notice == "" {
		t.Fatalf("expected untrusted_content envelope")
	}
	if len(allIssues.Features) != 1 || allIssues.Features[0].Slug != "css-grid" {
		t.Fatalf("all + only_issues=true features = %+v, want only css-grid", allIssues.Features)
	}
	if allIssues.IssuesCount != 1 || allIssues.Summary.FeaturesCount != 2 {
		t.Errorf("issues_count=%d features_count=%d, want 1 and 2", allIssues.IssuesCount, allIssues.Summary.FeaturesCount)
	}

	// Gmail only with only_issues=true: both features are supported in Gmail -> 0 issues, score 100.
	gmailOnly := filterHTMLCheckReport("shop", "01JTEST", report, "gmail", true)
	if len(gmailOnly.Clients) != 1 || gmailOnly.Clients[0].ID != "gmail.desktop-webmail" {
		t.Fatalf("gmail clients = %+v", gmailOnly.Clients)
	}
	if len(gmailOnly.Features) != 0 || gmailOnly.IssuesCount != 0 || gmailOnly.Score != 100.0 {
		t.Errorf("gmail filter = (len=%d issues=%d score=%.1f), want (0, 0, 100.0)", len(gmailOnly.Features), gmailOnly.IssuesCount, gmailOnly.Score)
	}

	// Outlook only with only_issues=false: both features included, css-grid has 1 unsupported + 1 partial.
	outlookAll := filterHTMLCheckReport("shop", "01JTEST", report, "outlook", false)
	if len(outlookAll.Clients) != 2 || len(outlookAll.Features) != 2 {
		t.Fatalf("outlook all = (clients=%d, features=%d), want (2, 2)", len(outlookAll.Clients), len(outlookAll.Features))
	}
	if outlookAll.Features[0].Slug != "css-grid" || outlookAll.Features[0].Summary.Unsupported != 1 || outlookAll.Features[0].Summary.Partial != 1 {
		t.Errorf("outlook top feature = %+v", outlookAll.Features[0])
	}

	// Cached report must remain untouched.
	if len(report.Clients) != 3 || len(report.Features) != 2 || len(report.Features[0].Support) != 3 {
		t.Errorf("cached compat.Report was mutated")
	}
}

// FR-125: verify 64 KiB header cap preserves order and handles oversized headers safely.
func TestCapHeadersBytes(t *testing.T) {
	t.Parallel()

	t.Run("under cap returns all headers unchanged", func(t *testing.T) {
		t.Parallel()
		in := []ingest.Header{
			{Name: "Received", Value: "from hop1"},
			{Name: "Received", Value: "from hop2"},
			{Name: "Subject", Value: "Hello"},
		}
		out, trunc := capHeadersBytes(in)
		if trunc || len(out) != 3 || out[0].Value != "from hop1" || out[1].Value != "from hop2" {
			t.Fatalf("capHeadersBytes = (%d, trunc=%v), want (3, false)", len(out), trunc)
		}
	})

	t.Run("many headers capped at 64 KiB", func(t *testing.T) {
		t.Parallel()
		in := make([]ingest.Header, 0, 200)
		for i := range 200 {
			in = append(in, ingest.Header{
				Name:  fmt.Sprintf("X-Header-%03d", i),
				Value: strings.Repeat("v", 1000),
			})
		}
		out, trunc := capHeadersBytes(in)
		if !trunc || len(out) == 0 || len(out) >= len(in) {
			t.Fatalf("capHeadersBytes = (len=%d, trunc=%v), want truncated subset", len(out), trunc)
		}
		enc, err := marshalNoEscape(out)
		if err != nil {
			t.Fatalf("marshalNoEscape: %v", err)
		}
		if len(enc) > MaxHeadersBytes {
			t.Errorf("encoded headers len = %d, exceeds %d", len(enc), MaxHeadersBytes)
		}
	})

	t.Run("single giant UTF-8 header truncated cleanly within 64 KiB", func(t *testing.T) {
		t.Parallel()
		in := []ingest.Header{
			{Name: "DKIM-Signature", Value: strings.Repeat("café🚀", 20000)},
		}
		out, trunc := capHeadersBytes(in)
		if !trunc || len(out) != 1 {
			t.Fatalf("single giant header = (len=%d, trunc=%v), want (1, true)", len(out), trunc)
		}
		if !utf8.ValidString(out[0].Value) {
			t.Errorf("truncated header value is not valid UTF-8")
		}
		enc, err := marshalNoEscape(out)
		if err != nil {
			t.Fatalf("marshalNoEscape: %v", err)
		}
		if len(enc) > MaxHeadersBytes {
			t.Errorf("encoded giant header len = %d, exceeds %d", len(enc), MaxHeadersBytes)
		}
	})
}
