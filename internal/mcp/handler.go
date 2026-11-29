package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/mailcubby/mailcubby/internal/auth"
	"github.com/mailcubby/mailcubby/internal/blob"
	"github.com/mailcubby/mailcubby/internal/clock"
	"github.com/mailcubby/mailcubby/internal/compat"
	"github.com/mailcubby/mailcubby/internal/config"
	"github.com/mailcubby/mailcubby/internal/events"
	"github.com/mailcubby/mailcubby/internal/linkcheck"
	"github.com/mailcubby/mailcubby/internal/store"
)

// LinkExtractor extracts links offline from a stored message blob.
// Defining this narrow interface structurally guarantees internal/mcp can never
// invoke active HTTP link checking (ADR 0011).
type LinkExtractor interface {
	Extract(ctx context.Context, blobPath string) (linkcheck.ExtractResult, error)
}

// HTMLCompatChecker runs offline HTML/CSS compatibility analysis against the
// embedded caniemail dataset (FR-079, ADR 0011).
type HTMLCompatChecker interface {
	Check(ctx context.Context, projectID int64, msgID, blobPath string) (compat.Report, error)
}

// Deps holds dependencies for constructing an MCP Streamable HTTP Handler.
type Deps struct {
	Config            config.Config
	Store             *store.Store
	Blobs             *blob.Store
	Bus               *events.Bus
	ShutdownCh        <-chan struct{}
	LinkExtractor     LinkExtractor
	CompatChecker     HTMLCompatChecker
	Clock             clock.Clock
	Logger            *slog.Logger
	Version           string
	RequestID         func(context.Context) string
	RecordAdminAccess func(ctx context.Context, principal auth.Principal, proj store.Project)
}

// Handler serves POST /mcp implementing Mailcubby's read-only MCP Streamable
// HTTP endpoint (ADR 0011).
type Handler struct {
	cfg               config.Config
	store             *store.Store
	blobs             *blob.Store
	bus               *events.Bus
	shutdownCh        <-chan struct{}
	linkExtractor     LinkExtractor
	compatChecker     HTMLCompatChecker
	clk               clock.Clock
	log               *slog.Logger
	version           string
	requestID         func(context.Context) string
	recordAdminAccess func(ctx context.Context, principal auth.Principal, proj store.Project)
	waits             *waitLimiter
	tools             []toolDefinition
}

// NewHandler constructs a stateless MCP Streamable HTTP handler.
func NewHandler(deps Deps) *Handler {
	clk := deps.Clock
	if clk == nil {
		clk = clock.NewReal()
	}
	log := deps.Logger
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	ver := deps.Version
	if ver == "" {
		ver = "dev"
	}
	reqIDFn := deps.RequestID
	if reqIDFn == nil {
		reqIDFn = func(context.Context) string { return "" }
	}
	h := &Handler{
		cfg:               deps.Config,
		store:             deps.Store,
		blobs:             deps.Blobs,
		bus:               deps.Bus,
		shutdownCh:        deps.ShutdownCh,
		linkExtractor:     deps.LinkExtractor,
		compatChecker:     deps.CompatChecker,
		clk:               clk,
		log:               log,
		version:           ver,
		requestID:         reqIDFn,
		recordAdminAccess: deps.RecordAdminAccess,
		waits:             newWaitLimiter(MaxConcurrentWaitsPerPrincipal, MaxConcurrentWaitsGlobal),
	}
	tools := coreToolDefinitions()
	tools = append(tools, waitToolDefinition(h.maxWaitSeconds()))
	tools = append(tools, inspectionToolDefinitions()...)
	h.tools = tools
	return h
}

