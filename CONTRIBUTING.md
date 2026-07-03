# 开发指南

## 1. 环境准备

```bash
npm install
```

建议准备：

- Node.js 18+
- 可用的 `adb`
- 设备上安装 AutoJs6 并开启「远程服务 / Remote」

## 2. 常用命令

```bash
npm run check     # 类型检查
npm run build     # 构建
npm start         # 本地启动
npm run dev       # 开发模式 (ts-node)
```

## 3. 本地接入 MCP 客户端

```json
{
  "mcpServers": {
    "autojs6": {
      "command": "node",
      "args": ["C:\\path\\to\\autojs6-mcp\\dist\\index.js"],
      "env": {
        "AUTOJS6_ADB_PATH": "C:\\Android\\platform-tools\\adb.exe",
        "AUTOJS6_DEFAULT_DEVICE": "192.168.1.100:5555"
      }
    }
  }
}
```

## 4. 用 MCP inspector 调试

```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

## 5. 发布到 npm

```bash
npm run pack:check
npm view autojs6-mcp
npm login
npm publish
```

## 6. 项目结构

```text
autojs6-mcp/
├── src/
│   ├── index.ts
│   ├── server.ts
│   ├── lib/
│   │   ├── config.ts
│   │   ├── command.ts
│   │   ├── device.ts
│   │   ├── mcp.ts
│   │   ├── devSocket.ts
│   │   ├── connectionManager.ts
│   │   └── sessionStore.ts
│   └── tools/
│       ├── adbTools.ts
│       ├── scriptTools.ts
│       ├── projectTools.ts
│       └── sessionTools.ts
├── dist/
├── package.json
├── tsconfig.json
├── README.md
└── LICENSE
```
