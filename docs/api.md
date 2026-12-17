# API and MCP

Everything Signalbox does goes through the hub's HTTP API. Scripts and AI agents can use it with a token.

## API tokens

Settings → **API tokens** makes a token for a script or an agent, shown once. A **read-only** token sees status, the controller's live data (traffic, connections, logs) and the configuration with every password, key and token-bearing URL hidden, without shoes' own messages and recent log lines, which can quote one; an **admin** token can change the configuration as you can, but can't manage tokens or your password. The hub stores only a hash, and History names the token that made a change.

```bash
curl -H "Authorization: Bearer shp_…" https://hub.example:8443/<panel-path>/api/v1/status
```

For monitoring, `api/v1/status` has shoes' state, how it last stopped by itself (`shoes.last_exit`, with how many times in 24 hours) and how many certificates expired or will soon, and `api/v1/certificates` each certificate with its dates and last failed renewal. A read-only token is enough for both. To see more of what shoes does, an admin token can `PUT` `{"level": "info"}` to `api/v1/settings/log-level` (and `error` to go back); no connection drops. `api/v1/logs/recent` gives an admin token the last lines shoes wrote, up to 1,000, each with its time and level.

`api/v1/openapi.json` describes every route of the hub's API (OpenAPI 3.1); load it into any OpenAPI viewer or client generator.

## MCP server

Settings → **MCP server** lets AI agents manage the hub through the Model Context Protocol. Turn it on, make a token, and give your MCP client the endpoint and the token; the section shows a configuration to copy:

```json
{ "mcpServers": { "shoes": { "type": "http", "url": "https://hub.example:8443/<panel-path>/mcp",
  "headers": { "Authorization": "Bearer shp_…" } } } }
```

An agent gets two tools and sends JavaScript to them, which the hub runs in a sandbox that can reach nothing but the hub's own operations. `read` can't change anything, so you can let your client run it without asking; `execute` can, and needs an admin token. With a read-only token an agent also gets none of shoes' own words, its logs or why it stopped, as over HTTP: shoes can quote a value typed wrong by hand. An agent never sees a password, key or token over MCP, and each change it makes is checked by shoes, recorded in History under the token's name, and can be undone by restoring a revision.
