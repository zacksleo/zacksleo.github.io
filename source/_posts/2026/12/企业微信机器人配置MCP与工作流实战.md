---
title: 企业微信机器人配置 MCP 与工作流实战：从 tools/list 到业务自动化
date: 2026-12-03 09:55:00
tags: [企业微信, MCP, 工作流, AI 机器人, 自动化]
categories: [企业微信, MCP, AI 工程化]
permalink: /2026/12/03/wecom-mcp-workflow/
description: 从真实故障复盘出发，完整记录企业微信 MCP 插件的协议握手、重复鉴权头、公网端口、outputSchema 与工作流编排。
---

## 前言

这次要做的功能很简单：成员在企业微信机器人里问“本月还剩多少额度”，机器人调用 MCP 工具 `get_personal_usage`，回复总额度、已用额度、剩余额度和 Token 使用量。

真正耗时间的不是查询接口，而是企业微信侧的配置和排障。联调过程中先后遇到了“插件工具获取失败”“调用成功但结果为空”，还查过重复 Authorization、公网端口不通等问题。

基础概念以[企业微信 MCP 文档](https://developer.work.weixin.qq.com/document/path/101763)和 [MCP 规范](https://modelcontextprotocol.io/specification/2025-06-18)为准。本文按实际排查顺序，记录能复现问题的请求、日志和修复方式。

![企业微信机器人、MCP 服务与业务系统架构图](/images/2026/12/wecom-mcp-workflow.svg)

上图是最终跑通的链路：成员发消息，机器人识别意图，个人查询直接调用插件，部门和公司查询进入工作流；插件再把请求转发到 MCP 服务。

---

## 一、先把目标链路定下来

最终调用关系如下：

```text
企业微信成员
  → 智能机器人
  → 个人查询：直接调用插件
  → 部门查询：进入工作流判断权限
  → MCP 插件
  → POST /mcp
  → 额度查询服务
```

这次没有把所有查询都塞给机器人直接判断。个人额度查询比较简单，直接调用插件就够了；部门和企业额度涉及角色判断，放进工作流后更容易固定分支和输出。

| 使用方式 | 这次承担的职责 | 为什么不混用 |
|---|---|---|
| 机器人直接调用插件 | 查询当前用户额度 | 参数少，工具固定，调试成本低 |
| 工作流调用插件 | 部门管理员、企业管理员查询 | 权限和部门范围必须由服务端决定 |
| MCP 插件 | 向企业微信提供工具列表 | 工具定义和实际返回必须一致 |

插件负责“有哪些工具可以调用”，工作流负责“谁能调用、传什么参数、结果怎么展示”。这两件事分开后，排查问题时不会把权限错误误认为 MCP 协议错误。

---

## 二、用三个请求确认服务端可用

企业微信后台报错时，先在一台公网机器上执行 `curl`。不要一上来改机器人提示词，也不要只看 HTTP 200。确认 `initialize`、`tools/list`、`tools/call` 都能返回预期 JSON，后面才有可比较的基线。

先准备环境变量：

```bash
export MCP_URL="https://mcp.example.com/mcp"
export MCP_API_KEY="replace-with-a-long-random-secret"
export USER_SK="sk-replace-with-user-api-key"
```

这里的 `MCP_API_KEY` 只用于企业微信插件鉴权，`USER_SK` 表示实际查询额度的人。两者不要复用。

### 2.1 initialize

```bash
curl -i -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-06-18",
      "capabilities": {},
      "clientInfo": {"name": "wecom-debug", "version": "1.0.0"}
    }
  }'
```

正常响应应包含协议版本和服务信息：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-06-18",
    "capabilities": {
      "tools": {"listChanged": false}
    },
    "serverInfo": {
      "name": "new-api",
      "version": "1.0.0"
    }
  }
}
```

`initialize` 成功只能说明端点能响应。如果请求地址配错，前端静态页面也可能返回 200，但响应类型会是 `text/html`。

### 2.2 tools/list

```bash
curl -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{
    "jsonrpc": "2.0",
    "id": 2,
    "method": "tools/list",
    "params": {}
  }'