// ServeHTTP handles POST /mcp requests. Authentication (PermMCP in server mode)
// is enforced by the API middleware before reaching this handler; transport
// security checks are also enforced here as defense in depth.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")

	// Defense-in-depth transport security checks (ADR 0011 section 3).
	if h.cfg.Mode == config.ModeLocal {
		if err := ValidateLocalRequest(r, h.cfg.BaseURL); err != nil {
			writeHTTPError(w, http.StatusForbidden, "forbidden", err.Error())
			return
		}
	} else {
		if err := ValidateServerOrigin(r, h.cfg.BaseURL); err != nil {
			writeHTTPError(w, http.StatusForbidden, "forbidden", err.Error())
			return
		}
	}

	if !h.cfg.MCPEnabled {
		writeHTTPError(w, http.StatusForbidden, "feature_disabled", "MCP endpoint is disabled")
		return
	}

	if !IsJSONContentType(r.Header.Get("Content-Type")) {
		writeHTTPError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Content-Type must be application/json")
		return
	}

	if !AcceptsJSON(r.Header.Get("Accept")) {
		writeHTTPError(w, http.StatusNotAcceptable, "not_acceptable", "Accept header must allow application/json")
		return
	}

	if protoVer := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version")); protoVer != "" && !IsSupportedProtocolVersion(protoVer) {
		writeHTTPError(w, http.StatusBadRequest, "bad_request", "unsupported MCP-Protocol-Version header")
		return
	}

	if r.Body == nil {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeParseError, "empty request body")
		return
	}
	limited := http.MaxBytesReader(w, r.Body, MaxRequestBodyBytes)
	rawBody, err := io.ReadAll(limited)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeHTTPError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "request body exceeds 64 KiB limit")
			return
		}
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeParseError, "failed to read request body")
		return
	}

	trimmed := bytes.TrimSpace(rawBody)
	if len(trimmed) == 0 {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeParseError, "empty request body")
		return
	}
	// ADR 0011 section 1: reject JSON-RPC batching arrays to prevent rate-limit amplification.
	if trimmed[0] == '[' {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeInvalidRequest, "JSON-RPC batching is not supported")
		return
	}
	if trimmed[0] != '{' {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeInvalidRequest, "request must be a JSON object")
		return
	}

	var req jsonrpcRequest
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	if err := dec.Decode(&req); err != nil {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeParseError, "invalid JSON payload")
		return
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeParseError, "unexpected trailing data after JSON object")
		return
	}

	if req.JSONRPC != "2.0" || strings.TrimSpace(req.Method) == "" {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeInvalidRequest, "invalid JSON-RPC 2.0 request")
		return
	}

	start := h.clk.Now()
	principal := auth.PrincipalFromContext(r.Context())

	// Notifications have no "id" member and receive 202 Accepted with an empty body.
	if len(req.ID) == 0 {
		h.logMCPCall(r.Context(), req.Method, "", 0, start, false, principal)
		w.WriteHeader(http.StatusAccepted)
		return
	}

	if !isValidRequestID(req.ID) {
		writeRPCError(w, http.StatusBadRequest, json.RawMessage("null"), codeInvalidRequest, "request id must be a string or number")
		return
	}

	switch req.Method {
	case "initialize":
		h.handleInitialize(w, r, req, start, principal)
	case "ping":
		h.logMCPCall(r.Context(), req.Method, "", 0, start, false, principal)
		writeRPCResult(w, req.ID, map[string]any{})
	case "tools/list":
		h.logMCPCall(r.Context(), req.Method, "", 0, start, false, principal)
		writeRPCResult(w, req.ID, toolsListResult{Tools: h.tools})
	case "tools/call":
		h.handleToolsCall(w, r, req, start, principal)
	default:
		h.logMCPCall(r.Context(), req.Method, "", 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeMethodNotFound, "method not found")
	}
}

func (h *Handler) handleInitialize(w http.ResponseWriter, r *http.Request, req jsonrpcRequest, start time.Time, principal auth.Principal) {
	var params initializeParams
	if len(bytes.TrimSpace(req.Params)) > 0 {
		if err := json.Unmarshal(req.Params, &params); err != nil {
			h.logMCPCall(r.Context(), req.Method, "", 0, start, true, principal)
			writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "invalid initialize params")
			return
		}
	}

	res := initializeResult{
		ProtocolVersion: NegotiateProtocolVersion(params.ProtocolVersion),
		Capabilities: serverCapabilities{
			Tools: toolsCapability{ListChanged: false},
		},
		ServerInfo: serverInfo{
			Name:    "mailcubby",
			Version: h.version,
		},
		Instructions: serverInstructions,
	}
	h.logMCPCall(r.Context(), req.Method, "", 0, start, false, principal)
	writeRPCResult(w, req.ID, res)
}

