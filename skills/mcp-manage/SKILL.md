---
name: mcp-manage
description: Connect Stella to an MCP server, change or remove one, and diagnose why it is not working. Use when the user wants Stella to use an MCP service, asks to add or edit `mcp.json`, or reports that an MCP server is down, needs sign-in, or its tools are missing.
---

# Manage MCP servers

An MCP server gives Stella a set of external tools: search, source repositories, monitoring, docs. Stella runs them as long-lived child processes or HTTP sessions, shared by every conversation, and exposes their tools only inside `codemode` scripts.

## 1. Where the configuration lives

`<data dir>/mcp.json`, in the shape every MCP client uses:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "description": "Read and write files in the workspace"
    },
    "docs": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" },
      "description": "Search the product documentation"
    }
  }
}
```

Do not guess the path: run `manage` with `mcp_list`, which prints `config <absolute path>` and `log <absolute path>`. Edit that file with `write` or `edit`.

A stdio server uses `command`, `args`, `env`, `cwd`. An HTTP server uses `url`, `headers`, and optionally `oauth`. Both accept:

| Field | Meaning |
|---|---|
| `description` | One sentence on what the server offers. It appears in the system prompt and is used by `searchTools()`. Write one for every server. |
| `enabled` | `false` keeps the entry without connecting. |
| `timeout` | Per-request timeout in seconds. Default 60. |
| `type` | Optional. `command` means stdio, `url` means HTTP. `sse` is rejected: use the server's streamable HTTP endpoint, often `/mcp`. |

Server names use letters, digits, `_`, and `-`. Two names that differ only in `-` and `_` count as the same server and cannot both exist. Tools are named `mcp__<server>__<tool>`.

`env` values, `headers` values, and `oauth.clientSecret` may reference environment variables as `${NAME}`, read from Stella's `.env`. A missing variable makes that server invalid instead of sending an empty secret. `$$` is a literal `$`. Command substitution (`!command`) is not supported.

A relative `cwd` resolves against the data directory, not a conversation's working directory: connections are process-wide.

## 2. What happens after the edit

Stella watches `mcp.json` and reconnects only what changed. No restart, no reload command. The change takes effect on the next turn:

- tools of a new server appear as `mcp__<server>__<tool>` in `codemode` scripts, found with `searchTools()` or `describeTool()`;
- the system prompt gains one line for the server under `<mcp_servers>`, so the model knows it exists;
- a removed or disabled server loses its tools immediately.

Verify with `manage` `mcp_list`: the line for the server reads `connected · N tools`, or `failed: <reason>`, or `needs sign-in`.

## 3. Use the tools

MCP tools are not declared to the model. Reach them from a `codemode` script:

```ts
const hits = await searchTools("github issue");
await describeTool("mcp__github__search_issues");
return await tools.mcp__github__search_issues({ query: "is:open label:bug" });
```

Servers that offer resources are reachable with `list_mcp_resources`, `list_mcp_resource_templates`, and `read_mcp_resource`. Those three tools appear only while a server with resources is connected.

## 4. Diagnose

In order:

1. `manage` with `mcp_list` gives state, tool count, and the first line of the failure.
2. Read the tail of the log file it printed, for example `read <log path>`. It has connection errors and the server's stderr.
3. Common causes:
   - `spawn npx ENOENT`: the command is not on `PATH` for the server process. Use an absolute path, or check that Node/npm is installed in the container.
   - `failed: ...` with an immediate exit: the server program itself crashed. Run the same command in `bash` to see its error.
   - `needs sign-in`: the server wants OAuth, see below.
   - No tools: the server connected but returned an empty tool list, or its name collides with another server.
4. A `description` missing from the entry means the system prompt line has no summary: add one.

## 5. Sign in with OAuth

Remote servers that use OAuth need no token in the config:

```json
{ "mcpServers": { "sentry": { "url": "https://mcp.sentry.dev/mcp", "description": "Errors and releases" } } }
```

When `mcp_list` reports `needs sign-in`, run `manage` with `mcp_login` and the server name. It returns a URL: give it to the user, who approves in a browser and is redirected back to Stella. Then run `mcp_list` again. `mcp_logout` forgets the stored credentials.

Sign-in needs `STELLA_PUBLIC_URL` set to Stella's public address, because the OAuth callback must come back to this server. Without it, run the sign-in from the settings panel instead, or tell the user to set it.

Some servers only accept registrations from known clients, for example Figma. In that case add `oauth.clientName` with a name the server accepts.

Credentials live in `<data dir>/mcp-auth.json`. They are not in `mcp.json`, and they must never be copied into the repository.

## 6. Moving a configuration from another client

| Client | Conversion |
|---|---|
| Claude Desktop, Claude Code, Cursor | Copy the `mcpServers` entry as it is. |
| VS Code | Move the entry out of the top-level `servers` object and replace `${input:...}` with `${NAME}` environment variables. |
| Codex | Convert the `[mcp_servers.<name>]` TOML fields to JSON. |
| OpenCode | `"type": "local"`: put the first item of `command` into `command` and the rest into `args`, rename `environment` to `env`. `"type": "remote"`: use `url`. |

## 7. Rules

- Put secrets in `.env` and reference them as `${NAME}`. Never write a token, a personal host, or a private IP into the repository.
- `mcp.json` lives under the data directory, which is excluded from Git. Keep it that way.
- A stdio server runs a program on this machine with the same rights as Stella. Only add servers the user asked for, and read the command before writing it.
- Do not add a server that duplicates an existing tool with a different name. Check `mcp_list` first.