```

这次使用的工具定义如下。返回字段必须和 `structuredContent` 保持一致，不要只写一个顶层对象。

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": [
      {
        "name": "get_personal_usage",
        "description": "查询个人额度和 Token 使用情况",
        "inputSchema": {
          "type": "object",
          "properties": {
            "sk": {"type": "string"},
            "period": {
              "type": "string",
              "enum": ["today", "7d", "30d", "current_month"]
            }
          },
          "required": ["sk"],
          "additionalProperties": false
        },
        "outputSchema": {
          "type": "object",
          "properties": {
            "period": {"type": "string"},
            "period_start": {"type": "integer"},
            "period_end": {"type": "integer"},
            "total_quota": {"type": "integer"},
            "remaining_quota": {"type": "integer"},
            "used_quota": {"type": "integer"},
            "prompt_tokens": {"type": "integer"},
            "completion_tokens": {"type": "integer"},
            "total_tokens": {"type": "integer"},
            "unlimited_quota": {"type": "boolean"}
          },
          "required": [
            "period", "period_start", "period_end", "total_quota",
            "remaining_quota", "used_quota", "prompt_tokens",
            "completion_tokens", "total_tokens", "unlimited_quota"
          ],
          "additionalProperties": false
        }
      }
    ]
  }
}
```

`outputSchema` 不是装饰字段。企业微信用它建立输出参数映射；缺少它时，请求可能成功，但机器人侧拿不到业务字段。

### 2.3 tools/call

工具列表正常后，再用真实参数执行一次查询：

```bash
curl -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{
    "jsonrpc": "2.0",
    "id": 3,
    "method": "tools/call",
    "params": {
      "name": "get_personal_usage",
      "arguments": {
        "sk": "sk-user-key",
        "period": "current_month"
      }
    }
  }'
```

返回结果同时包含文本内容和结构化字段：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"period\":\"current_month\",\"total_quota\":1250,\"remaining_quota\":1200,\"used_quota\":50,\"total_tokens\":150}"
      }
    ],
    "structuredContent": {
      "period": "current_month",
      "period_start": 1796054400,
      "period_end": 1798646400,
      "total_quota": 1250,
      "remaining_quota": 1200,
      "used_quota": 50,
      "prompt_tokens": 100,
      "completion_tokens": 50,
      "total_tokens": 150,
      "unlimited_quota": false
    }
  }
}
```

调试时重点看 `structuredContent`。如果这里有完整数据，而企业微信仍显示为空，问题通常在 `outputSchema` 或客户端缓存的工具元数据，不在额度查询 SQL。

**工具调用成功，不代表企业微信能展示结果。**

> 这次“调用成功但结果为空”的直接原因就是缺少 `outputSchema`，不是额度为 0。

---

## 三、在企业微信中添加 MCP 插件

这次创建的插件名是“大模型网关”，描述写的是“查询账号额度信息”。测试环境直接填了带端口号的 MCP 端点：

![企业微信中新建 MCP 插件](/images/2026/12/mcp-create-safe.png)

插件页里比较关键的是 URL、鉴权位置和传输协议。截图中的地址已经打码，格式是 `http://<host>:3000/mcp`，正式环境应换成 HTTPS 域名。

| 配置项 | 这次填写的内容 | 说明 |
|---|---|---|
| 插件名称 | 大模型网关 | 机器人里会按这个名称显示 |
| 插件描述 | 查询账号额度信息 | 帮助模型判断插件用途 |
| 插件 URL | `http://<host>:3000/mcp` | 测试环境；正式环境使用 HTTPS |
| 请求头 | 留空 | 这次没有额外自定义 Header |
| 授权方式 | Service token / API key | 使用企业微信提供的鉴权方式 |
| 位置 | Header | 不使用 Query 传递密钥 |
| Parameter name | `Authorization` | 服务端读取该请求头 |
| Service token/API key | `Bearer <MCP_API_KEY>` | 截图中已打码 |
| 传输协议 | Streamable HTTP | 与服务端实现保持一致 |
| 可使用范围 | 试点成员和部门 | 不直接开放给全员 |

