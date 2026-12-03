# JS 3D Maker — Agent API 接口文档

面向自动化 Agent / 脚本的本地 HTTP 接口。所有接口由 `server.js` 提供，零依赖、仅监听本机。

## 基础信息

| 项 | 值 |
|---|---|
| Base URL（网页版） | `http://127.0.0.1:3000` |
| Base URL（Electron 桌面版） | `http://127.0.0.1:34567` |
| 协议 | HTTP/1.1，请求/响应均为 `application/json; charset=utf-8`（截图落盘产物为 PNG 文件） |
| 鉴权 | 无（服务只绑定 127.0.0.1，不对外网开放） |
| 启动方式 | `node server.js` 或双击 `JS3D_Maker.exe` |

**两类接口**：
- **纯服务端**：`GET /api/example`、带 `code` 的 export/import——无需页面打开。
- **页面桥接**：截图、取页面当前模型、导入并渲染——需要浏览器或 Electron 窗口已打开页面（页面自动长轮询领取命令）。页面未连接时返回 `503`，错误信息含提示；命令超时 15 秒。

**dest 参数规则**（export / screenshot 通用）：
- 传**文件夹**路径（如 `D:/out/` 或已存在的目录）→ 自动命名 `标题-YYYYMMDD-HHMMSS[.后缀].扩展名`，全视角截图追加 `-全视角`
- 传**文件**路径（如 `D:/out/mymodel.json`）→ 用指定文件名；扩展名不符会自动补 `.json` / `.png`
- 目录不存在会自动创建；相对路径基于服务进程工作目录解析，**建议 Agent 始终传绝对路径**

**错误格式**：非 2xx 响应体统一为 `{"error": "原因描述"}`。

---

## 1. 获取示例模型

```
GET /api/example
```

无需页面。返回内置参数化圆凳的完整模型 JSON（字段同下文导出格式）。

**响应 200**：
```json
{
  "format": "js3d-maker/v1",
  "title": "参数化圆凳",
  "code": "var PARAMS = {...}; function buildModel(p) {...}",
  "params": { "seatRadius": 60, "legCount": 3, ... }
}
```

**Agent 用法**：作为建模代码的 few-shot 范例，或改参数后经 import 接口生成变体。

---

## 2. 导出模型 JSON

```
POST /api/model/export
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| dest | string | 是 | 目标文件或文件夹路径 |
| code | string | 否 | 建模代码。**提供时**直接打包落盘（纯服务端）；**缺省时**取页面当前编辑器代码（桥接，需页面打开） |
| title | string | 否 | 模型名，用于文件命名与 JSON 内容；缺省取页面标题或 `model` |
| params | object | 否 | 参数快照，仅在提供 code 时有意义 |

**响应 200**：`{"ok": true, "file": "D:\\out\\模型名-20261203-005520.json", "title": "模型名"}`

**示例**：
```bash
# 导出页面当前模型到文件夹（自动命名）
curl -X POST http://127.0.0.1:3000/api/model/export \
  -H "Content-Type: application/json" \
  -d '{"dest": "D:/models/"}'

# 自带代码导出到指定文件（无需页面）
curl -X POST http://127.0.0.1:3000/api/model/export \
  -H "Content-Type: application/json" \
  -d '{"dest": "D:/models/ball.json", "title": "球", "code": "var PARAMS={r:30}; function buildModel(p){ return place(sphere(p.r,0xff8800),0,p.r,0); }"}'
```

---

## 3. 导入模型 JSON

```
POST /api/model/import
```

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| file | string | 二选一 | 模型 JSON 文件路径（服务端读取） |
| code | string | 二选一 | 直接给建模代码（可配 title/params） |
| title | string | 否 | 模型名（code 方式时使用） |
| applyToPage | boolean | 否 | 默认 `true`：推给页面执行渲染（桥接）。`false`：仅校验合法性，纯服务端 |

**校验规则**：JSON 必含非空 `code` 字段，且代码含 `buildModel` 函数；页面执行失败（语法错/无返回值）返回 503 并带具体错误。

**响应 200（应用到页面）**：`{"ok": true, "applied": true, "title": "球", "meshes": 1}`
**响应 200（仅校验）**：`{"ok": true, "validated": true, "title": "球"}`

**示例**：
```bash
curl -X POST http://127.0.0.1:3000/api/model/import \
  -H "Content-Type: application/json" \
  -d '{"file": "D:/models/ball.json"}'