func (h *Handler) handleToolsCall(w http.ResponseWriter, r *http.Request, req jsonrpcRequest, start time.Time, principal auth.Principal) {
	var params toolCallParams
	if len(bytes.TrimSpace(req.Params)) == 0 {
		h.logMCPCall(r.Context(), req.Method, "", 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "missing params")
		return
	}
	if err := json.Unmarshal(req.Params, &params); err != nil {
		h.logMCPCall(r.Context(), req.Method, "", 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "invalid tools/call params")
		return
	}

	toolName := strings.TrimSpace(params.Name)
	if toolName == "" {
		h.logMCPCall(r.Context(), req.Method, "", 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "tool name is required")
		return
	}

	argsBytes := bytes.TrimSpace(params.Arguments)
	if len(argsBytes) == 0 || bytes.Equal(argsBytes, []byte("null")) {
		argsBytes = []byte("{}")
	} else if argsBytes[0] != '{' {
		h.logMCPCall(r.Context(), req.Method, toolName, 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "tool arguments must be a JSON object")
		return
	}

	var (
		structured any
		projectID  int64
		toolErr    error
	)

	switch toolName {
	case "list_projects":
		structured, toolErr = h.toolListProjects(r.Context(), principal, argsBytes)
	case "list_messages":
		structured, projectID, toolErr = h.toolListMessages(r.Context(), principal, argsBytes)
	case "get_message":
		structured, projectID, toolErr = h.toolGetMessage(r.Context(), principal, argsBytes)
	case "wait_for_message":
		structured, projectID, toolErr = h.toolWaitForMessage(r.Context(), w, principal, argsBytes)
	case "get_message_links":
		structured, projectID, toolErr = h.toolGetMessageLinks(r.Context(), principal, argsBytes)
	case "get_message_html_check":
		structured, projectID, toolErr = h.toolGetMessageHTMLCheck(r.Context(), principal, argsBytes)
	case "get_message_headers":
		structured, projectID, toolErr = h.toolGetMessageHeaders(r.Context(), principal, argsBytes)
	case "get_message_html":
		structured, projectID, toolErr = h.toolGetMessageHTML(r.Context(), principal, argsBytes)
	default:
		h.logMCPCall(r.Context(), req.Method, toolName, 0, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInvalidParams, "unknown tool: "+toolName)
		return
	}

	if toolErr != nil {
		h.logMCPCall(r.Context(), req.Method, toolName, projectID, start, true, principal)
		if errors.Is(toolErr, context.Canceled) || r.Context().Err() != nil {
			return
		}
		var te *toolUserError
		if errors.As(toolErr, &te) {
			writeRPCResult(w, req.ID, newToolErrorResult(te.msg))
			return
		}
		h.log.Error("mcp tool execution failed",
			"request_id", h.requestID(r.Context()),
			"mcp_tool", toolName,
			"project_id", projectID,
			"error", toolErr,
		)
		writeRPCError(w, http.StatusOK, req.ID, codeInternalError, "internal server error")
		return
	}

	payload, err := marshalToolCallResponse(req.ID, structured)
	if err != nil {
		h.logMCPCall(r.Context(), req.Method, toolName, projectID, start, true, principal)
		writeRPCError(w, http.StatusOK, req.ID, codeInternalError, "failed to encode tool response")
		return
	}

	// Enforce strict 256 KiB total JSON-RPC response cap (ADR 0011 section 5).
	if len(payload) > MaxResponseBodyBytes {
		switch resp := structured.(type) {
		case *getMessageResponse:
			if len(resp.Message.Text) > 0 {
				if shrunk, ok := shrinkGetMessageToFit(req.ID, resp); ok {
					payload = shrunk
				}
			}
		case *getMessageHTMLResponse:
			if len(resp.HTML) > 0 {
				if shrunk, ok := shrinkGetMessageHTMLToFit(req.ID, resp); ok {
					payload = shrunk
				}
			}
		case *getMessageLinksResponse:
			if len(resp.Links) > 0 {
				if shrunk, ok := shrinkGetMessageLinksToFit(req.ID, resp); ok {
					payload = shrunk
				}
			}
		}
	}
	if len(payload) > MaxResponseBodyBytes {
		h.logMCPCall(r.Context(), req.Method, toolName, projectID, start, true, principal)
		writeRPCResult(w, req.ID, newToolErrorResult("tool response exceeded maximum size limit (256 KiB); reduce limit, max_text_bytes, max_bytes, or filter the request"))
		return
	}

	h.logMCPCall(r.Context(), req.Method, toolName, projectID, start, false, principal)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (h *Handler) logMCPCall(ctx context.Context, method, tool string, projectID int64, start time.Time, isErr bool, principal auth.Principal) {
	// ADR 0011 section 5: never log Authorization headers, JSON-RPC arguments,
	// search queries, email bodies, or extracted URLs.
	attrs := []any{
		"request_id", h.requestID(ctx),
		"mcp_method", method,
		"duration_ms", h.clk.Now().Sub(start).Milliseconds(),
		"is_error", isErr,
		"principal", string(principal.Kind),
	}
	if tool != "" {
		attrs = append(attrs, "mcp_tool", tool)
	}
	if projectID > 0 {
		attrs = append(attrs, "project_id", projectID)
	}
	h.log.Info("mcp request", attrs...)
}

func isValidRequestID(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return false
	}
	// Accept JSON strings or finite numbers; reject null, booleans, arrays, objects.
	switch trimmed[0] {
	case '"':
		var s string
		return json.Unmarshal(trimmed, &s) == nil
	case '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
		var n json.Number
		dec := json.NewDecoder(bytes.NewReader(trimmed))
		dec.UseNumber()
		return dec.Decode(&n) == nil
	default:
		return false
	}
}

