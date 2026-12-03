/**
 * JS_3D_Maker Electron 主进程
 * 复用 server.js 提供 AI 代理与静态服务，窗口直接加载本地 URL，页面代码零改动。
 * .env 读取位置：打包后 = exe 同目录；开发时 = 项目根目录。
 */
'use strict';

var electron = require('electron');
var app = electron.app;
var BrowserWindow = electron.BrowserWindow;
var path = require('path');
var fs = require('fs');

var PORT = process.env.PORT || '34567';   // 避开开发模式 node server.js 的 3000
process.env.PORT = PORT;
process.env.JS3D_ROOT = app.isPackaged
  ? (process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe')))
  : __dirname;

/* 首次运行：exe 旁边没有 .env / .env.example 时，释放一份模板方便用户填写 */
function ensureEnvTemplate() {
  try {
    var dir = process.env.JS3D_ROOT;
    var envFile = path.join(dir, '.env');
    var tplFile = path.join(dir, '.env.example');
    if (!fs.existsSync(envFile) && !fs.existsSync(tplFile)) {
      fs.writeFileSync(tplFile, fs.readFileSync(path.join(__dirname, '.env.example')));
    }
  } catch (e) { /* 目录只读等情况忽略，不影响建模功能 */ }
}

require('./server.js');   // 立即启动本地服务
ensureEnvTemplate();

var win = null;
var retries = 0;

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    autoHideMenuBar: true,
    backgroundColor: '#14161a',
    title: 'JS 3D Maker',
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  });
  win.loadURL('http://127.0.0.1:' + PORT + '/');
  /* 服务监听可能晚于首次加载，失败时短暂重试 */
  win.webContents.on('did-fail-load', function (e, code, desc, url, isMainFrame) {
    if (isMainFrame && retries < 10) {
      retries++;
      setTimeout(function () { if (win) win.loadURL('http://127.0.0.1:' + PORT + '/'); }, 300);
    }
  });
  win.on('closed', function () { win = null; });
}

app.whenReady().then(function () { createWindow(); });
app.on('window-all-closed', function () { app.quit(); });
app.on('activate', function () { if (!win) createWindow(); });
