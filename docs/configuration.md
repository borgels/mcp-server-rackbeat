# Configuration

How the server connects to Rackbeat, and every setting it reads.

## Access to Rackbeat

The server uses an API key made by an administrator of the Rackbeat account under **Company settings > API** (Indstillinger > API). The key is sent as `Authorization: Bearer <key>` to `https://app.rackbeat.com/api`. A key can be limited to some areas (scopes) when it is made; the tools that need an area the key lacks answer with HTTP 403. Rackbeat allows 480 requests a minute per account; the server waits and retries a read that is throttled.

## Environment variables

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `RACKBEAT_API_KEY` | – | **Required.** API key of the Rackbeat account. |
| `RACKBEAT_BASE_URL` | `https://app.rackbeat.com/api` | Base URL of the API. Must be `https` on `app.rackbeat.com` (loopback `http` is allowed for local mocks). |
| `RACKBEAT_ALLOW_CUSTOM_BASE_URL` | `false` | Allow a base URL on another host than `app.rackbeat.com`. |
| `RACKBEAT_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `RACKBEAT_MAX_CONCURRENCY` | `4` | Maximum concurrent upstream requests. |
| `RACKBEAT_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `RACKBEAT_ENABLE_WRITES` | `false` | Enable the write tools. |
| `RACKBEAT_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `rackbeat_` prefix. |
| `RACKBEAT_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with ids in clear text, free text hashed, duration, status and the caller passed by an embedding host. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-rackbeat`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name rackbeat-mcp -p 127.0.0.1:3000:3000 \
  -e RACKBEAT_API_KEY=<key> \
  -e RACKBEAT_BASE_URL=<base url> \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-rackbeat:latest

claude mcp add --transport http rackbeat http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `RACKBEAT_AUDIT_LOG` into it (e.g. `-v rackbeat-audit:/audit -e RACKBEAT_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.
