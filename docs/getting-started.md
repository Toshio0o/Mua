# Mua 安装与首次启动

本指南以 Windows 10/11 为例。Mua 使用 Node.js、Python 和 Chrome 驱动已绑定的 Muse 账号。生成请求会发送到 muse.ai，请使用你有权使用的账号。

## 1. 准备环境

安装 Git、Node.js 22.13 或更新版本、Python 3.11 和 Chrome。确保 PowerShell 能找到 `git`、`node` 和 `python`。Node.js 需支持项目使用的 `node:sqlite`。

在 PowerShell 中查看版本：

```powershell
git --version
node --version
python --version
```

## 2. 下载源码

```powershell
git clone https://github.com/Toshio0o/Mua.git
cd Mua
```

## 3. 配置密钥

首次启动前，从示例创建两个配置文件。已有配置时不要覆盖。

```powershell
Copy-Item server/.env.example server/.env
Copy-Item upstream/muse2api/.env.example upstream/muse2api/.env
```

用文本编辑器打开文件：

| 文件 | 设置 |
|---|---|
| `server/.env` | 设置 `ADMIN_EMAIL`、至少 12 位的 `ADMIN_PASSWORD` 和至少 32 位随机字符的 `JWT_SECRET` |
| 两个文件 | 将 `MUSE_KEY` 和 `MUSE2API_KEY` 设为同一个随机密钥 |

可用以下命令生成随机值，分别生成登录密钥与上游密钥。不要把配置文件提交到 Git。

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## 4. 启动服务

```powershell
.\start.ps1
```

首次启动会准备 Python 环境、安装依赖并构建前端。等到输出平台入口和上游就绪后，打开 [Mua](http://127.0.0.1:8787)，使用刚才设置的管理员账号登录。

前端源码修改后可运行 `.\start.ps1 -Build` 重新构建。停止服务使用 `.\stop.ps1`。

## 5. 绑定账号并开始创作

进入左侧「muse导入」，点击「一键绑定」。扩展安装和账号绑定步骤见 [创作使用教程](user-guide.md#绑定-muse-账号)。

![账号管理界面，使用演示数据](prototypes/accounts.jpg)

绑定成功后，进入「项目管理」创建项目和画布。画布操作见 [创作使用教程](user-guide.md)。

## 启动失败时

检查端口 8787 和 18610 是否被占用，查看 `server/server.log` 与 `upstream/muse2api/server.log`。配置修改后需重启对应服务。不要公开日志中的 Cookie 和密钥。
