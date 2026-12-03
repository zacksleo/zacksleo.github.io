---
title: 企业微信机器人配置 MCP 与工作流实战：从 tools/list 到业务自动化
date: 2026-12-03 09:55:00
tags: [企业微信, MCP, 工作流, AI 机器人, 自动化]
categories: [企业微信, MCP, AI 工程化]
permalink: /2026/12/03/wecom-mcp-workflow/
---

## 前言

欢迎访问[少湖说博客](https://blog.shaohushuo.com/)，这里会持续记录 AI、企业协作平台和工程化实践。

企业微信的智能机器人已经不只是“回答问题”的聊天窗口。通过 **MCP（Model Context Protocol）**，机器人可以调用企业内部系统，完成额度查询、订单检索、审批状态查询、知识库检索等真实业务操作；通过 **工作流**，还可以把这些能力组织成稳定的多步骤流程。

很多团队第一次配置时会遇到同一个问题：明明在 Postman 或服务器上用 `curl` 能访问 MCP 地址，企业微信却提示“插件工具获取失败”。根因通常不在模型，而在 MCP 端点、鉴权方式、JSON-RPC 响应或者输出 Schema 不符合客户端预期。

本文以“企业额度查询机器人”为例，完整讲解从 MCP 服务验收到企业微信插件配置，再到工作流编排、身份校验、部署和安全加固的全过程。

![企业微信机器人、MCP 服务与业务系统架构图](/images/2026/12/wecom-mcp-workflow.svg)

> 上图展示了成员、企业微信智能机器人、MCP 插件、工作流、MCP 服务和业务系统之间的关系。直接调用适合简单问答，工作流适合权限判断和多步骤业务。

---

## 一、先理解企业微信机器人中的三层关系

配置前必须先区分三个概念：**智能机器人**、**插件**和**工作流**。它们不是同一个层次的东西，混在一起排查会让问题变得非常难定位。

### 1.1 智能机器人是入口

智能机器人负责接收成员的自然语言消息，理解用户意图，决定是直接回答，还是调用某个插件或工作流。

例如用户问：

```text
帮我查一下这个月还剩多少额度？
```

机器人需要知道当前用户是谁、应该调用哪个工具、参数如何传递，以及结果应该怎样组织成自然语言。

### 1.2 插件是能力连接器

企业微信智能机器人插件支持 **API** 和 **MCP** 两种类型。MCP 插件与普通 API 插件最大的区别是：MCP 插件可以由企业微信自动拉取工具列表，不需要逐个手工填写工具路径、输入参数和输出参数。

官方文档对这一点写得很清楚：[智能机器人如何使用插件](https://open.work.weixin.qq.com/help2/pc/cat?doc_id=21652)。

### 1.3 工作流是编排层

工作流把开始节点、条件分支、循环、Python 节点和插件节点串联起来。它适合处理“先判断身份，再选择查询工具，最后格式化输出”的复杂流程。

可以直接使用插件，也可以在工作流中使用插件：

| 使用方式 | 适用场景 | 优点 | 风险 |
|---|---|---|---|
| 机器人直接调用插件 | 单工具查询、低复杂度问答 | 配置快，模型自动决策 | 流程不可见，复杂权限容易失控 |
| 工作流调用插件 | 多分支、多步骤、需要固定规则 | 可审计，可复用，流程清晰 | 前期设计成本更高 |
| API 插件 | 单个 REST API | 控制精细 | 每个工具都要手工录入参数 |
| MCP 插件 | 已有 MCP Server 或工具较多 | 自动拉取工具列表 | 需严格符合 MCP 协议 |

> 建议：**个人查询可以直连插件，部门管理员和企业管理员查询一定要放进工作流**。管理员权限的判断必须由服务端完成，不能只靠提示词约束。

---

## 二、准备工作与安全边界

先准备四个对象：

1. 一个公网可访问的 MCP 服务地址，例如 `https://mcp.example.com/mcp`。
2. 一个只用于企业微信集成的传输密钥，例如 `MCP_API_KEY`。
3. 业务侧的调用者 API Key 或企业微信用户身份映射。
4. 一台能访问 MCP 服务的调试机器。

推荐的环境变量如下：

```bash
export MCP_URL="https://mcp.example.com/mcp"
export MCP_API_KEY="replace-with-a-long-random-secret"
export USER_SK="sk-replace-with-user-api-key"
```

不要把传输密钥和用户密钥混为一谈：

- **MCP_API_KEY** 用于证明请求来自企业微信机器人集成。
- **用户 sk** 用于识别本次查询的真实用户。
- **企业微信 X-WeCom-User-Id** 可以用来自动绑定企业通讯录身份。

### 2.1 传输密钥的安全要求

传输密钥应满足以下条件：

- 长度至少 32 个字符，使用密码学安全的随机数生成。
- 只在企业微信插件配置和 MCP 服务中使用。
- 不写入前端、不写入文章、不提交到 Git。
- 支持轮换，轮换时保留短暂的并行窗口。
- 服务端比较密钥时使用常量时间比较。

### 2.2 用户身份的两种方案

企业微信官方文档说明，当插件 URL 配置为企业域名时，系统会自动传递 `X-WeCom-User-Id` 请求头。可以用它完成企业内部身份映射。

| 身份方案 | 传递方式 | 推荐程度 | 说明 |
|---|---|---|---|
| 用户 API Key | 工具参数 `sk` | 兼容性好 | 用户需要提供密钥，必须防止日志泄露 |
| 企业微信用户 ID | `X-WeCom-User-Id` | 企业内推荐 | 服务端映射到业务用户，用户无需输入 sk |
| 两者组合 | Header + 参数 | 高安全场景 | 适合需要二次校验的系统 |

如果暂时使用 `sk` 方案，建议在服务端限制：

- API Key 只能是启用状态。
- 关闭状态的 Key 一律拒绝。
- 配置 IP 白名单时执行校验。
- 记录失败次数，并对异常调用做限流。
- 永远不在响应、日志和错误堆栈中返回完整 Key。

---

## 三、MCP 服务端必须满足的协议契约

企业微信的 MCP 插件配置本质上是一个 MCP 客户端。它需要完成初始化、拉取工具列表和调用工具这三个动作。

最低需要支持：

```text
initialize
tools/list
tools/call
```

协议基础可参考 [MCP 2025-06-18 规范](https://modelcontextprotocol.io/specification/2025-06-18) 和 [Streamable HTTP 传输说明](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)。

### 3.1 端点必须是可 POST 的完整地址

如果你的服务使用 Streamable HTTP，企业微信“插件 URL”通常应填写完整的 MCP 端点：

```text
https://mcp.example.com/mcp
```

不要写成只有域名的基础地址：

```text
https://mcp.example.com
```

除非你的网关明确把根路径重写到 `/mcp`。如果使用 SSE，则要填写能直接访问 SSE 端点的完整路径。

### 3.2 请求体和响应体都必须是 JSON

以下请求是有效的最小 `initialize` 请求：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-06-18",
    "capabilities": {},
    "clientInfo": {
      "name": "wecom-debug",
      "version": "1.0.0"
    }
  }
}
```

常见错误是使用 Postman 或 curl 发送 `POST` 请求却不带请求体，此时服务返回 `Parse error` 是正常的。解析错误不等于地址配置成功，只有完整握手成功才算通过。

### 3.3 工具定义要包含稳定的名称和 Schema

每个工具至少要有：

- 稳定的英文工具名，例如 `get_personal_usage`。
- 清晰的中文或英文描述。
- `inputSchema`，说明参数类型、是否必填。
- `outputSchema`，说明返回结构。
- 稳定的 `structuredContent` 返回。

工具名称不要频繁变化，否则机器人和工作流中的绑定关系可能失效。

---

## 四、第一步：用 curl 验证 MCP 初始化

在进入企业微信后台之前，先在服务器或公网机器上完成验收。这样可以快速区分协议问题和后台配置问题。

### 4.1 发送 initialize 请求

执行下面命令：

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

期望看到 HTTP 200，以及类似下面的结果：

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

> 注意：`initialize` 成功只能证明端点能响应，不代表工具能被企业微信完整拉取。下一步必须继续验证 `tools/list`。

### 4.2 发送 tools/list 请求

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

一个可用的工具列表响应应包含工具名、描述、输入 Schema 和输出 Schema：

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
            "period": {"type": "string", "enum": ["today", "7d", "30d", "current_month"]}
          },
          "required": ["sk"]
        },
        "outputSchema": {
          "type": "object",
          "properties": {
            "total_quota": {"type": "number"},
            "used_quota": {"type": "number"},
            "remaining_quota": {"type": "number"},
            "total_tokens": {"type": "integer"}
          }
        }
      }
    ]
  }
}
```

### 4.3 检查响应头

服务器日志中至少应确认：

```text
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store
```

如果返回 `text/html`、登录页或网关错误页，企业微信就会把结果当成无效工具列表。

> 建议把 `tools/list` 输出复制到本地 JSON 校验器，确认字段完整。协议本身可参考 [JSON-RPC 2.0 规范](https://www.jsonrpc.org/specification)。

---

## 五、第二步：在企业微信中添加 MCP 插件

根据企业微信官方操作说明，插件入口位于“智能机器人应用 - 插件 tab”，MCP 插件会自动拉取工具列表。不同版本的菜单名称可能略有变化，但核心字段一致。

### 5.1 填写插件基础信息

| 配置项 | 示例值 | 注意事项 |
|---|---|---|
| 插件名称 | 企业额度查询 | 便于管理员识别 |
| 插件描述 | 查询个人、部门和企业额度使用情况 | 帮助模型理解用途 |
| 插件 URL | `https://mcp.example.com/mcp` | 必须公网可访问 |
| 传输协议 | Streamable HTTP | 与 MCP 服务端保持一致 |
| 授权方式 | API Key / Service Token | 选择企业微信支持的鉴权方式 |
| 鉴权位置 | Header | 推荐使用请求头 |
| 参数名 | `Authorization` | 与服务端约定一致 |
| 参数值 | `Bearer <MCP_API_KEY>` | 不要把真实值写进文章或代码仓库 |
| 可使用成员 | 试点团队或全部成员 | 先用小范围灰度 |

如果服务端要求额外请求头，可以在“请求头”区域添加。不要手动覆盖 `Host`、`Content-Type` 等由 HTTP 客户端管理的头。

### 5.2 保存并拉取工具

MCP 插件不需要逐个手工添加工具。点击保存后，企业微信会请求工具列表并展示可用的工具。

成功状态应满足：

1. 能看到工具名称。
2. 能看到工具描述。
3. 能看到输入参数和必填标记。
4. 保存后可以被智能机器人选中。
5. 调用时服务端能收到 `tools/call`。

如果页面提示“插件工具获取失败，请检查插件配置”，先不要修改机器人提示词，直接回到 `curl` 和服务器日志排查。

---

## 六、第三步：把插件绑定到智能机器人

创建或编辑智能机器人，在“API/MCP 插件”模块添加刚创建的插件，并选择需要的工具。

### 6.1 最小机器人配置

建议先绑定一个只读工具，例如：

```text
get_personal_usage
```

机器人描述可以写：

```text
当用户查询个人额度时，必须向用户索取 sk 参数，调用 get_personal_usage，并只展示展示值，不构造不存在的额度。
```

### 6.2 工具参数映射

以个人额度查询为例，工作流或机器人需要传递：

| 工具参数 | 来源 | 示例 | 安全要求 |
|---|---|---|---|
| `sk` | 用户输入或身份映射 | `sk-xxxx` | 只用于当前请求，不写日志 |
| `period` | 用户选择或默认值 | `current_month` | 限制枚举值 |
| `department_id` | 不由部门管理员传入 | 自动解析 | 服务端根据身份绑定部门 |
| `企业微信用户 ID` | `X-WeCom-User-Id` | `E001827` | 服务端映射业务账号 |

部门管理员不需要传 `department_id`。服务端应根据调用者 `sk` 查找其管理的部门，再从该部门读取本周期额度和成员列表。这是**最小权限原则**的直接体现。

### 6.3 返回值只展示用户能理解的信息

额度接口应返回：

- 本周期总额度。
- 已用额度。
- 剩余额度。
- 部门预留额度。
- Token 数量。
- 展示单位、显示类型和汇率换算信息。

不要返回内部 raw 额度、数据库主键映射、完整 API Key 或其他用户信息。展示值和内部计费单位的换算应统一在服务端完成。

---

## 七、第四步：在工作流中编排 MCP

打开智能机器人工作流编辑器，先把主链路搭出来：

```text
开始
  ↓
意图识别
  ↓
身份与权限判断
  ↓
条件分支
  ├─ 个人查询 → get_personal_usage
  ├─ 部门管理员 → list_department_member_usage
  └─ 企业管理员 → get_company_department_usage
  ↓
结果格式化
  ↓
结束
```

### 7.1 节点职责

| 节点 | 职责 | 不允许做的事 |
|---|---|---|
| 开始 | 接收用户输入和企业微信身份 | 直接信任用户填写的角色 |
| 意图识别 | 区分个人、部门、企业查询 | 根据昵称推断管理员 |
| 条件分支 | 根据服务端返回角色分流 | 把角色判断放在前端 |
| 插件 | 调用 MCP 工具 | 暴露内部密钥或 raw 字段 |
| Python/格式化 | 组织自然语言或卡片 | 重新计算服务端额度 |
| 结束 | 返回最终结果 | 返回错误堆栈 |

### 7.2 一个可复用的工作流设计

下面是一个伪配置示例，用于表达节点关系，不代表企业微信可以直接导入的官方格式：

```yaml
workflow:
  name: enterprise-quota-assistant
  start:
    inputs:
      - user_message
      - wecom_user_id
  steps:
    - id: classify
      type: intent
      labels: [personal_usage, department_usage, company_usage]
    - id: authorize
      type: python
      description: 调用内部身份服务，解析角色和部门
    - id: route
      type: condition
      cases:
        - role: employee
          tool: get_personal_usage
        - role: department_admin
          tool: list_department_member_usage
        - role: root
          tool: get_company_department_usage
  output:
    format: markdown
    hide_fields:
      - raw_quota
      - api_key
```

### 7.3 工作流中的插件节点配置

在“添加指定操作”中选择“插件”，再选择 API/MCP 插件和具体工具。把上游输出映射到工具输入时，建议使用固定字段名：

- `sk`
- `period`
- `department_id`（仅企业管理员需要）
- `wecom_user_id`

不要把整段聊天文本直接塞进工具参数。结构化参数能显著降低模型误调用率。

> 工作流的价值不是让模型“更聪明”，而是把权限、分支和输出格式变成可审计的工程约束。

---

## 八、工作流设计：部门额度查询

以部门管理员为例，用户输入可能是：

```text
查询本部门所有成员这个月的额度使用情况
```

工作流应按以下顺序执行：

1. 通过 `sk` 或企业微信用户 ID 识别调用者。
2. 查询调用者的组织角色。
3. 确认调用者是部门管理员。
4. 根据调用者绑定关系查找部门，不允许用户自行指定其他部门。
5. 查询部门本周期总额度、已用额度和剩余额度。
6. 查询部门成员列表和个人用量。
7. 只返回允许展示的字段。
8. 将结果整理为表格或摘要。

### 8.1 部门结果结构

推荐的部门汇总结构如下：

```json
{
  "period": "current_month",
  "period_start": 1796054400,
  "period_end": 1798646400,
  "department": {
    "id": 12,
    "code": "RD",
    "name": "研发部",
    "status": "active"
  },
  "department_quota": {
    "total_quota": 200,
    "used_quota": 50,
    "remaining_quota": 135,
    "reserved_quota": 15,
    "quota_unit": "⭐"
  },
  "members": [
    {
      "user_id": 1001,
      "username": "RD-zhangsan",
      "display_name": "张三",
      "total_quota": 100,
      "used_quota": 30,
      "remaining_quota": 60,
      "total_tokens": 1500
    }
  ]
}
```

### 8.2 输出格式化建议

机器人回复不要直接打印整段 JSON，建议整理成：

```text
研发部 · 本月额度
总额度：200 ⭐
已使用：50 ⭐
剩余：135 ⭐
预留：15 ⭐

成员使用情况：
1. 张三：总额度 100，已用 30，剩余 60，Tokens 1,500
2. 李四：总额度 60，已用 20，剩余 35，Tokens 900
```

格式化在机器人或工作流层完成，但计算必须以 MCP 服务端返回值为准。

---

## 九、用户身份与 sk 参数的正确姿势

`sk` 是用户身份凭证，不是企业微信插件的传输密钥。两者必须分开处理。

### 9.1 错误做法

```json
{
  "Authorization": "Bearer sk-user-key",
  "mcp_key": "sk-user-key",
  "user": "张三",
  "role": "root"
}
```

问题在于：客户端可以伪造角色，用户密钥也可能被转发到错误系统。

### 9.2 推荐做法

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

服务端执行：

1. 校验 `Authorization: Bearer <MCP_API_KEY>`。
2. 校验 `sk` 对应的用户状态。
3. 读取用户角色和组织关系。
4. 根据角色选择允许的查询范围。
5. 记录脱敏审计日志。
6. 返回展示值，不返回 raw 额度。

### 9.3 API Key 的最小权限

建议给 MCP 使用的用户 API Key 增加明确的权限字段，例如：

```json
{
  "allow_user_quota_query": true,
  "allow_department_usage_query": true,
  "allow_company_usage_query": false
}
```

权限判断必须在服务端完成，不能只依赖工具 Schema 或机器人提示词。

---

## 十、部署到公网：反向代理与运行环境

企业微信需要访问公网地址。生产环境推荐 HTTPS，测试阶段可以临时使用 HTTP，但不要长期传输密钥。

### 10.1 Docker Compose 示例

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

`.env` 文件不要提交：

```bash
MCP_API_KEY=replace-with-random-secret
DATABASE_URL=postgres://user:password@db:5432/app
```

### 10.2 Nginx 反向代理示例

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

更多反向代理配置可参考 [Nginx 官方文档](https://nginx.org/en/docs/)。

### 10.3 验证公网入口

在外部网络执行：

```bash
curl -i -sS https://mcp.example.com/mcp \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

确认返回 JSON，而不是 HTML 登录页、CDN 拦截页或 502 页面。

---

## 十一、常见故障排查

“插件工具获取失败，请检查插件配置”是企业微信后台最常见的提示。按下面顺序排查，效率最高。

| 现象 | 常见原因 | 排查命令 |
|---|---|---|
| 工具获取失败 | URL 公网不可达 | `curl -v https://mcp.example.com/mcp` |
| 返回 401 | Authorization 配置不一致 | 检查 Bearer 前缀和密钥 |
| 返回 404 | 插件 URL 少了 `/mcp` | 用完整端点重新测试 |
| Parse error | POST 请求体为空或不是 JSON | 使用 `Content-Type: application/json` |
| 返回 HTML | 请求被登录页或网关拦截 | 检查 Nginx、WAF、CDN |
| 工具列表为空 | 服务端未实现 `tools/list` | 查看 `tools/list` 响应 |
| 工具能拉取但调用失败 | 输入 Schema 和实际参数不一致 | 检查 `tools/call` 日志 |
| 偶发超时 | 后端查询慢或代理超时 | 查看 Nginx 和 MCP 服务耗时 |

### 11.1 Parse error 的典型原因

错误请求：

```bash
curl -X POST "$MCP_URL" \
  -H "Authorization: Bearer $MCP_API_KEY" \
  --body ''
```

正确请求必须带 JSON 请求体：

```bash
curl -sS "$MCP_URL" \
  -X POST \
  -H "Authorization: Bearer $MCP_API_KEY" \
  -H "Content-Type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

> 看到 `initialize` 返回协议版本，不代表企业微信已经配置成功。必须同时验证鉴权、`tools/list`、工具 Schema 和 `tools/call`。

### 11.2 企业微信侧排查

1. 检查插件 URL 是否是完整的 MCP 端点。
2. 检查传输协议是否选择正确。
3. 检查鉴权位置、参数名和参数值。
4. 检查可使用成员范围。
5. 检查浏览器开发者工具中的企业微信后台网络请求。
6. 检查 MCP 服务端访问日志是否收到请求。

### 11.3 服务端侧排查

```bash
docker logs --tail 200 mcp-server
ss -lntp | grep 3000
curl -i http://127.0.0.1:3000/health
curl -i https://mcp.example.com/health
```

服务端日志至少应包含：

- 请求 ID。
- HTTP 状态码。
- 工具名。
- 耗时。
- 权限失败原因。
- 脱敏后的用户标识。

不要记录：

- 完整 Authorization。
- 完整 sk。
- 用户密码。
- 数据库连接串。
- 响应中的敏感业务字段。

---

## 十二、安全加固：不要把 MCP 当成无状态表单

MCP 服务一旦暴露到公网，就会成为企业系统的入口。以下控制建议结合 [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) 和 [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) 落实。

### 12.1 认证与授权

- 传输层使用 Bearer Token，并在服务端使用常量时间比较。
- 用户身份与传输身份分离。
- 权限判断在服务端执行。
- 部门管理员只能访问自己绑定的部门。
- 企业管理员访问全公司数据时也必须经过角色校验。
- 对高风险管理接口增加二次确认或审批。

### 12.2 输入校验

```go
type UsageQuery struct {
    SK           string `json:"sk"`
    Period       string `json:"period"`
    DepartmentID int    `json:"department_id,omitempty"`
}

func validatePeriod(period string) error {
    switch period {
    case "", "today", "7d", "30d", "current_month":
        return nil
    default:
        return fmt.Errorf("unsupported period")
    }
}
```

对 `department_id` 这类参数尤其要谨慎。如果业务规则要求部门管理员只能查询自己的部门，就不应该让管理员传任意部门 ID，而应从调用者身份反查绑定关系。

### 12.3 输出脱敏

- 不返回 raw 额度字段。
- 不返回完整 API Key。
- 不返回内部数据库结构。
- 不返回堆栈信息。
- 错误信息只说明用户可采取的动作，不暴露内部实现。

> 安全不是提示词工程。任何“管理员才能查询”的规则，都必须有服务端代码和测试覆盖。

---

## 十三、可观测性：让每次工具调用都能追踪

企业微信机器人出现问题后，最难的是确认“请求到底有没有到 MCP 服务”。建议从第一天就加入请求 ID 和结构化日志。

### 13.1 日志字段设计

```json
{
  "level": "info",
  "request_id": "req_01JABCDEF",
  "tool": "list_department_member_usage",
  "actor_user_id": 1001,
  "department_id": 12,
  "result": "ok",
  "duration_ms": 38
}
```

### 13.2 指标建议

| 指标 | 用途 | 告警建议 |
|---|---|---|
| `mcp_request_total` | 请求量 | 突增或归零时告警 |
| `mcp_request_errors_total` | 错误量 | 按工具和状态码分组 |
| `mcp_tool_duration_ms` | 工具耗时 | P95 超过阈值告警 |
| `mcp_auth_failures_total` | 鉴权失败 | 短时间大量失败时告警 |
| `mcp_tool_calls_total` | 工具调用分布 | 发现异常工具调用 |

### 13.3 关联企业微信请求

如果服务端能收到企业微信传递的用户 ID，建议将它与业务用户 ID 建立映射，但不要直接把企业微信 ID 当作数据库主键。这样可以在员工转岗、离职或账号变更时保持审计链路完整。

---

## 十四、发布前检查清单

在正式开放给企业成员前，至少完成以下检查。

### 14.1 MCP 服务检查

1. `initialize` 返回 200 和合法协议版本。
2. `tools/list` 返回非空工具列表。
3. 每个工具都有 `inputSchema` 和 `outputSchema`。
4. `tools/call` 参数校验失败时返回结构化错误。
5. 无权限时返回明确但不过度暴露的错误。
6. 输出不包含 raw 额度字段和用户密钥。
7. 日志记录请求 ID，但不记录敏感凭证。

### 14.2 企业微信后台检查

- 插件 URL 是完整端点。
- 传输协议与 MCP 服务端一致。
- Authorization 配置正确。
- 可使用成员范围已设置。
- 机器人已绑定正确的工具。
- 工作流已绑定插件节点。
- 测试账号覆盖普通成员、部门管理员和企业管理员。

### 14.3 业务验收用例

```bash
# 普通成员只能查询自己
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

重点检查：

- 普通成员调用部门查询时被拒绝。
- 部门管理员只能看到自己的部门。
- 企业管理员才能看到全公司汇总。
- 返回中的总额度、已用额度、剩余额度能够互相对账。
- Token 数量与业务日志一致。
- 错误提示不会泄露其他部门或用户信息。

---

## 十五、总结

企业微信机器人接入 MCP 的关键，不是把 URL 填进后台，而是建立一条完整、可验证、可审计的调用链：

- 先验证 MCP 协议的 `initialize` 和 `tools/list`。
- 再配置企业微信插件的 URL、传输协议和 Authorization。
- 然后在机器人中绑定插件，或在工作中编排权限判断和结果格式化。
- 最后用普通成员、部门管理员、企业管理员三类账号做权限验收。

**最重要的三个原则**是：

1. **身份与密钥分离**：传输密钥识别集成，用户 sk 或企业微信身份识别真实调用者。
2. **权限在服务端判断**：不要把管理员权限交给模型或前端临时决定。
3. **只返回展示值**：不暴露 raw 额度、完整密钥和内部实现细节。

工作流让企业微信机器人从“聊天助手”变成“业务入口”。只要协议、鉴权、权限和可观测性做好，MCP 就能稳定地承接企业内部的真实业务查询。

下一篇将继续分享：**如何把 MCP 工具调用结果设计成企业微信消息卡片**，以及如何为额度查询、审批和工单场景做统一的响应模板。

> 如果这篇文章对你有帮助，欢迎点赞👍、收藏⭐、关注🔔，你的支持是我持续创作的动力！

---

**相关资源：**

- [企业微信帮助中心：智能机器人如何使用插件](https://open.work.weixin.qq.com/help2/pc/cat?doc_id=21652)
- [企业微信开发者中心：MCP 概述](https://developer.work.weixin.qq.com/document/path/101763)
- [企业微信开发者中心](https://developer.work.weixin.qq.com/)
- [MCP 2025-06-18 规范](https://modelcontextprotocol.io/specification/2025-06-18)
- [MCP Streamable HTTP 传输](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP Authorization](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
- [JSON-RPC 2.0 Specification](https://www.jsonrpc.org/specification)
- [MCP Go SDK](https://github.com/modelcontextprotocol/go-sdk)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [Nginx 官方文档](https://nginx.org/en/docs/)
- [MDN Authorization Header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Authorization)
- [RFC 6750: Bearer Token Usage](https://www.rfc-editor.org/rfc/rfc6750)
- [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [Docker Compose 文档](https://docs.docker.com/compose/)
- [Hexo 文档](https://hexo.io/docs/)
- [少湖说博客归档](https://blog.shaohushuo.com/archives/)