截图里还有一条提示：“不属于企业域名 URL，请求头中将不返回提问者 userId”。这次测试使用的是带端口号的地址，所以没有依赖企业微信自动传递的 `userId`，而是在工具参数里传入 `sk`。如果生产环境要使用 `X-WeCom-User-Id`，插件 URL 应配置为企业域名。

保存后，工具列表成功拉取，三个工具都出现在插件详情里：

![MCP 插件成功拉取三个工具](/images/2026/12/mac-detail.png)

| 工具 | 输入参数 | 用途 |
|---|---|---|
| `get_personal_usage` | `sk`、`period` | 查询个人额度 |
| `list_department_member_usage` | `sk`、`period` | 查询部门成员额度 |
| `get_company_department_usage` | `sk`、`period` | 查询各部门汇总 |

这三个工具都没有让调用者直接传 `department_id`。部门范围由服务端根据 `sk` 对应的用户身份反查，避免部门管理员自己指定其他部门。

工具列表能拉出来，只说明企业微信拿到了工具元数据。字段能不能显示，还要看 `outputSchema` 和 `structuredContent` 是否一致，具体排查见第十一节。

### 3.1 传输密钥和用户 sk 分开

`Authorization` 里放企业微信插件的传输密钥，工具参数里的 `sk` 表示当前查询用户。

服务端先校验传输密钥，再校验 `sk` 对应的用户状态和角色。**同一个 `Authorization` 只保留一处配置。** 密钥管理、Bearer Token 和 OAuth 的通用规范不再展开，可以参考文末的 [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) 与 [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750)。

---

## 四、把插件绑定到机器人

插件创建完成后，在“编辑智能机器人”页的“API/MCP 插件”区域添加具体工具。这次把三个工具都加了进去，同时挂上了三个额度查询工作流：

![编辑智能机器人并绑定插件和工作流](/images/2026/12/robot-create-safe.png)

机器人页里的配置如下：

- 知识：添加了“智能体知识库”。
- 回复设置：截图里两项都未勾选，本次没有限制为仅根据知识回答，也没有开启联网搜索。
- API/MCP 插件：`get_personal_usage`、`get_company_department_usage`、`list_department_member_usage`。
- 工作流：`/token额度查询`、`/部门token额度查询`、`/各部门token额度查询`。
- 可管理成员：测试阶段只开放给指定成员。

保存后，机器人详情页可以看到插件和工作流都已经挂上：

![机器人详情页中的插件和工作流](/images/2026/12/robot-detail.png)

调试时不要一上来就让机器人自由选择全部工具。先用固定测试账号问“本月还剩多少额度”，确认：

1. 机器人会调用 `get_personal_usage`。
2. 服务端收到 `tools/call`。
3. 回复中的额度与 `structuredContent` 一致。
4. 切换工作流后仍能返回同一条查询结果。

个人查询跑通后，再分别测试部门管理员和企业管理员账号。

---

## 五、实际工作流：/token额度查询

个人额度工作流的结构很简单：开始 → 调用 MCP 工具 → 大模型整理结果 → 结束。

![token 额度查询工作流画布](/images/2026/12/workflow-create-1.png)

开始节点接收三个参数：

| 参数 | 来源 | 用途 |
|---|---|---|
| `query` | 工作流传入的文本消息 | 保留用户原始问题 |
| `userid` | 企业微信侧用户身份 | 后续映射内部账号 |
| `sk` | 用户输入 | 调用额度查询工具 |

这个工作流没有直接使用 `userid` 作为 `sk`。截图中的 `sk` 是自定义参数，类型为 String，并设为必填。

MCP 插件节点选择 `get_personal_usage`，参数映射如下：

![MCP 插件节点的参数映射](/images/2026/12/workflow-create-2.png)

- `period` 固定为 `current_month`。
- `sk` 引用开始节点的 `{{开始.sk}}`。
- 输出名称为 `response`，类型为 Object。

接着由“大模型问答”节点读取插件输出。截图里的模型是「DeepSeek · 快速回答」，Temperature 为 `0.5`。

![大模型问答节点的提示词配置](/images/2026/12/workflow-create-3.png)

