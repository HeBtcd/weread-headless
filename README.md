<img src="assets/logo.svg" alt="weread-headless" width="64" height="64">

# weread-headless

微信读书（`weread.qq.com` / Agent API Gateway / `i.weread.qq.com`）CLI 与 stdio MCP Server。

| 工具 | 操作 |
| --- | --- |
| `session` | `status`、`login`、`refresh`、`close`、`configure` |
| `gateway` | `call`、`catalog` |
| `reader` | `read`（默认拦截 `POST /web/book/read`，返回正文与 `data-wr-co` 索引）、`locate`、`cache_list`、`cache_clear`、`resolve_encode_id` |
| `mutate` | `add_bookmark`、`update_bookmark`、`remove_bookmark`、`add_review`、`delete_review`、`list_comments`、`add_comment`、`add_to_shelf`、`remove_from_shelf`、`import_book`、`archive_books`、`delete_archive`、`update_progress` |
| `raw` | `web_http`、`client_http`、`gateway_http`、`web_catalog`、`extract_web_catalog`、`client_catalog`、`page_eval`、`cdp` |

资源：`weread://catalog/gateway`、`weread://catalog/web`、`weread://catalog/client`、`weread://chapter/{bookId}/{chapterUid}`。

Node.js `>= 22.11.0`：

```bash
git clone https://github.com/HeBtcd/weread-headless.git && cd weread-headless && npm install
node bin/weread-headless.mjs session login
```

```json
{
  "mcpServers": {
    "weread-headless": { "command": "node", "args": ["/path/to/weread-headless/bin/weread-mcp.mjs"] }
  }
}
```

[MIT](LICENSE)
