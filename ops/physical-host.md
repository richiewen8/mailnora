# Mailnora 物理机部署与恢复

本文适用于 Ubuntu 26.04 amd64 和 Debian 13 amd64，使用 systemd 和本机 RocksDB。目标机无需 Docker、Rust 或 Node.js。Mailnora v1.1.1 包含服务端 1.3.0 和 WebUI 2.3.1，执行 `mailnora --version` 显示的是组件版本。

## Ubuntu 26.04 一键安装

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

用下列格式创建 `/etc/mailnora-sso.json`。示例地址、客户端和用户均需替换。发行者必须与发现文档中的 issuer 完全一致，不能填写门户首页或发现文档的完整 URL。每个键是该邮件客户端在当前 realm 中取得的稳定用户标识 `sub`，值是 Mailnora 已有的主邮箱地址。不能使用邮箱别名。账号权限仍由本地邮箱决定，不同步管理员角色，不自动创建账号。

```json
{
  "issuer": "https://id.example.org/realms/company",
  "client_id": "mailnora-web",
  "accounts": {
    "replace-with-user-sub": "alice@example.org"
  }
}
```

```bash
sudo install -o root -g mailnora -m 0640 ./mailnora-sso.json /etc/mailnora-sso.json
sudoedit /etc/default/mailnora
```

在环境文件中保留已有内容，另加一行 `MAILNORA_SSO_CONFIG=/etc/mailnora-sso.json`。执行 `sudo systemctl restart mailnora`。修改绑定后也需要重启。备份时另行保存此文件。移除邮箱或重新分配邮箱地址前，先删除旧绑定并重启。容器模式可将配置文件只读挂载，并将同名环境变量设置为容器内文件路径，确保服务用户可读。

### 3. 登录、验收与回退

| 入口 | 行为 |
|---|---|
| `/account/`、`/admin/` | 未登录时默认跳转到已配置的身份平台 |
| `/account/login`、`/admin/login` | 选择统一登录或独立登录 |
| `/account/login?local=1`、`/admin/login?local=1` | 直接使用 Mailnora 的本地登录流程，无需访问门户 |
| `/api/sso` | 返回公开客户端参数，未启用时返回 null，不公开绑定表 |

先保留独立管理员会话，在另一浏览器登录门户再进入邮件应用，检查无需再次输入密码、邮箱身份正确且未绑定用户被拒绝。其他网站也要接入同一身份平台并分配权限。浏览器单点登录不会自动登录 SMTP 或 IMAP。退出邮件应用后，身份平台可能仍保留会话，共用设备应同时退出门户。

若身份平台不可达或配置错误，使用独立入口登录，查看 `sudo journalctl -u mailnora -b`。启动时发现失败会停用统一入口，恢复后重启服务。要关闭统一登录，移除环境文件中的 MAILNORA_SSO_CONFIG 并重启。
