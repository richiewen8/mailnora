# Mailnora（邮诺）

Mailnora 包含邮件服务端和 WebUI，按 AGPL-3.0-only 分发。上游版权、双许可声明和第三方许可见各目录中的 LICENSES。项目移除了仅按 SEL 提供的功能，包括 SCIM、多租户、企业仪表盘和实时追踪。

## 单机企业部署

**内网部署**请下载 [Ubuntu 26.04 离线安装包](https://github.com/richiewen8/mailnora/releases/download/v1.1.1/mailnora-v1.1.1-ubuntu-26.04-amd64-offline.tar) 和[校验文件](https://github.com/richiewen8/mailnora/releases/download/v1.1.1/mailnora-v1.1.1-ubuntu-26.04-amd64-offline.tar.sha256)，按[离线安装步骤](ops/physical-host.md#内网离线一键安装)操作。已有标准安装包可用 `--package` 指定文件路径。

Ubuntu 26.04 amd64 物理机可使用[一键安装脚本](ops/install-ubuntu.sh)。将下面的示例主机名改成实际邮件服务器的完整域名，先在防火墙限制公网访问。脚本自动选取 GitHub 最新正式版、核验 SHA-256、配置并启动 systemd。首次启动后请按[安装与初始化步骤](ops/physical-host.md)完成邮箱域和管理员设置。

```bash
curl -fsSL https://github.com/richiewen8/mailnora/releases/latest/download/install-ubuntu.sh -o install-ubuntu.sh && sudo bash install-ubuntu.sh mail.example.org
```

旧版升级请先阅读[物理机迁移步骤](ops/physical-host.md#旧版迁移)或[容器迁移步骤](ops/README.md#旧版迁移)，避免创建空邮箱库。

直接在 Debian 13 x86-64 服务器安装可参考[物理机部署与恢复手册](ops/physical-host.md)。从 [GitHub Releases](https://github.com/richiewen8/mailnora/releases) 下载服务端、WebUI 和 systemd 服务文件的整合包。

请先阅读[部署、邮件验收和灾难恢复手册](ops/README.md)。仓库根目录的 Dockerfile 同时构建后端和 WebUI。默认 Compose 配置仅在本机提供管理入口。完成初始化、备份演练和域名配置后再启用公网端口。

## 统一登录

可按[统一登录配置手册](ops/physical-host.md#可选的统一登录和独立登录)接入企业 Keycloak。发行者、客户端 ID 和账号绑定由部署方配置。启用后默认使用 OIDC，保留 `/account/login?local=1` 和 `/admin/login?local=1` 独立入口。未配置时仅使用原有登录流程。

## 从源码运行

1. 保持 `server` 与 `webui` 两个目录同级。按 [WebUI 构建说明](webui/README.md) 生成 `webui/.ignore/webui.zip`。
2. 按[服务端说明](server/README.md) 编译服务端，在首次初始化前设置 `MAILNORA_WEBUI_PATH` 为 ZIP 的绝对路径。容器部署时将压缩包只读挂载到 `/usr/local/share/mailnora/webui.zip`。
3. 使用全新配置和空数据目录启动。原 AGPL/SEL 版本数据库与开源版格式不同，请先备份并单独验证迁移。已有 Application 配置不会自动改为本地文件。

## 贡献及发布

请在对应子项目中提交可复现步骤、测试结果和变更说明，保留原作者署名。前端执行 `npm ci` 和 `npm run build`，后端执行 `cargo check --locked -p mailnora`。两个子项目各有独立的持续集成检查。

本仓库同时包含服务端与 WebUI。运行 `git archive --format=zip --output=../mailnora-source.zip HEAD` 可导出当前提交的源码。发布时，请向用户提供与实际部署版本匹配的源码和构建脚本。