实际使用的系统提示词是：

```text
返回用户额度使用情况，以markdown列表输出，输出结果精简
```

用户提示词是：

```text
根据new-api MCP返回结果 {{大模型网关-get_personal_usage.response}}，解析出用户使用额度情况，注意单位转换
```

最后把大模型输出接到结束节点。工作流跑通后，机器人只需要负责接收问题和展示结果，额度查询以及参数映射都放在工作流里完成。

### 5.1 部门和公司查询怎么扩展

机器人页里还挂了两条工作流：

- `/部门token额度查询`
- `/各部门token额度查询`

这两条工作流可以先复用个人查询的结构，只替换插件节点和权限判断。部门管理员仍需传 `sk`，部门范围由服务端根据身份反查；企业管理员查询公司汇总时，再进入 `get_company_department_usage`。

### 5.2 输出格式保持简单

大模型节点只负责排版，不重新计算额度。额度、Token 数量和单位换算都以 MCP 返回值为准。输出示例保持精简：

```text
本月额度使用情况
- 总额度：1,250
- 已使用：50
- 剩余：1,200
- 输入 Token：100
- 输出 Token：50
- 总 Token：150
```

---

## 六、身份参数在请求里怎么放

一次个人查询请求的核心结构如下：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "get_personal_usage",
    "arguments": {
      "sk": "sk-user-key",
      "period": "current_month"
    }
  }
}
```

`Authorization` 只放传输密钥，`arguments.sk` 只放用户身份。不要在请求体里传入 `role: root`、用户名或部门名称，这些值应由服务端根据 `sk` 或 `X-WeCom-User-Id` 解析。

这次服务端实际执行了以下检查：

1. 校验 `Authorization: Bearer <MCP_API_KEY>`。
2. 校验 `sk` 对应的用户状态。
3. 读取用户角色和组织关系。
4. 根据角色决定可查询范围。
5. 记录脱敏后的调用日志。
6. 返回展示值，不返回内部 raw 额度。

### 6.1 部门管理员为什么不传 department_id

部门管理员查询本部门时，`department_id` 应从调用者绑定关系反查。工具参数可以保留该字段给企业管理员使用，但不能让部门管理员自己指定其他部门。

服务端输入校验至少要覆盖：

- `period` 只能是约定枚举值。
- `sk` 必须是启用状态。
- 部门管理员只能查询自己绑定的部门。
- 企业管理员查看全公司数据时仍要校验角色。

这些判断必须写在服务端。机器人提示词只能影响模型行为，不能代替权限校验。

> 排查时先问一句：服务端到底有没有收到请求？没有请求，后面的 JSON-RPC、Schema 和提示词都不用看。

---

## 七、部署到公网

测试阶段可以用 HTTP，正式环境应使用 HTTPS。下面是这次使用的 Compose 和 Nginx 配置。

### 7.1 Docker Compose

```yaml
services:
  mcp-server:
    image: your-registry/mcp-server:latest
    restart: unless-stopped
    env_file:
      - .env
    environment:
      MCP_PATH: /mcp
      LOG_LEVEL: info
    ports:
      - "127.0.0.1:3000:3000"
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health"]
      interval: 30s
      timeout: 5s
      retries: 3
