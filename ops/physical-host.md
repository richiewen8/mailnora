# Mailnora 物理机部署与恢复

本文适用于 Ubuntu 26.04 amd64 和 Debian 13 amd64，使用 systemd 和本机 RocksDB。目标机无需 Docker、Rust 或 Node.js。Mailnora v1.1.0 包含服务端 1.3.0 和 WebUI 2.3.1，执行 `mailnora --version` 显示的是组件版本。

## Ubuntu 26.04 一键安装

先按第 1 节检查 CPU、端口和防火墙。将示例主机名改为实际邮件服务器的完整域名。无需预先安装 Docker。如果缺少 curl，先执行 `sudo apt-get update && sudo apt-get install -y curl ca-certificates`。

```bash
curl -fsSL https://github.com/richiewen8/mailnora/releases/latest/download/install-ubuntu.sh -o install-ubuntu.sh && sudo bash install-ubuntu.sh mail.example.org
```

安装器调用 GitHub 最新正式版接口并校验对应版本的安装包。首次初始化只监听 127.0.0.1:8080。执行 `sudo journalctl -u mailnora -b --no-pager` 查看本次启动的临时密码，然后直接跳到第 4 节。完成向导后，常规 HTTP 监听器可能绑定所有地址，应持续限制公网访问 8080。

重复安装会保留 /etc/default/mailnora 和邮箱数据，相同程序和单元不会重启运行中的服务。升级前先按第 5 节备份，再运行 `sudo bash install-ubuntu.sh`。程序文件变化时会短暂停服；安装阶段启动失败会尝试恢复旧程序和服务单元，数据库需要单独恢复。配置和数据不匹配时应先检查挂载，避免初始化新库。

离线安装时将可信的脚本、安装包及同名 .sha256 文件放入同一目录，预装 curl、ca-certificates、libstdc++6 和 python3，再执行 `sudo bash install-ubuntu.sh mail.example.org --package ./mailnora-v1.1.0-linux-amd64.tar.gz`。仅使用官方发行包，校验值用于检测下载损坏。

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
release=v1.1.0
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

检查输出应包含校验成功、组件版本 1.3.0 以及两个文件测试通过。若校验失败，停止安装。对应源码见包内 SOURCE。仓库子目录中的上游 install.sh 使用另一种发行格式，此处使用根项目的整合包。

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