```

**Agent 闭环建议**：`import(applyToPage=true)` → 检查返回 `meshes` → `screenshot(view=all)` → 读图自检 → 不满意改 code 重新 import。

---

## 4. 截图导出

```
POST /api/screenshot
```

需要页面打开（桥接）。页面渲染后回传 PNG，由服务端写入 dest。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| dest | string | 是 | 目标文件或文件夹路径 |
| view | string | 否 | `current`（默认）：当前相机视角单张；`all`：8 视角汇总图 |
| title | string | 否 | 覆盖文件命名用的模型名；缺省取页面标题 |

**view=all 细节**：依次渲染 顶/底/左/右/正/背/左45°/右45° 共 8 张，拼成 4列×2行 带中文标签的一张大图（单格分辨率=当前视口分辨率）；截完自动恢复原视角，不影响用户正在看的画面。耗时约 1 秒。

**响应 200**：`{"ok": true, "file": "D:\\out\\球-20261203-005521-全视角.png", "view": "all", "bytes": 1036033}`

**示例**：
```bash
# 当前视角
curl -X POST http://127.0.0.1:3000/api/screenshot \
  -H "Content-Type: application/json" \
  -d '{"view": "current", "dest": "D:/shots/"}'

# 全视角汇总（Agent 自检推荐）
curl -X POST http://127.0.0.1:3000/api/screenshot \
  -H "Content-Type: application/json" \
  -d '{"view": "all", "dest": "D:/shots/overview.png"}'
```

---

## 5. 辅助接口

| 接口 | 说明 |
|---|---|
| `GET /api/config` | LLM 配置状态 `{"hasKey":bool,"baseUrl":"","model":""}`，不回传 Key |
| `POST /api/chat` | OpenAI 格式消息数组 `{"messages":[...]}`，SSE 流式透传（模型名以 .env 为准）。Agent 一般直接用自家 LLM 生成代码后走 import，不必经此接口 |

内部桥接通道 `GET /api/bridge/poll`、`POST /api/bridge/result` 由页面自动使用，Agent 无需调用。

---

## 模型 JSON 格式（js3d-maker/v1）

```json
{
  "format": "js3d-maker/v1",
  "title": "模型名",
  "code": "var PARAMS = { width: 40 }; function buildModel(p) { ... return g; }",
  "params": { "width": 40 },
  "savedAt": "2026-12-03T00:00:00.000Z"
}
```

- `code` 是唯一事实来源：ES5 语法，顶部 `var PARAMS = {...}`（数值注释 `// [min:step:max] 说明` 生成滑块；颜色写成 `"#rrggbb"` 加注释 `// [color] 说明` 生成拾色器），`function buildModel(p)` 返回 THREE.Group
- 可用辅助函数：`box cylinder sphere cone torus tube lathe extrude mesh group add place rot scale shade`，完整 THREE r147 命名空间。颜色入参支持 `"#rrggbb"` 或 `0xRRGGBB`；`shade(color, f)` 从主色派生深/浅色（f<1 暗、f>1 亮）
- 单位毫米，Y 轴向上，底面贴 y=0；无布尔运算
- `params` 仅为快照，导入以 code 内数值为准

## 典型 Agent 工作流

```
1. GET  /api/example            → 拿建模范例
2. LLM 生成/修改 code
3. POST /api/model/import       → {code, title} 渲染上屏，检查 meshes
4. POST /api/screenshot         → {view:"all", dest:"D:/shots/"} 拿 8 视角图
5. 读图自检 → 不合格回到 2
6. POST /api/model/export       → {dest:"D:/models/"} 存档最终 JSON
```

## 错误码速查

| HTTP | 含义 | Agent 处理建议 |
|---|---|---|
| 400 | 参数缺失/JSON 非法/路径无效/校验失败 | 修正请求体或 dest |
| 503 | 页面未连接或命令超时/页面执行代码出错 | 确认窗口已打开；代码错误则修 code 重试 |
| 500 | .env 未配置（仅 /api/chat）或服务内部错误 | 读 error 字段定位 |