```

`.env` 不提交到仓库：

```bash
MCP_API_KEY=replace-with-random-secret
DATABASE_URL=postgres://user:password@db:5432/app
```

### 7.2 Nginx 反向代理

```nginx
server {
    listen 443 ssl http2;
    server_name mcp.example.com;

    ssl_certificate     /etc/letsencrypt/live/mcp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/mcp.example.com/privkey.pem;

    client_max_body_size 1m;

    location /mcp {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
    }

    location /health {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

配置完以后，从另一台公网机器执行：

```bash
curl -i -sS https://mcp.example.com/mcp \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

确认返回 JSON，而不是登录页、CDN 拦截页或 502。Nginx 的完整配置项见[官方文档](https://nginx.org/en/docs/)。

---

## 八、故障一：`/mcp/sse` 返回了前端页面

第一次联调时，插件 URL 填成了：

```text
http://mcp.example.com:3000/mcp/sse
```

服务端实际只注册了 `POST /mcp`。站点还有前端静态页面兜底路由，所以请求 `/mcp/sse` 时拿到了 `200 text/html`，企业微信随后提示“插件工具获取失败”。

排查时不能只看状态码，还要看响应类型：

```bash
curl -i -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
```

如果响应里出现 `Content-Type: text/html`，说明请求没有进入 MCP 处理器。把插件 URL 改回 `https://mcp.example.com/mcp` 后重新拉取工具。

这个故障的关键证据是：企业微信提示工具获取失败，但服务端没有对应的 `/mcp` 请求；同时用 `/mcp/sse` 手工请求又能拿到 HTML。

---

## 九、故障二：Authorization 被重复发送

企业微信插件页面同时有“请求头”和“授权方式”两个区域。如果两处都配置 `Authorization`，最终可能发送两份相同的头：

```http
Authorization: Bearer <MCP_API_KEY>
Authorization: Bearer <MCP_API_KEY>
```

也可能被客户端合并成：

```http
Authorization: Bearer Bearer <MCP_API_KEY>
```

早期服务端只读取第一个 Header，并且只接受一个 `Bearer` 前缀，于是返回了 401。修复后，服务端会遍历所有认证头，兼容重复的 Bearer 前缀，同时继续做精确密钥比较：

```go
func mcpAuthorizationMatches(headers []string, expectedKey string) bool {
    for _, header := range headers {
        for candidate := range strings.SplitSeq(header, ",") {
            parts := strings.Fields(candidate)
            hasBearer := false
            for len(parts) > 0 && strings.EqualFold(parts[0], "Bearer") {
                hasBearer = true
                parts = parts[1:]
            }
            if hasBearer && len(parts) == 1 &&
                constantTimeSecretEqual(parts[0], expectedKey) {
                return true
            }
        }
    }
    return false
}
```

服务端日志的差异很直接：

```text
POST /mcp 401 Unauthorized
POST /mcp 200 OK
```

客户端仍然只建议保留一处鉴权配置。服务端的兼容逻辑是处理历史配置和不同客户端行为，不是鼓励同时填两个地方。

---

## 十、故障三：企业微信请求根本没到服务器

这类问题最容易误判。后台提示工具获取失败，但 MCP 服务日志里完全没有请求。

当时的证据是：

- 企业微信本地日志显示连续 16 次调用 `createAgentPlugin`。
- 这些请求在浏览器层全部返回 HTTP 200。
- 同期 MCP 服务端没有收到任何 `POST /mcp`。
- 从另外两台公网服务器测试 `mcp.example.com:3000`，TCP 全部超时。
- 只有办公网出口 IP 能访问该端口。

说明失败发生在企业微信云端发出 HTTP 请求之前。原因不是 MCP Key、JSON-RPC 或 Authorization，而是**安全组或上游网络没有放行端口**。**链路是否打通，以服务端日志为准。**

在不同网络环境检查 TCP：

```bash
for port in 22 80 443 3000; do
  if timeout 3 bash -c "</dev/tcp/mcp.example.com/$port" 2>/dev/null; then
    echo "port $port open"
  else
    echo "port $port timeout"
  fi
done
```

服务端也可以临时抓包：

```bash
sudo tcpdump -nn -s0 -A 'tcp port 3000'
```

只在本机执行 `curl` 成功，不能证明企业微信云端可以访问。端口放行后，服务端开始看到来自腾讯云出口 IP 的请求，链路才真正打通。

```text
POST /mcp 200  initialize
POST /mcp 202  notifications/initialized
POST /mcp 200  tools/list 或 tools/call
```

---

## 十一、故障四：调用成功但结果为空

最后一个问题最隐蔽。企业微信已经成功调用工具，但机器人回复“返回结果为空”，服务端实际上已经返回了完整数据。

用 MCP SDK 复现调用，可以得到类似结果：

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"period\":\"current_month\",\"total_quota\":25000000,\"remaining_quota\":25000000,\"used_quota\":0,\"total_tokens\":0}"
    }
  ],
  "structuredContent": {
    "period": "current_month",
    "period_start": 1796054400,
    "period_end": 1796204927,
    "total_quota": 25000000,
    "remaining_quota": 25000000,
    "used_quota": 0,
    "prompt_tokens": 0,
    "completion_tokens": 0,
    "total_tokens": 0,
    "unlimited_quota": false
  }
}
```

根因是工具定义只有 `inputSchema`，没有 `outputSchema`。企业微信依据工具输出定义建立字段映射；输出定义缺失时，工具虽然被调用，但业务字段没有显示出来。

修复前后的差异如下：

| 检查项 | 修复前 | 修复后 |
|---|---|---|
| `tools/list[0].outputSchema` | 缺失 | 包含全部返回字段 |
| `structuredContent` | 有数据 | 有数据 |
| 企业微信字段映射 | 空 | 可见 |
| 机器人回复 | 调用成功但为空 | 可读取额度与 Token |

**修改 Schema 后一定要让企业微信重新拉取工具列表。** 仅重启 MCP 服务不够，通常还需要重新打开插件、刷新工具列表并保存，或者删除插件后重新添加。

---

## 十二、发布前检查

正式开放给成员前，按下面的顺序检查：

1. `initialize` 返回合法 JSON-RPC 响应。
2. `tools/list` 返回非空工具列表。
3. 每个工具都有 `inputSchema` 和 `outputSchema`。
4. `outputSchema` 的字段名、类型与 `structuredContent` 一致。
5. 修改 Schema 后已刷新企业微信插件元数据。
6. 插件 URL 是完整端点，响应类型是 JSON。
7. Authorization 只保留一处配置。
8. 从外部网络确认 443 端口可达。
9. 普通成员、部门管理员和企业管理员的权限分别验证。
10. 服务端日志能记录请求 ID、工具名、状态码和耗时。

最后用普通成员账号做一次完整验收：

```bash
curl -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{
    "jsonrpc": "2.0",
    "id": 10,
    "method": "tools/call",
    "params": {
      "name": "get_personal_usage",
      "arguments": {"sk": "sk-member-key", "period": "current_month"}
    }
  }'
