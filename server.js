/**
 * JS_3D_Maker 微型本地服务
 * 职责：1) 托管静态页面  2) 读取 .env  3) 代理转发大模型请求（Key 不进浏览器）
 * 零依赖，Node 18+ 直接运行：node server.js
 */
'use strict';

var http = require('http');
var https = require('https');
var fs = require('fs');
var path = require('path');
var url = require('url');

var ROOT = __dirname;                                   // 静态资源根（打包后在 asar 内）
var ENV_DIR = process.env.JS3D_ROOT || __dirname;       // .env 所在目录（Electron 下为 exe 同目录）
var PORT = Number(process.env.PORT) || 3000;

/* ---------- .env 解析（极简 dotenv） ---------- */
function loadEnv() {
  var env = {};
  var file = path.join(ENV_DIR, '.env');
  if (!fs.existsSync(file)) return env;
  var lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(0) === '#') continue;
    var eq = line.indexOf('=');
    if (eq < 1) continue;
    var key = line.slice(0, eq).trim();
    var val = line.slice(eq + 1).trim();
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

/* ---------- 静态文件 ---------- */
var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  // 只允许访问项目内的白名单资源，防目录穿越
  var rel = path.normalize(pathname).replace(/^([/\\])+/, '');
  var full = path.join(ROOT, rel);
  if (full.indexOf(ROOT) !== 0) { res.writeHead(403); res.end('Forbidden'); return; }
  var base = path.basename(full);
  if (base === '.env' || base === 'server.js' || rel.indexOf('.git') === 0) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(full, function (err, data) {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
}

/* ---------- API：配置状态（不回传 Key 本体） ---------- */
function handleConfig(res) {
  var env = loadEnv();
  var body = JSON.stringify({
    hasKey: !!env.LLM_API_KEY,
    baseUrl: env.LLM_BASE_URL || '',
    model: env.LLM_MODEL || ''
  });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

/* ---------- API：大模型代理（支持流式 SSE 透传） ---------- */
function handleChat(req, res) {
  var env = loadEnv();
  if (!env.LLM_API_KEY || !env.LLM_BASE_URL || !env.LLM_MODEL) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '.env 未配置完整：需要 LLM_BASE_URL、LLM_API_KEY、LLM_MODEL 三项' }));
    return;
  }
  var chunks = [];
  req.on('data', function (c) { chunks.push(c); });
  req.on('end', function () {
    var payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: '请求体不是合法 JSON' }));
      return;
    }
    // 强制走流式；模型名以 .env 为准，浏览器无权指定
    payload.model = env.LLM_MODEL;
    payload.stream = true;

    var target = env.LLM_BASE_URL.replace(/\/+$/, '') + '/chat/completions';
    var t = url.parse(target);
    var mod = t.protocol === 'http:' ? http : https;
    var upstream = mod.request({
      protocol: t.protocol,
      hostname: t.hostname,
      port: t.port || (t.protocol === 'http:' ? 80 : 443),
      path: t.path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + env.LLM_API_KEY,
        'Accept': 'text/event-stream'
      }
    }, function (up) {
      res.writeHead(up.statusCode || 502, {
        'Content-Type': up.headers['content-type'] || 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      up.pipe(res);
    });
    upstream.on('error', function (e) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: '连接大模型失败：' + e.message }));
    });
    upstream.setTimeout(180000, function () {
      upstream.destroy(new Error('上游超时（180 秒）'));
    });
    upstream.end(JSON.stringify(payload));
    res.on('close', function () { upstream.destroy(); });
  });
}

/* ---------- API：模型 JSON 存取 / 示例 / 页面桥接 ---------- */
var vm = require('vm');

function readBody(req, cb) {
  var chunks = [];
  var size = 0;
  req.on('data', function (c) {
    size += c.length;
    if (size > 10 * 1024 * 1024) { req.destroy(); return; }   // 10MB 上限
    chunks.push(c);
  });
  req.on('end', function () { cb(Buffer.concat(chunks).toString('utf8')); });
}

