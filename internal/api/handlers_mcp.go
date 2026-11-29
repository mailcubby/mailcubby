package api

import "net/http"

// handleMCP serves POST /mcp via internal/mcp.Handler (ADR 0011).
func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	if s.mcpHandler == nil {
		writeError(w, http.StatusForbidden, ErrCodeFeatureDisabled, "MCP endpoint is disabled", nil)
		return
	}
	s.mcpHandler.ServeHTTP(w, r)
}