```

重点核对以下几点：

- 普通成员不能查询部门数据。
- 部门管理员只能看到自己绑定的部门。
- 企业管理员才能查看全公司汇总。
- 总额度、已用额度和剩余额度能够对账。
- Token 数量与业务日志一致。
- 错误提示不会泄露其他部门或用户信息。

---

## 十三、总结

这次联调最花时间的四个问题，分别出在路由、鉴权、网络和工具元数据上：

- `/mcp/sse` 没有对应的 MCP 路由，企业微信拿到的是 HTML。
- Authorization 重复发送，服务端早期只接受一个 Bearer。
- 安全组没有放行端口，企业微信请求根本没到服务器。
- 工具缺少 `outputSchema`，调用成功但字段映射为空。

排查顺序可以固定为：先看服务端有没有收到请求，再看响应类型和状态码，然后验证 `tools/list`，最后核对 `outputSchema` 和 `structuredContent`。这样比反复修改提示词有效得多。

下一篇会继续记录如何把额度查询结果做成企业微信消息卡片。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

---

## 十四、参考资料

- [企业微信帮助中心：智能机器人如何使用插件](https://open.work.weixin.qq.com/help2/pc/cat?doc_id=21652)
- [企业微信开发者中心：MCP 概述](https://developer.work.weixin.qq.com/document/path/101763)
- [MCP 2025-06-18 规范](https://modelcontextprotocol.io/specification/2025-06-18)
- [MCP Streamable HTTP 传输](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [JSON-RPC 2.0 Specification](https://www.jsonrpc.org/specification)
- [MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [Nginx 官方文档](https://nginx.org/en/docs/)
- [MDN Authorization Header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Authorization)
- [RFC 6750: Bearer Token Usage](https://www.rfc-editor.org/rfc/rfc6750)
- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [Docker Compose 文档](https://docs.docker.com/compose/)
- [少湖说博客归档](https://blog.shaohushuo.com/archives/)