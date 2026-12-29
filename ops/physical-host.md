# Mailnora v0.0.15 - standalone RocksDB

Mount persistent storage at /var/lib/mailnora before initialization. Monitor capacity and snapshot the mail data, configuration, and any separate attachment store together during a maintenance stop. Test recovery independently of TrustForge. This kit does not provision PostgreSQL.

# Debian 13 amd64 fresh installation

For Debian 13.8 use the debian-13 offline kit, install ca-certificates curl openssl iproute2 bind9-dnsutils python3 libstdc++6 and openssh-server first. Set the DNS resolver to the TrustForge host after installing dependencies. No systemd-resolved is required. Run sudo bash install-debian.sh --offline --mail-domain trustforge.internal mail.trustforge.internal in the extracted directory. Follow docs/FRESH-040.md in the Debian edition of TrustForge for certificate and admin integration. The Ubuntu instructions below only apply to the older Ubuntu kit.

## TrustForge v0.4.1 integration (Mailnora v0.0.15)

Use the matching TrustForge docs/FRESH-040.md for a fresh two-host setup. Configure A and MX before installation. Finish the local setup over an SSH tunnel and keep a separate recovery password. Install and verify TLS before enabling SSO. The administration client tf-mail-admin uses a live server-side authorization check for each request. Only the verified system scope enables system configuration. Test both ordinary and elevated accounts after deployment. Employee password initialization takes place in the TrustForge permission center and never resets the local emergency password.

# Mailnora 物理机部署与恢复

本文适用于 Ubuntu 26.04 amd64 和 Debian 13 amd64，使用 systemd 和本机 RocksDB。目标机无需 Docker、Rust 或 Node.js。Mailnora v1.1.1 包含服务端 1.3.0 和 WebUI 2.3.1，执行 `mailnora --version` 显示的是组件版本。

## Ubuntu 26.04 一键安装

### 安装前检查内网 DNS

本仓库新版 `ops/install-ubuntu.sh` 在新装、离线安装、升级和迁移前强制检查以下记录。已发布的 v1.1.1 脚本没有此检查，使用旧包时请单独复制新版脚本，并通过 `--package` 指定旧包。

| 记录 | 主机名 | 示例值 | 验收条件 |
|---|---|---|---|
| A | mail.example.org | 192.168.77.15 | 返回的每个 IPv4 地址都属于本机已启用的非回环网卡 |
| MX | example.org | 10 mail.example.org. | 最小优先级数值对应的主机中包含该邮件主机 |

在 Ubuntu 上启用 systemd-resolved 并安装 iproute2。确保它能访问内网 DNS。无需公网。DNS 查询失败、超时或记录不符会在下载或更改服务之前退出。使用 NAT、外部邮件网关或负载均衡的部署可能不符合此单机直连要求。

仅检查 DNS，无需安装包，不会改动服务。

```bash
sudo bash install-ubuntu.sh --check-dns mail.example.org --mail-domain example.org
```

首次默认去掉主机名的第一个标签来推断邮箱域。若实际邮箱域不同，请在安装时显式传入 `--mail-domain`，并在初始化向导中填写相同的邮箱域。后续安装会沿用保存的邮箱域，单独检查不会保存设置。DNS 检查不验证防火墙、收发端口和 TLS 证书。

### 在线安装

先按第 1 节检查 CPU、端口和防火墙。将示例主机名改为实际邮件服务器的完整域名。无需预先安装 Docker。如果缺少 curl，先执行 `sudo apt-get update && sudo apt-get install -y curl ca-certificates`。

```bash
curl -fsSL https://github.com/richiewen8/mailnora/releases/latest/download/install-ubuntu.sh -o install-ubuntu.sh && sudo bash install-ubuntu.sh mail.example.org
```

安装器调用 GitHub 最新正式版接口并校验对应版本的安装包。首次初始化只监听 127.0.0.1:8080。执行 `sudo journalctl -u mailnora -b --no-pager` 查看本次启动的临时密码，然后直接跳到第 4 节。完成向导后，常规 HTTP 监听器可能绑定所有地址，应持续限制公网访问 8080。

重复安装会保留 /etc/default/mailnora 和邮箱数据，相同程序和单元不会重启运行中的服务。升级前先按第 5 节备份，再运行 `sudo bash install-ubuntu.sh`。程序文件变化时会短暂停服；安装阶段启动失败会尝试恢复旧程序和服务单元，数据库需要单独恢复。配置和数据不匹配时应先检查挂载，避免初始化新库。

## 内网离线一键安装

