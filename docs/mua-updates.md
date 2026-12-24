# Mua 更新发布

Mua 启动后检查 GitHub 正式 Release，此后每六小时检查一次。侧栏的 Mua 更新入口在发现新版本时显示红点。管理员可立即安装，或开启空闲时自动安装。当前自动安装程序支持 Windows。

## 发布步骤

1. 修改 web/package.json 和 server/package.json 的版本，并同步两个 package-lock.json。可分别运行 `npm version 1.2.14 --no-git-tag-version --prefix web` 和对应的 server 命令。
2. 提交全部代码并推送 main。
3. 创建并推送对应标签，例如 `git tag v1.2.14` 和 `git push origin v1.2.14`。GitHub Actions 构建前端、签名并发布 Release。
4. 检查 Actions 成功，且 Release 包含版本压缩包和 mua-update.json。

工作流需要 Actions secret `MUA_RELEASE_SIGNING_KEY`，内容为 Ed25519 PEM 私钥。公钥位于 server/keys/mua-release-public.pem。首次生成的私钥保存在维护者用户目录的 .mua-release-signing/private.pem，请离线备份。已有密钥时不要重新生成。丢失私钥后需要通过可信的手动安装渠道更换公钥。

用户端使用公钥校验签名及压缩包 SHA256。更新前等待生成任务结束，保留数据目录和环境配置。依赖变更时准备新的运行环境，安装失败时尝试恢复文件和依赖。源码有未提交的修改时会拒绝安装；使用自动更新的 Git 工作目录不要同时执行 git pull。需要开发时先备份，再使用独立工作目录。

首次启用需要先发布一个包含本更新器的版本。没有签名资产的旧 Release 无法安装。客户端需要能访问 GitHub；私有仓库可通过服务端环境变量 MUA_RELEASE_TOKEN 提供只读凭据。
