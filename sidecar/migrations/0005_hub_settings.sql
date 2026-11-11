-- Spec 30: the hub's own switches, changed from the panel without a restart.
-- `mcp_enabled`: the MCP server at /<panel_path>/mcp ('1' on; off when absent).
CREATE TABLE hub_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