在可联网的电脑上从 [v1.1.1 正式版](https://github.com/richiewen8/mailnora/releases/tag/v1.1.1) 下载以下两个文件，原样拷入内网服务器的同一可信目录。只需传这两个文件，无需另下载在线脚本。

- `mailnora-v1.1.1-ubuntu-26.04-amd64-offline.tar`
- `mailnora-v1.1.1-ubuntu-26.04-amd64-offline.tar.sha256`

在 Ubuntu 26.04 amd64 上预装 python3 和 libstdc++6，使用 systemd。若缺少依赖，请从内网软件源或安装介质补齐。安装器离线模式不运行 apt，不请求 GitHub，也不要求 curl。把域名改成内网 DNS 能解析的邮件主机全名，在上述目录执行以下命令。

```bash
kit=mailnora-v1.1.1-ubuntu-26.04-amd64-offline
sha256sum -c "$kit.tar.sha256" &&
tar -xf "$kit.tar" &&
sudo bash "$kit/install-ubuntu.sh" --offline mail.example.org
```

已有标准压缩包时，把同名 .sha256 放在包旁边，使用新版脚本直接引用，无需解压标准包。

```bash
sudo bash install-ubuntu.sh --package /mnt/usb/mailnora-v1.1.1-linux-amd64.tar.gz mail.example.org
```

`--offline` 在脚本所在目录查找唯一的标准安装包，多版本并存时改用 `--package`。缺包、缺校验文件、校验失败或缺依赖都会停止，不会转为联网安装。升级前先备份，升级时可省略域名。不要使用未校验的安装脚本或压缩包。

安装完成后按第 4 节初始化。内网使用内部 DNS 与受信任的内部证书，禁用不适用的公网证书申请和外部规则更新。离线安装不代表运行时能访问公网或投递外域邮件。

## 1. 准备独立主机

以下命令在 Bash 中执行，需要 sudo 权限。将 `mail.example.org` 替换为实际邮件主机全名，将 `example.org` 替换为员工邮箱域名。安装前确认 CPU 支持 x86-64-v2，磁盘能同时容纳邮件、队列和备份，时间同步正常。不要直接复用原版 AGPL/SEL 数据库。

先在边界防火墙及主机防火墙限制入站访问，保留管理网 SSH。尤其要阻止外部访问 TCP 8080，初始管理监听器可能绑定所有网卡。同时检查 IPv4 和 IPv6。检查其他邮件服务和反向代理是否已占用端口，存在冲突时先制定迁移方案。

```bash
uname -m
/lib64/ld-linux-x86-64.so.2 --help | grep x86-64-v2
sudo ss -lntp
timedatectl status
df -h /var /srv
sudo apt-get update
sudo apt-get install -y ca-certificates curl libstdc++6 python3 unzip
```

## 2. 下载并核验发行包

```bash
set -e
release=v1.1.1
pkg=mailnora-$release-linux-amd64
url=https://github.com/richiewen8/mailnora/releases/download/$release
mkdir -p "$HOME/mailnora-install"
cd "$HOME/mailnora-install"
curl -fLO "$url/$pkg.tar.gz"
curl -fLO "$url/$pkg.tar.gz.sha256"
sha256sum -c "$pkg.tar.gz.sha256"
tar -xzf "$pkg.tar.gz"
cd "$pkg"
./mailnora --version
unzip -t webui.zip index.html "*-app.json"
```

检查输出应包含校验成功、组件版本 1.3.0 以及两个文件测试通过。若校验失败，停止安装。对应源码见包内 SOURCE。

## 3. 安装服务

下列步骤只用于新服务器。若已有同名账号、服务、配置或数据，请先检查原部署。备份目录建议位于独立磁盘，先挂载到 `/srv/mailnora/online`，再设置权限。

```bash
sudo useradd --system --user-group --home-dir /var/lib/mailnora --no-create-home --shell /usr/sbin/nologin mailnora
sudo install -d -m 0755 /opt/mailnora
sudo install -d -o mailnora -g mailnora -m 0700 \
  /etc/mailnora /var/lib/mailnora /var/log/mailnora /srv/mailnora/online
sudo install -m 0755 mailnora /opt/mailnora/mailnora
sudo install -m 0644 webui.zip mailcheck.py /opt/mailnora/
sudo install -m 0644 mailnora.service /etc/systemd/system/
printf 'MAILNORA_HOSTNAME=mail.example.org\nMAILNORA_RECOVERY_MODE_BIND=127.0.0.1\n' | sudo tee /etc/default/mailnora
sudo systemd-analyze verify /etc/systemd/system/mailnora.service
sudo systemctl daemon-reload
sudo touch /run/mailnora-bootstrap
sudo systemctl start mailnora
sudo journalctl -u mailnora -n 60 --no-pager
```

服务以专用账号运行，由 systemd 授予低端口绑定能力。日志中包含一次性管理员密码，请勿转发。首次启动标记只用于初始化，重启系统后自动消失。

## 4. 初始化并验收

在管理员电脑建立 SSH 隧道，替换实际 SSH 用户和主机地址。

```bash
ssh -N -L 18080:127.0.0.1:8080 operator@mail.example.org
```

浏览器打开 http://127.0.0.1:18080/admin/ ，用临时账号 admin 完成向导。选择内部账号目录、RocksDB 路径 `/var/lib/mailnora/` 和默认正文存储。保留 8080 监听器供本机探测。保存永久管理员凭据，配置 TLS 证书与续期、DKIM 和专用测试邮箱。若选择自动签发，按验证方式准备 DNS 或开放对应验证端口。

在服务器上检查初始化结果。只有两项检查都成功才移除首次启动标记并启用开机启动。

```bash
sudo test -s /etc/mailnora/config.json && sudo test -s /var/lib/mailnora/CURRENT && \
  sudo rm /run/mailnora-bootstrap
sudo systemctl restart mailnora
sudo systemctl enable mailnora
sudo systemctl status mailnora --no-pager
curl -fsS http://127.0.0.1:8080/healthz/ready
sudo ss -lntp
```

| TCP 端口 | 用途 | 开放范围 |
|---|---|---|
| 25 | 邮件服务器间 SMTP | 对外收发时允许双向通信 |
| 443 | HTTPS 管理与账户界面 | 按业务及证书验证需要限制 |
| 465 | 加密 SMTP 提交 | 员工客户端 |
| 993 | IMAPS 收信 | 员工客户端 |
| 8080 | 初始化、健康检查 | 仅本机和 SSH 隧道 |

未使用的 POP3S、ManageSieve 等端口保持关闭。配置主机 A 记录、有可用 IPv6 时的 AAAA、邮箱域 MX、公网 IP 的 PTR 及 SPF、DKIM、DMARC。证书生效后，在能解析该主机名的服务器上运行以下命令，按提示输入专用邮箱密码。

```bash
python3 /opt/mailnora/mailcheck.py mail.example.org probe@example.org
```

脚本通过 465 发信并在 993 只读核对最近 50 封邮件的 Message-ID。切换 MX 前还应与外部邮箱双向测试，检查认证结果、附件、拒绝未授权中继、证书续期、队列和磁盘告警。单机停机期间服务不可用。

## 5. 备份与恢复演练

在管理界面 DataRetention 中设置文件系统备份目标 `/srv/mailnora/online`、周期与完整校验 `full`，手动触发一次备份任务并确认成功。配置文件需另行保存。将备份目录、配置和对应版本发行包复制到受保护的异机存储，单独保管加密密钥。

```bash
sudo install -d -m 0700 /root/mailnora-recovery
sudo install -m 0600 /etc/mailnora/config.json /etc/default/mailnora /root/mailnora-recovery/
sudo find /srv/mailnora/online -name manifest.json -print
```

在独立、断开对外邮件投递的恢复主机重复安装步骤，**不要创建首次启动标记或启动服务**。放回原 /etc/default/mailnora、config.json 和备份目录，确保服务账号能读取备份。目标数据目录必须为空。下例从最新原生备份恢复，指定历史版本可追加 `--backup-name 备份名称`。加密备份追加 `--backup-key-file 密钥文件路径`，文件需包含对应 Base64 密钥。

```bash
sudo systemctl stop mailnora
sudo install -o mailnora -g mailnora -m 0600 /root/mailnora-recovery/config.json /etc/mailnora/config.json
sudo install -m 0600 /root/mailnora-recovery/mailnora /etc/default/mailnora
sudo -u mailnora /opt/mailnora/mailnora \
  --config /etc/mailnora/config.json --restore-backup /srv/mailnora/online
sudo systemctl start mailnora
curl -fsS http://127.0.0.1:8080/healthz/ready
```

核对历史邮件、附件、权限和未投递队列。确认旧实例已停止对外服务后再切换。不要对正在运行的数据库直接复制数据文件，也不要同时放行两套投递队列。仓库中的 snapshot.py 专用于 Docker 命名卷，物理机使用以上原生恢复命令。

## 6. 升级与回滚

升级前保存配置、旧发行包和已验证的备份，记录基线版本。维护窗口停止服务，整体替换程序和 WebUI，再启动并执行健康与收发检查。若数据格式已改变，使用旧版本和升级前备份在空目录恢复，先核对切换后新增邮件。排错时查看 `sudo journalctl -u mailnora` 和 `/var/log/mailnora/`。如果启动保护报错，先核对数据盘挂载、CURRENT 和配置，避免重新初始化生产库。

## 旧版迁移

仅限 v1.0.1 一键安装的默认本地 RocksDB。先验证异机备份，保存旧安装包、配置、环境文件和证书，预留一份数据副本的空间。暂停收信与用户写入，在维护窗口执行以下命令。

~~~bash
curl -fsSL https://github.com/richiewen8/mailnora/releases/latest/download/install-ubuntu.sh -o install-ubuntu.sh
read -rp "输入原邮件服务的 systemd 单元名称 " old_service
sudo systemctl disable --now "$old_service"
sudo bash install-ubuntu.sh --migrate
sudo systemctl status mailnora --no-pager
~~~

脚本复制旧库与配置，保留旧目录，旧日志和备份路径通过服务专用挂载指向新位置。历史备份需单独保管。核对管理界面、历史邮件、收发和备份任务后再开放写入。迁移中断时先检查新目录，勿清空旧库。未产生新邮件时可停用 mailnora 并重新启用旧服务。已有新邮件须先核对和转移增量，避免丢信。

## 可选的统一登录和独立登录

Mailnora 使用本地邮箱目录时，可另外接入组织的 Keycloak。门户和邮件服务注册为同一发行者下的不同应用，共用身份平台的浏览器会话。门户网址通常与发行者地址不同。未配置时不请求任何身份平台。请在首次初始化完成、建立本地邮箱并验证独立管理员账号后再启用。

### 1. 在身份平台登记应用

- 在门户使用的同一 realm 新建或复用公开客户端，启用授权码流程和 PKCE S256，不在 WebUI 填写密钥。使用专门分配给邮件服务的客户端 ID。
- 分别登记精确回调地址 `https://mail.example.org/admin/oauth/callback` 和 `https://mail.example.org/account/oauth/callback`，Web Origins 填 `https://mail.example.org`。替换为实际 HTTPS 地址。
- 确保授权响应包含 `iss`，允许 `openid profile email`。为该客户端添加 Audience 映射，使签名 JWT 访问令牌的 `aud` 包含该客户端 ID、`azp` 等于该 ID、`typ` 为 `Bearer`。使用访问令牌，禁止用 ID Token 替代。
- 邮件服务器和浏览器都需能访问内网发行者、信任其证书并保持时间同步。使用内网 CA 时先将可信根证书导入操作系统和浏览器。无需开放互联网出口。
- 保持 Mailnora 的 Authentication 目录为内置目录，WebUI 原有本地 OAuth 客户端设置不变。若已全局切换到外部目录，请先备份并评估切回内置目录的影响。本附加入口不会覆盖外部目录策略。

### 2. 在邮件主机配置

用下列格式创建 `/etc/mailnora-sso.json`。示例地址、客户端和用户均需替换。发行者必须与发现文档中的 issuer 完全一致，不能填写门户首页或发现文档的完整 URL。默认只允许手工绑定。`accounts` 中每个键是该邮件客户端在当前 realm 中取得的稳定用户标识 `sub`，值是 Mailnora 已有的主邮箱地址。不能使用邮箱别名。账号权限仍由本地邮箱决定，不同步管理员角色，不自动创建账号。

```json
{
  "issuer": "https://id.example.org/realms/company",
  "client_id": "mailnora-web",
  "accounts": {
    "replace-with-user-sub": "alice@example.org"
  }
}
```

#### 首次登录时按已验证邮箱自动绑定（可选）

仅在组织能保证邮箱唯一、验证可靠、离职账号及时停用时启用。请确认用户无法自行标记邮箱已验证，修改地址后必须重新验证。在 Keycloak 的邮件客户端作用域中将 `email` 和布尔值 `email_verified` 写入签名的访问令牌。只在 ID Token 或 UserInfo 中返回这些字段无法完成首次绑定。

普通员工无需逐一登记。将上面的配置替换为以下内容，按实际部署修改发行者和客户端 ID。

```json
{
  "issuer": "https://id.example.org/realms/company",
  "client_id": "mailnora-web",
  "auto_bind_verified_email": true,
  "auto_create_verified_email": false,
  "allowed_domains": ["example.org"],
  "default_quota_mib": 2048,
  "receive_only": false
}
```

- 每次统一登录都要求 `email_verified` 为布尔值 `true`，且 `email` 匹配已存在的普通用户主邮箱。拒绝别名、域别名、管理员、自定义角色或自定义权限账号。默认不开新邮箱，不同步密码。
- 仍可添加 `accounts` 手工绑定管理员等例外账号。手工绑定优先，其目标邮箱不参与自动匹配。请只填写主域名下的主邮箱。
- 首次成功后，Mailnora 将发行者和 `sub` 与本地账号、主地址及创建时间绑定。后续凭同一身份进入原邮箱，认证中心修改邮箱不会切换到其他邮箱。其他身份不能自动接管已绑定账号。
- 自动绑定记录随数据库数据备份。恢复时一并恢复数据和配置。关闭 `auto_bind_verified_email` 后只有手工绑定可用，已存记录保留。没有手工绑定时可直接移除统一登录环境变量。
- 邮箱改名、账号交接或更换发行者前，先在身份平台停用旧身份并撤销会话，等待已发放的访问令牌过期。核实新身份后使用手工绑定并重启服务。手工覆盖不会清除历史自动绑定，删除覆盖前应确认旧身份无法再登录。

#### 应用配置

```bash
sudo install -o root -g mailnora -m 0640 ./mailnora-sso.json /etc/mailnora-sso.json
sudoedit /etc/default/mailnora
```

在环境文件中保留已有内容，另加一行 `MAILNORA_SSO_CONFIG=/etc/mailnora-sso.json`。执行 `sudo systemctl restart mailnora`。修改绑定后也需要重启。备份时另行保存此文件。移除邮箱或重新分配邮箱地址前，请按上面的交接步骤处理。容器模式可将配置文件只读挂载，并将同名环境变量设置为容器内文件路径，确保服务用户可读。

### 3. 登录、验收与回退

| 入口 | 行为 |
|---|---|
| `/account/`、`/admin/` | 未登录时默认跳转到已配置的身份平台 |
| `/account/login`、`/admin/login` | 选择统一登录或独立登录 |
| `/account/login?local=1`、`/admin/login?local=1` | 直接使用 Mailnora 的本地登录流程，无需访问门户 |
| `/api/sso` | 返回公开客户端参数，未启用时返回 null，不公开绑定表 |
| `/api/login-domain` | 仅返回本地登录页使用的默认邮箱域名，初始化和恢复模式返回空值 |

本地登录框以 `user@默认邮箱域名` 提示格式。它取自 Mailnora 的系统设置，和浏览器访问的主机名、安装器预检的 DNS 区域相互独立。未配置或读取失败时，页面提示输入完整邮箱地址。多域用户仍可使用自己的完整主邮箱地址登录。

未启用自动开户时，先在 Mailnora 中创建普通用户邮箱，确保主地址与认证中心已验证的邮箱一致，再授予门户应用访问权限。若启用首次开户，可省略管理员创建邮箱的步骤。无需把企业临时密码复制到邮件系统。

先保留独立管理员会话，在另一浏览器登录门户再进入邮件应用，检查无需再次输入密码、邮箱身份正确且不符合绑定条件的用户被拒绝。其他网站也要接入同一身份平台并分配权限。浏览器单点登录不会自动登录 SMTP 或 IMAP。退出邮件应用后，身份平台可能仍保留会话，共用设备应同时退出门户。

若身份平台不可达或配置错误，使用独立入口登录，查看 `sudo journalctl -u mailnora -b`。启动时发现失败会停用统一入口，恢复后重启服务。要关闭统一登录，移除环境文件中的 MAILNORA_SSO_CONFIG 并重启。

## 企业统一认证升级与验收

本节适用于包含企业认证中心的新版包。发行者和客户端 ID 只从受保护的配置文件读取，不允许通过浏览器替换信任的身份平台。已有站点先保留 `/admin/login?local=1` 管理员应急会话。确认本地管理员拥有独立密码，并验证应急登录可用。

### 一、升级前

1. 按第 5 节完成数据备份，另存原安装包、`/etc/default/mailnora`、`/etc/mailnora/config.json`、实际 SSO 文件、证书路径和 systemd 覆盖配置。确认证书续期任务归属。记录当前服务版本、证书指纹和一封测试邮件的 Message-ID。备份文件含凭据，按密钥保护。
2. 核实 Keycloak 中邮件应用仅允许获授权员工取得令牌。邮件客户端要独享，使用公开客户端、授权码和 PKCE S256，禁用密码授权与服务账号。不要为此客户端启用任意令牌交换。TrustForge 现有专用客户端沿用原 ID 和登录流程，不要随产品名改名。工作台跳转至 `/account/`，不要直接跳到回调地址或独立登录页。
3. 在访问令牌中核验 `iss`、`sub`、`aud`、`azp`、`typ=Bearer`、`iat`、`exp`、`email`、`email_verified=true`。若存在 `nbf`，生效时间不得晚于当前时间。系统校验签名和访问令牌用途。不要将真实令牌粘贴至在线解析网站、日志或工单。管理员需通过可信员工资料验证地址归属。仅填写邮箱、显示应用卡片或允许用户自行填写邮箱都不构成验证。
4. 可在邮件专用客户端映射实际获授的 Keycloak 领域角色，在服务器 JSON 增加 `"required_role": "实际角色名"`，此时签名访问令牌的 `realm_access.roles` 必须包含该角色。不要为所有人添加静态角色。若未配置此项，应用授权依赖 Keycloak 专用客户端的授权门禁及签名令牌的精确客户端、受众校验。先测试无权用户确实无法获得该客户端的令牌，再启用开户。撤权后已签发 JWT 可能在过期前仍可使用，紧急时同步暂停绑定或冻结账号，并撤销会话。
5. 先在隔离副本演练，维护窗口中按本文离线包方式升级。在线脚本只安装 GitHub 最新正式版，发布前不要用它代替本地候选包。已安装站点不重复初始化。升级会短暂停服，不重写已有邮箱数据库、SSO 配置、证书文件或外部续期任务。升级后对比证书指纹，并核对 443、465、993 和 SMTP STARTTLS。内部根 CA 必须受邮件服务器和终端信任。

### 二、管理员设置

使用本地管理员进入 `/admin/enterprise`，需同时有系统设置更新和账号更新权限。测试连接会重新加载本机配置、查询发现文档并比对发行者与客户端，实际授权和回调仍需浏览器验收。连接测试失败请先检查 `/api/sso`、内网 CA、DNS 和系统时间。

- 首次使用以文件为初始值。未列域时使用 Mailnora 默认邮箱域。只有已启用的主域可用于自动绑定，不能使用域别名。多域部署请显式列出全部允许的主域。原先跨域的自动绑定也要包含在允许列表中。
- 自动开户默认关闭。在页面启用自动绑定和首次开户后保存。只为普通用户创建邮箱，不生成或复制密码，员工首次访问前无法收信。开户要求账号库与数据存储共用数据库。已有同名邮箱不会被覆盖。自动权限仅支持系统普通用户和禁发邮件的普通用户。请先确认普通用户的默认角色未包含管理权限。
- 自动开户允许最长 64 字节的英文、数字、点、下划线和连字符，拒绝首尾点、连续点及 admin、administrator、root、postmaster、abuse。已有员工使用完整主邮箱匹配。域名策略、容量和禁发选项不批量修改已有账号。容量按 MiB 设置，0 沿用默认容量，上限 1048576 MiB。
- 保存后的策略按发行者和客户端 ID 写入数据库，优先于文件中的相同选项。开关控制自动绑定身份，手工绑定独立。管理员可按员工主邮箱查询自动绑定、暂停和恢复。暂停会阻止后续门户请求，保留原绑定和邮件，不会删除其他客户端的本地密码或断开已建立的连接。手工绑定由管理员在受保护文件中维护。任何身份都必须持续提交已验证且一致的主邮箱。改名或交接要先停用旧身份，再由管理员复核。
- 管理页面和账户页面使用同一个 Web 应用，权限由账号决定。账户页面用于管理个人设置。网页单点登录不会把身份平台密码同步给 SMTP、IMAP 客户端。

### 三、TrustForge 后续管理接口

`POST /api/mailboxes`，JSON 正文，仅开放给指定源 IP 和专用 Bearer 密钥。默认禁用。只向可信部署服务开放 HTTPS，限制防火墙源地址，使用直连或受信任的代理并防止伪造转发头。仅回环可用 HTTP 做本机测试。不得把管理密钥放入前端、聊天、浏览器或命令行参数。

生成至少 32 随机字节，使用十六进制文本作为 Bearer 密钥。通过密钥管理系统交付客户端。只将该文本本身（不含换行）的 SHA-256 小写十六进制摘要保存为 `MAILNORA_PROVISION_HASH`，把调用方 IP 写入 `MAILNORA_PROVISION_IP`，均位于 `/etc/default/mailnora`。重启服务生效。清除这两项并重启可禁用管理接口。管理接口还要求 SSO 配置有效、使用内置账号目录、共享数据存储。它不能修改 OIDC 配置、指定角色、删除账号或重设密码。

| action | 必需字段 | 行为 |
|---|---|---|
| create | email | 按当前策略预建普通邮箱，不自动绑定身份。已存在返回 409 |
| status | email | 查询账号 ID、冻结状态、绑定状态和显式容量。对机器隐藏 sub |
| quota | email、quota_mib | 修改容量，1 至 1048576 整数，不删除历史邮件 |
| freeze | email | 停用账号权限，撤销本地 OAuth 授权，保留数据。不会强制断开所有既有长连接 |
| signature_profile | email、mailbox_id、profile | 使用 status 返回的数值 ID，写入普通员工必要的对外签名资料。profile 包含 name、department、title、phone 四个字符串，各不超过 256 字节，整体替换。冻结或 ID 不匹配返回 409 |
| restore | email | 仅恢复通过本接口冻结的账号，恢复原普通或禁发策略 |

请求示例为 `{"action":"status","email":"alice@example.org"}`。不得传入管理员、特殊权限账号或手工保留的地址。HTTP 200 表示成功，400 表示参数或账号不符合限制，403 表示无权，404 表示未找到，409 表示冲突，503 表示配置不可用。失败时先查询状态再决定是否重试。机器密钥不能用于 `/api/enterprise` 管理员页面。当前版本不自动修改 TrustForge 侧代码。

### 四、验收与故障处理

1. 先用无痕窗口独立登录本地管理员，确认可读取旧邮件、账号和策略。检查 `/api/login-domain` 返回实际邮箱域名。保持此窗口可用。
2. 用另一个浏览器登录工作台，点击企业邮箱。回调后 `/jmap/session` 应返回 200，重新访问不应再要求密码。核对普通用户身份、配额及收发邮件。未授权、未验证和身份冲突必须被拒绝。拒绝 Bearer 令牌时不应收到 Basic 质询。
3. 若页面提示身份验证失败，只记录时间、响应码、访问路径和日志事件。不要复制完整回调 URL 或请求头。通过 `sudo journalctl -u mailnora -b --no-pager` 在本机查找 SSO、认证失败和连接错误。区分访问令牌校验失败、邮箱未验证、邮箱变化、域限制和开户关闭。避免开启请求体或认证头跟踪。
4. 需要回退时先停用门户授权并暂停开户。旧版本不理解新增的暂停策略，回退前从环境文件移除 `MAILNORA_SSO_CONFIG` 和管理接口变量，保留本地应急登录。使用原包内脚本和经过校验的原安装包按离线方式回退程序，保留数据和证书路径。重启后复查旧邮件、服务和证书。旧版无法读取新增配置时不要重复初始化，按第 5 节在隔离机器恢复升级前快照。先核对升级后新增邮件和账号，再决定切换，禁止直接覆盖生产数据目录。

## v0.0.11 管理员委派与统一签名

### 开启前

已有 Ubuntu 26.04 单机使用 --admin-domain 显式启用。仅执行普通 --offline 升级不会主动开启委派。新装先完成本地初始化、证书和员工 SSO 配置。先从独立浏览器核实 /admin/login?local=1 能用现有本地管理员登录。请保留本地应急管理员。统一登录使用独立的请求级管理身份，无需与本地 admin 邮箱关联。不得把工作台账号名填到手工绑定表。原有管理员手工映射需先核实、另行备份、移除，再启用。不要把已有配置文件、机器凭据或摘要发给他人。

在 /etc/default/mailnora 中保留 MAILNORA_SSO_CONFIG、MAILNORA_PROVISION_IP 和 MAILNORA_PROVISION_HASH。后者必须是已有的 64 位小写十六进制摘要，不要再哈希。核对接入两端时只在受控主机本地操作。检查 CA 信任、系统时间、A/MX、内网 HTTPS、issuer 和客户端。安装前脚本验证发现文档及无凭据授权探测返回 403。预检不能代替真实审批验收，也不能证明摘要一致。

员工使用 tf-mailnora 与 /account/oauth/callback。委派管理员使用 tf-mail-admin 公共客户端，标准授权码、PKCE S256、openid profile email，回调只注册 https://mail.trustforge.internal/admin/oauth/callback。管理员令牌须具有对应受众、精确的 azp 和有效 UUID sub。操作人以 issuer 加 sub 识别。两条入口隔离授权码状态、令牌与刷新。升级后旧浏览器会话需要重新登录。工作台管理员无需创建同名邮箱。

### 安装与回退

在维护窗口操作。先验证独立备份可用，确认 /var/backups 有足够空间容纳完整数据目录和程序副本。启用时脚本会短暂停止服务，冷备份 /var/lib/mailnora、程序、服务单元、环境、配置与 SSO 文件。目录仅限 root 访问，需按企业要求加密保护及管理保留期限。外部 CA、证书、续期任务及自定义系统配置应另行备份，脚本不会替换它们。安装包放在用户家目录，使用校验文件核对后执行。

```bash
kit=mailnora-v0.0.13-ubuntu-26.04-amd64-offline
sha256sum -c "$kit.tar.sha256" && tar -xf "$kit.tar" && sudo bash "$kit/install-ubuntu.sh" --offline --admin-domain trustforge.internal mail.trustforge.internal
```

升级后脚本写入 MAILNORA_ADMIN_DOMAIN 并检查 /api/sso。启动或元数据检查失败会尝试恢复旧程序及环境文件。若需要撤回一次成功升级，先在 TrustForge 撤销授权，暂停账号变更，确认 /var/backups/mailnora-admin.latest 指向本次升级的备份。执行以下命令。

```bash
sudo bash mailnora-v0.0.13-ubuntu-26.04-amd64-offline/install-ubuntu.sh --rollback-admin
```

此命令恢复升级前程序、环境和单元，不覆盖数据库、新邮件、当前证书或本地密码。若之前已启用管理域，回退会恢复当时设置。单独关闭委派时先确认历史手工映射已移除，删除环境文件中的 MAILNORA_ADMIN_DOMAIN 并重启服务。需要恢复数据库时先保全当前数据，在隔离主机验证备份，核对增量后再决定切换。

### 企业集成包 v0.0.13 与统一权限中心

本节使用本地构建的企业集成包，版本号沿用 v0.0.12 企业系列。不要将其当作公开 v1.1.1 的升级包。登录 Mailnora 服务器执行 `sudo cat /opt/mailnora/.release` 核实原版本。升级前先确认可从 /admin/login?local=1 登录，并核对系统时间、企业 CA 和备份空间。邮件服务在备份和程序切换期间会暂停。

Windows 进入仓库根目录后运行

```powershell
Set-Location .\artifacts\permissions-0.0.13
scp .\mailnora-v0.0.13-ubuntu-26.04-amd64-offline.tar .\mailnora-v0.0.13-ubuntu-26.04-amd64-offline.tar.sha256 venti@192.168.77.15:~/
ssh venti@192.168.77.15
```

使用上文安装命令。先升级 TrustForge，再启用邮箱端委派。旧平台管理员需要在权限中心申请“跨应用继承”并完成复核。若已有独立邮箱管理员授权或撤销记录，该记录优先。撤销独立授权后不能凭平台身份自动恢复。重新授权后重新登录，令牌签发时间必须晚于批准时间。

打开工作台的企业邮箱管理，进入 Mailnora 后台。管理请求逐次向工作台核验。只接受 HTTP 204 且恰有一个值为 approved 的 X-Mailnora-Decision，带 Age 响应头的缓存结果、超时和网络异常均拒绝。请勿在反向代理中缓存校验响应。平台委派仅构造本次请求的管理身份，不映射到 admin@trustforge.internal，也不创建本地账号。独立应急管理员仍可本地登录。审计以实际操作人的 issuer 和 sub 为准，邮箱等目标值记录为摘要。核对日志可用 `sudo journalctl -u mailnora --since today --grep MAILNORA_ADMIN_AUDIT`。请勿外发原始日志。

仅获邮箱应用管理权限的用户通过工作台管理普通员工邮箱，不获得原生管理后台权限。员工忘记密码时由 TrustForge 超级管理员核验身份并重置临时密码，Mailnora 不保存该密码，不修改独立应急账号。验收时使用测试员工和独立浏览器会话，核对员工不能打开后台，审批后管理员能进入，撤权后原管理会话不能继续操作。仅在隔离环境模拟身份服务和工作台中断。

### 权限与验收

1. 保留应急入口。使用独立浏览器检查未授权账号访问 /admin/ 被拒绝。平台管理员完成跨应用继承复核或单独的邮箱授权后，重新登录以获得签发时间严格晚于审批的令牌。管理会话的用户名为 TrustForge，操作人以审计中的 issuer 与 sub 区分。此身份不能代收发本地 admin 的邮件，也不会自动建立同名账号。
2. 服务端按每次受保护请求向 https://portal.trustforge.internal/api/v1/mail-admin/check 提交 issuer、subject、issued。只接受 HTTP 204 且 X-Mailnora-Decision 为 approved。TLS 异常、超时、重定向和拒绝均不能获得权限。委派只作用于管理 Web 请求，不授予邮件协议或长连接访问。委派管理员可以查看账号和域、管理统一认证策略和身份绑定、配置企业签名。后端限制通用 JMAP 写操作、凭据、授权令牌和未开放的管理接口，部分菜单可能返回 403。高权限维护请使用本地管理员。
3. 从工作台完成双人撤权，原标签页再发起管理请求必须失败。已显示的内容不会被远程抹除。运行 sudo journalctl -u mailnora -g MAILNORA_ADMIN_AUDIT --since today 核对时间、来源、issuer、sub、动作、目标和结果。不要开启认证头或请求体跟踪。
4. 在另一个会话用员工账号登录 /account/，检查收发、已验证邮箱绑定、首次开户和隔离。验证 HTTPS 443、SMTPS 465 与 IMAPS 993 证书链、主机名、到期时间，以及原有定时续期服务。断网场景仅在隔离环境模拟，确认本地应急登录仍可用。
5. /admin/signatures 按主域管理模板与公司 Logo，/admin/enterprise 管理 SSO。签名使用 {{name}}、{{department}}、{{title}}、{{phone}}、{{email}}。管理员可按主邮箱查询并维护资料。姓名为空时取账号显示名称或用户名。签名以可编辑正文形式用于 Webmail 新邮件、回复和转发，不修改已有草稿、历史邮件或第三方客户端。关闭策略恢复个人签名。不会从未验证的前端字段推断员工身份。

### 员工会话恢复

仅员工端 tf-mailnora 在页面可见且令牌临近到期时尝试刷新。重新联网、返回标签页或发起请求时也会检查。刷新被身份服务明确判为 invalid_grant 时，浏览器最多每分钟尝试一次新的授权码登录，仍有有效 Keycloak 登录态时可直接返回邮箱。若身份中心也已过期，则需要重新登录。页面跳转会丢失未保存的状态，重要邮件请及时保存草稿。网络中断不会直接清除刷新凭据。主动退出、应急登录和管理员授权失败不会自动重新授权。遇到冻结、撤权或身份校验失败请联系管理员核对权限，勿反复尝试密码。
当前 WebUI 提供简体中文和英文。账号地区选项与界面翻译资源分别管理，不因界面切换覆盖已保存的账号地区。登录页按主题使用一个品牌标志。

## 企业版 v0.0.13 员工客户端迁移

先升级 TrustForge，再在邮件机 192.168.77.15 执行。

```bash
cd ~
kit=mailnora-v0.0.13-ubuntu-26.04-amd64-offline
sha256sum -c "$kit.tar.sha256" &&
tar -xf "$kit.tar" &&
sudo bash "$kit/install-ubuntu.sh" --offline --admin-domain trustforge.internal mail.trustforge.internal &&
sudo systemctl is-active mailnora &&
curl -fsS https://mail.trustforge.internal/api/sso | python3 -m json.tool
```

员工客户端与令牌受众均为 tf-mailnora。TrustForge 原地更新旧 tf-stalwart 的客户端和 mail-audience 映射，保留客户端内部 ID、原用户组 tf-stalwart、角色 tf-access-stalwart、授权流程和回调。新旧客户端并存、非托管客户端或受众映射冲突时停止。Mailnora 仅替换本地 SSO 配置的 client_id，保留 issuer、账号绑定和原文件权限。管理员仍为 tf-mail-admin。检查返回 client_id 为 tf-mailnora、admin_sso 为 true。
回滚时先核实 /var/backups/mailnora-admin.latest 属于本次升级。在邮件机执行 `sudo bash ~/mailnora-v0.0.13-ubuntu-26.04-amd64-offline/install-ubuntu.sh --rollback-admin`。若原客户端为 tf-stalwart，再在主机执行 `sudo python3 -I /opt/trustforge/deploy/bare-metal/setup-identity.py --mail-client tf-stalwart`。若主机迁移成功但邮件机尚未切换，只需还原主机客户端。重新登录核对。此操作保留新邮件和平台权限历史，完整系统回退请用升级前备份。