func newToolErrorResult(msg string) toolCallResult {
	return toolCallResult{
		Content: []toolContent{{Type: "text", Text: msg}},
		IsError: true,
	}
}

func marshalNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

func marshalToolCallResponse(id json.RawMessage, structured any) ([]byte, error) {
	textBytes, err := marshalNoEscape(structured)
	if err != nil {
		return nil, err
	}
	res := toolCallResult{
		Content:           []toolContent{{Type: "text", Text: string(textBytes)}},
		StructuredContent: structured,
	}
	resp := jsonrpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  res,
	}
	return marshalNoEscape(resp)
}

func shrinkGetMessageToFit(id json.RawMessage, resp *getMessageResponse) ([]byte, bool) {
	orig := resp.Message.Text
	lo, hi := 0, len(orig)
	var best []byte
	for lo <= hi {
		mid := lo + (hi-lo)/2
		candidate, _ := TruncateUTF8(orig, mid)
		resp.Message.Text = candidate
		resp.Message.TextTruncated = true
		encoded, err := marshalToolCallResponse(id, resp)
		if err != nil {
			return nil, false
		}
		if len(encoded) <= MaxResponseBodyBytes {
			best = encoded
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	if best == nil {
		resp.Message.Text = orig
		return nil, false
	}
	return best, true
}

func writeRPCResult(w http.ResponseWriter, id json.RawMessage, result any) {
	payload, err := marshalNoEscape(jsonrpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  result,
	})
	if err != nil {
		writeRPCError(w, http.StatusInternalServerError, id, codeInternalError, "failed to encode response")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func writeRPCError(w http.ResponseWriter, httpStatus int, id json.RawMessage, code int, message string) {
	if len(bytes.TrimSpace(id)) == 0 {
		id = json.RawMessage("null")
	}
	payload, err := marshalNoEscape(jsonrpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: &jsonrpcError{
			Code:    code,
			Message: message,
		},
	})
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"internal error"}}`))
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(httpStatus)
	_, _ = w.Write(payload)
}

func writeHTTPError(w http.ResponseWriter, status int, code, message string) {
	payload, err := marshalNoEscape(httpErrorEnvelope{
		Error: httpErrorBody{
			Code:    code,
			Message: message,
		},
	})
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(payload)
}
