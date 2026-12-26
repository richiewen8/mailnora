# 单机企业邮箱运行手册

适用于 Linux、Docker Engine、支持 `!reset` 的 Docker Compose 和 Python 3.11 及以上版本。从仓库根目录运行命令。使用默认 RocksDB、默认邮件正文存储和内部账号目录。外部数据库、对象存储和自定义挂载需要单独的备份方案。单机故障会中断服务。

## 初始化

为服务器准备独立域名和磁盘空间。将下面的示例域名改为实际主机名，保存到仓库根目录的 `.env`。不要提交该文件。

```dotenv
MAIL_HOSTNAME=mail.example.org
ADMIN_PORT=8080
MAIL_IMAGE=mailnora:local
BACKUP_DIR=/srv/mailnora/online
```

```bash
docker compose build mail
docker compose up -d --no-build
docker compose logs mail
```

初始管理员密码只显示在本机日志中。限制日志访问，通过 SSH 本地转发访问远端的 127.0.0.1:8080，在浏览器打开 http://127.0.0.1:8080/admin/ 。完成向导并妥善保存永久管理员凭据。保留默认数据路径 `/var/lib/mailnora/`、HTTP 8080 监听器及默认日志目录。完成配置后重启。

```bash
docker compose restart mail
curl -fsS http://127.0.0.1:8080/healthz/ready
docker compose exec -T mail test -s /var/lib/mailnora/CURRENT
```

如需 TLS 自动签发，提前确认所选验证方式的 DNS 或端口要求。检查主机 A/AAAA、MX、反向 PTR、SPF、DKIM 和 DMARC，确认运营商允许 TCP 25 双向通信。只为实际可用的地址发布记录。用专门测试账号验收，管理员启用多因素认证。

## 上线与值守

在防火墙仍限制外部访问时启用公网配置，先从受控测试主机验证。只开放 SMTP 25、HTTPS 443、加密提交 465 和 IMAPS 993。此配置要求已有 config.json 和 RocksDB CURRENT 文件。未完成初始化时服务将拒绝启动。检查 HTTPS 管理界面的访问策略。

```bash
docker compose -f compose.yaml -f compose.public.yaml up -d --no-build
python3 ops/mailcheck.py mail.example.org probe@example.org
```

脚本验证 TLS 证书，提示输入专用测试邮箱的密码，经 SMTP 发一封带唯一 Message-ID 的邮件，并在只读 IMAP 收件箱最近 50 封邮件的标头中查找该邮件。私有 CA 可加 `--ca-file`。自动化可通过受保护的环境注入 `MAILCHECK_PASSWORD`，避免把密码写入脚本或命令行。脚本会保留探测邮件，请设置探测邮箱的清理策略。

本地投递通过后，再与独立外部邮箱双向收发并检查认证结果、退信与延迟。确认未授权用户不能向外域中继。接入现有告警系统，监测 `/healthz/live`、`/healthz/ready`、探测脚本退出码、磁盘余量、队列积压、证书有效期和最后成功备份时间。Docker 健康检查不会自动重启仍在运行的异常进程。

## 在线备份

将 BACKUP_DIR 放在独立的备份磁盘，确保 UID 2000 有写入权限。以下命令按示例路径执行。

```bash
sudo install -d -o 2000 -g 2000 -m 0700 /srv/mailnora/online
docker compose -f compose.yaml -f compose.public.yaml -f compose.backup.yaml up -d --no-build
umask 077
mkdir -p backups
docker compose cp mail:/etc/mailnora/config.json backups/config.json
```

在管理界面 DataRetention 中将 backupTarget 设为 FileSystem，路径填 `/backup`，设置 backupSchedule，选择完整校验（backupVerify 的 API 值为 `full`）。默认未启用。建议先运行一次备份任务，确认任务成功并能从宿主机读取备份。按可接受的数据丢失时间设置频率。配置变化后重新保存 config.json。使用加密时将可恢复的 Base64 密钥单独保管。

将成功的备份、配置和对应镜像版本保存到异机，并按企业策略执行保留和空间报警。不要将唯一副本留在邮件服务器。Compose 更新时使用与启动一致的所有 `-f` 参数，避免丢失挂载。不要执行 `docker compose down -v`。

## 维护窗口冷备份

```bash
umask 077
mkdir -p backups
file="backups/mail-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
python3 ops/snapshot.py backup "$file"
python3 ops/snapshot.py verify "$file"
curl -fsS http://127.0.0.1:8080/healthz/ready
```

冷备份会停止运行中的 mail 容器，打包配置与整个本地数据卷，包括邮件和队列，随后启动原容器。停机时间随数据量增加。不要与在线备份、重启或升级同时执行。中途发生主机故障时先检查 `docker compose ps -a`，必要时执行 `docker compose start mail`。冷备档案未加密，必须限制访问、加密保存并单独保管校验值。SHA-256 可以发现意外损坏，无法证明来源可信。

## 恢复和切换

在隔离主机准备相同版本的镜像与 .env，阻断对外投递。只使用可信备份。以下两种恢复方法任选其一，目标项目必须是全新名称。

```bash
# 冷备份，旁边应有同名 .sha256 文件
python3 ops/snapshot.py restore "$file" --project drill
# 或从原生在线备份目录读取最新备份，加密备份还要传 --key /path/to/key
python3 ops/snapshot.py restore-native /srv/mailnora/online --config backups/config.json --project drill
```

原生恢复要求 UID 2000 可读备份及密钥。恢复过程不启动邮件服务。恢复失败时保留现场，用另一个全新项目名重试。确认生产实例已隔离，再执行 `docker compose -p drill start mail`。验证就绪状态、历史邮件、附件、账号权限、队列和本地投递。避免旧队列重复外发。切换时停用旧实例，使用相同项目名和完整 Compose 参数启动，重新启用备份。后续冷备份也要指定 `--project drill`。记录恢复耗时与最新可读邮件时间。

## 回归测试

在非生产 Docker 主机执行 `bash ops/test_snapshot.sh` 测试临时数据卷的备份、恢复、损坏和覆盖保护。构建镜像后执行 `bash ops/test_delivery.sh`，使用隔离容器和临时测试域，检查初始化、收发、冷恢复及在线备份恢复。两项测试都会清理各自创建的临时项目和卷。2026-12-18 的隔离测试已通过上述流程，两个恢复实例均读回同一 Message-ID。测试使用临时自签名证书和手动触发的在线备份。真实生产域名、证书、外部双向投递、定时任务、异机恢复和目标并发量仍须单独验收。

## 旧版迁移

先用旧版工具备份并验证，保留旧版镜像、配置和恢复工具。用旧版 Compose 文件执行 docker compose down，禁止添加 -v。升级代码后沿用原项目名与原卷，例如先设置原项目名，再执行 docker compose -p "${OLD_PROJECT:?请设置原项目名}" up -d --build。生产环境还需沿用原有的 -f 文件组合和环境变量。检查三个卷是否指向原数据，验证历史邮件后再开放访问。以后所有 Compose 和 snapshot.py 操作都要指定原项目名（分别使用 -p 和 --project）。旧版离线快照请使用对应版本的工具恢复后再迁移。