function jsonRes(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

/* 解析落盘目标：dest 可为文件路径或文件夹路径；返回最终文件绝对路径 */
function resolveDest(dest, defaultName) {
  if (!dest || typeof dest !== 'string') throw new Error('缺少 dest（目标文件或文件夹路径）');
  var p = path.resolve(dest);
  var isDir = false;
  try { isDir = fs.statSync(p).isDirectory(); } catch (e) {
    isDir = /[\\/]$/.test(dest) || !path.extname(p);   // 不存在时：带尾分隔符或无扩展名视为文件夹
  }
  return isDir ? path.join(p, defaultName) : p;
}

function ensureDir(file) {
  var dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/* 时间戳：YYYYMMDD-HHMMSS */
function stamp() {
  var d = new Date();
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/* 从 index.html 提取核心层代码并在沙箱执行，取 DEFAULT_CODE（单一事实来源） */
function getExample() {
  var html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  var m = html.match(/\/\*==CORE-BEGIN==\*\/([\s\S]*?)\/\*==CORE-END==\*\//);
  if (!m) throw new Error('未找到核心层代码');
  var ctx = { Math: Math, Object: Object, THREE: {} };
  vm.createContext(ctx);
  vm.runInContext(m[1], ctx);
  return {
    format: 'js3d-maker/v1',
    title: '参数化圆凳',
    code: ctx.DEFAULT_CODE,
    params: ctx.parseParamDefs(ctx.DEFAULT_CODE).reduce(function (a, d) { a[d.key] = d.value; return a; }, {})
  };
}

/* GET /api/example */
function handleExample(res) {
  try { jsonRes(res, 200, getExample()); }
  catch (e) { jsonRes(res, 500, { error: e.message }); }
}

/* POST /api/model/export  {code?, title?, dest} → 写 JSON 文件；code 缺省时向页面要当前模型 */
function handleModelExport(req, res) {
  readBody(req, function (body) {
    var p;
    try { p = JSON.parse(body); } catch (e) { return jsonRes(res, 400, { error: '请求体不是合法 JSON' }); }
    var title = p.title || 'model';
    var payload;
    if (typeof p.code === 'string' && p.code) {
      payload = { format: 'js3d-maker/v1', title: title, code: p.code,
        params: p.params || {}, savedAt: new Date().toISOString() };
      writeModelFile(res, payload, p.dest, title);
    } else {
      bridgeCommand(res, { action: 'getModel' }, function (err, data) {
        if (err) return jsonRes(res, 503, { error: err });
        payload = { format: 'js3d-maker/v1', title: p.title || data.title || 'model',
          code: data.code, params: data.params || {}, savedAt: new Date().toISOString() };
        writeModelFile(res, payload, p.dest, payload.title);
      });
    }
  });
}

function writeModelFile(res, payload, dest, title) {
  try {
    var file = resolveDest(dest, title + '-' + stamp() + '.json');
    if (path.extname(file).toLowerCase() !== '.json') file += '.json';
    ensureDir(file);
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
    jsonRes(res, 200, { ok: true, file: file, title: payload.title });
  } catch (e) { jsonRes(res, 400, { error: e.message }); }
}

/* POST /api/model/import  {file?|code?, title?, applyToPage?} → 读 JSON 校验；可选推给页面渲染 */
function handleModelImport(req, res) {
  readBody(req, function (body) {
    var p;
    try { p = JSON.parse(body); } catch (e) { return jsonRes(res, 400, { error: '请求体不是合法 JSON' }); }
    var data;
    if (p.file) {
      try { data = JSON.parse(fs.readFileSync(path.resolve(p.file), 'utf8')); }
      catch (e) { return jsonRes(res, 400, { error: '读取文件失败：' + e.message }); }
    } else if (typeof p.code === 'string' && p.code) {
      data = { format: 'js3d-maker/v1', title: p.title || 'model', code: p.code, params: p.params || {} };
    } else {
      return jsonRes(res, 400, { error: '需要 file（JSON 文件路径）或 code（建模代码）之一' });
    }
    if (typeof data.code !== 'string' || !data.code) return jsonRes(res, 400, { error: 'JSON 缺少 code 字段' });
    if (data.code.indexOf('buildModel') < 0) return jsonRes(res, 400, { error: 'code 中未找到 buildModel 函数' });
    if (p.applyToPage === false) return jsonRes(res, 200, { ok: true, validated: true, title: data.title || '' });
    bridgeCommand(res, { action: 'loadModel', code: data.code, title: data.title || p.title || '' }, function (err, data2) {
      if (err) return jsonRes(res, 503, { error: err });
      jsonRes(res, 200, { ok: true, applied: true, title: data.title || '', meshes: data2.meshes });
    });
  });
}

/* ---------- 页面桥接：长轮询命令通道 ---------- */
var bridgeQueue = [];       // 待页面领取的命令
var bridgeWaiters = [];     // 页面挂起的 GET /api/bridge/poll 响应
var bridgeResults = {};     // id → {done, data|error}
var bridgeSeq = 0;

function bridgeCommand(res, cmd, cb) {
  var id = 'cmd' + (++bridgeSeq) + '_' + Date.now();
  cmd.id = id;
  bridgeResults[id] = { done: false, cb: cb, timer: null };
  bridgeResults[id].timer = setTimeout(function () {
    if (!bridgeResults[id].done) {
      bridgeResults[id].done = true;
      cb('页面未连接或超时（15 秒）。请确认浏览器/Electron 窗口已打开 http://127.0.0.1:' + PORT);
      delete bridgeResults[id];
    }
  }, 15000);
  if (bridgeWaiters.length) {
    var w = bridgeWaiters.shift();
    jsonRes(w, 200, cmd);
  } else {
    bridgeQueue.push(cmd);
  }
}

/* GET /api/bridge/poll —— 页面长轮询取命令（25 秒无命令返回 {idle:true}） */
function handleBridgePoll(res) {
  if (bridgeQueue.length) return jsonRes(res, 200, bridgeQueue.shift());
  bridgeWaiters.push(res);
  var t = setTimeout(function () {
    var i = bridgeWaiters.indexOf(res);
    if (i >= 0) { bridgeWaiters.splice(i, 1); jsonRes(res, 200, { idle: true }); }
  }, 25000);
  res.on('close', function () {
    clearTimeout(t);
    var i = bridgeWaiters.indexOf(res);
    if (i >= 0) bridgeWaiters.splice(i, 1);
  });
}

/* POST /api/bridge/result  {id, ok, data|error} —— 页面回传执行结果 */
function handleBridgeResult(req, res) {
  readBody(req, function (body) {
    var p;
    try { p = JSON.parse(body); } catch (e) { return jsonRes(res, 400, { error: 'bad json' }); }
    var slot = bridgeResults[p.id];
    if (slot && !slot.done) {
      slot.done = true;
      clearTimeout(slot.timer);
      if (p.ok) slot.cb(null, p.data || {});
      else slot.cb(p.error || '页面执行失败');
      delete bridgeResults[p.id];
    }
    jsonRes(res, 200, { ok: true });
  });
}

/* POST /api/screenshot  {view:'current'|'all', dest, title?} → 页面渲染截图回传，服务端落盘 */
function handleScreenshot(req, res) {
  readBody(req, function (body) {
    var p;
    try { p = JSON.parse(body); } catch (e) { return jsonRes(res, 400, { error: '请求体不是合法 JSON' }); }
    var view = p.view === 'all' ? 'all' : 'current';
    bridgeCommand(res, { action: 'screenshot', view: view }, function (err, data) {
      if (err) return jsonRes(res, 503, { error: err });
      try {
        var title = p.title || data.title || 'model';
        var suffix = view === 'all' ? '-全视角' : '';
        var file = resolveDest(p.dest, title + '-' + stamp() + suffix + '.png');
        if (path.extname(file).toLowerCase() !== '.png') file += '.png';
        ensureDir(file);
        var b64 = String(data.png || '').replace(/^data:image\/png;base64,/, '');
        var buf = Buffer.from(b64, 'base64');
        if (!buf.length) throw new Error('页面回传的图像数据为空');
        fs.writeFileSync(file, buf);
        jsonRes(res, 200, { ok: true, file: file, view: view, bytes: buf.length });
      } catch (e) { jsonRes(res, 400, { error: e.message }); }
    });
  });
}

/* ---------- 路由 ---------- */
http.createServer(function (req, res) {
  var pathname = url.parse(req.url).pathname;
  if (pathname === '/api/config' && req.method === 'GET') return handleConfig(res);
  if (pathname === '/api/chat' && req.method === 'POST') return handleChat(req, res);
  if (pathname === '/api/example' && req.method === 'GET') return handleExample(res);
  if (pathname === '/api/model/export' && req.method === 'POST') return handleModelExport(req, res);
  if (pathname === '/api/model/import' && req.method === 'POST') return handleModelImport(req, res);
  if (pathname === '/api/screenshot' && req.method === 'POST') return handleScreenshot(req, res);
  if (pathname === '/api/bridge/poll' && req.method === 'GET') return handleBridgePoll(res);
  if (pathname === '/api/bridge/result' && req.method === 'POST') return handleBridgeResult(req, res);
  if (pathname.indexOf('/api/') === 0) { res.writeHead(404); res.end('Not Found'); return; }
  serveStatic(req, res, pathname);
}).listen(PORT, '127.0.0.1', function () {
  console.log('JS_3D_Maker 已启动: http://127.0.0.1:' + PORT);
  console.log('.env 状态: ' + (loadEnv().LLM_API_KEY ? '已配置 Key' : '未配置 Key（AI 功能不可用，建模功能正常）'));
});
