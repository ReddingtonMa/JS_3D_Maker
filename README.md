# JS_3D_Maker

浏览器内的参数化 3D 建模工具：用 JavaScript 函数建模，Three.js 实时渲染，AI 辅助创建与编辑，JSON 导入导出。

灵感来自 [CADAM](https://github.com/Adam-CAD/CADAM)，但去掉了 OpenSCAD/WASM/React/后端数据库——建模代码就是普通 JS 函数，直接在页面里执行生成 Three.js 网格。

## 快速开始

```bash
# 1. 配置大模型（可选，不配也能用建模/参数/JSON 功能）
copy .env.example .env      # Windows；Linux/macOS 用 cp
# 编辑 .env，填入 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
# 兼容任意 OpenAI 格式接口：DeepSeek、通义、Kimi、Ollama 等

# 2. 启动（Node 18+，零依赖）
node server.js

# 3. 打开 http://127.0.0.1:3000
```

## 功能

- **AI 建模**：对话描述需求，AI 生成/修改完整建模代码并自动运行渲染；运行报错可一键"让 AI 修复"
- **代码编辑**：左侧"建模代码"页直接改 JS，Ctrl+Enter 运行
- **参数滑块**：`PARAMS` 里带 `// [min:step:max] 说明` 注释的数值自动生成滑块，拖动实时更新（200ms 防抖），不消耗 AI 调用
- **JSON 导入导出**：保存 代码+参数+标题，导入即恢复
- **视口工具**：轨道相机、适配视角、线框、自动旋转、PNG 截图
- **本地记忆**：代码与对话自动存 localStorage，刷新不丢

## 建模代码约定

```js
var PARAMS = {
  width: 40,   // [10:1:100] 宽度
  height: 20   // [5:1:80] 高度
};

function buildModel(p) {
  var g = group();
  add(g, place(box(p.width, p.height, 10, 0x4f8ef7), 0, p.height / 2, 0));
  return g;
}
```

可用辅助函数（已注入作用域）：`box` `cylinder` `sphere` `cone` `torus` `tube` `lathe` `extrude` `mesh` `group` `add` `place` `rot`（角度制）`scale` `shade`，完整 `THREE`（r147）命名空间也可用。单位毫米，Y 轴向上。第一版无布尔运算（打孔/切割），后续计划引入 CSG。

### 颜色参数

PARAMS 里声明字符串颜色 + `// [color]` 注释，自动生成拾色器；几何函数的颜色入参支持 `"#rrggbb"` 字符串或 `0xRRGGBB`：

```js
var PARAMS = {
  color: "#c98a4b",   // [color] 模型主色
  width: 40          // [10:1:100] 宽度
};

function buildModel(p) {
  var g = group();
  add(g, place(box(p.width, 20, 10, p.color), 0, 10, 0));           // 主色
  add(g, place(box(p.width * 0.8, 4, 8, shade(p.color, 0.7)), 0, 22, 0)); // 派生深色
  return g;
}
```

`shade(颜色, 系数)` 调整明暗（<1 变暗、>1 变亮），用于从主色派生协调配色。拾色器拖动即时改色、回写代码并保留注释，不消耗 AI 调用。

## 打包为 Electron 桌面应用

```bash
npm install        # 首次（国内建议 --registry=https://registry.npmmirror.com）
npm start          # 开发模式运行桌面窗口
npm run dist       # 打包 → dist/JS3D_Maker.exe（Windows 单文件便携版，约 74MB）
```

国内网络下载 Electron 二进制时加镜像环境变量：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

便携版使用说明：
- 双击 `JS3D_Maker.exe` 即可运行，无需安装 Node 或任何依赖
- 首次运行会在 exe 同目录释放 `.env.example`；复制为 `.env` 填好大模型配置后重启应用，AI 功能即生效
- `.env` 永远从 **exe 所在目录** 读取（不是临时解压目录），密钥不随包分发
- 桌面版内部服务端口为 34567，与网页版 `node server.js`（3000）互不冲突

## Agent API

服务同时提供面向自动化 Agent 的 HTTP 接口：获取示例、导入/导出模型 JSON、当前视角/8 视角截图落盘（可指定目标文件或文件夹）。完整文档见 [API.md](API.md)，或运行时访问 `http://127.0.0.1:3000/API.md`。

## 文件结构

```
index.html      全部前端代码（ES5 风格，内嵌 <script>，网页/桌面共用）
server.js       微型本地服务：托管页面 + 读 .env + 代理大模型请求 + Agent API
main.js         Electron 主进程：复用 server.js，打开桌面窗口
package.json    Electron 依赖与 electron-builder 打包配置（仅打包用，页面零依赖）
API.md          Agent HTTP 接口文档（随包分发）
lib/            Three.js r147 全局版 + OrbitControls（本地，离线可用）
.env.example    大模型配置模板（.env 已被 gitignore，密钥不会入库）
dist/           打包产物（gitignore，不入库）
```

## JSON 格式（js3d-maker/v1）

```json
{
  "format": "js3d-maker/v1",
  "title": "模型名",
  "code": "var PARAMS = {...}; function buildModel(p) {...}",
  "params": { "width": 40 },
  "savedAt": "2026-12-02T00:00:00.000Z"
}
```

导入以 `code` 为准执行重建，`params` 为导出时的参数快照。

## 安全说明

- API Key 只存在本机 `.env`，由 server.js 代理转发，浏览器端拿不到
- 服务只监听 127.0.0.1，`.env`、`server.js`、`.git` 均拒绝 HTTP 访问
- AI 生成的代码在本页作用域执行（与手写代码同权限），系统提示词已禁止网络/异步/随机操作
