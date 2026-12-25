# OswiiGo Forum 0.9.0 · Database setup / 数据库部署

[中文说明](#数据库安装与升级)

## New installations

The Linux amd64 and arm64 release includes the Go server and all three database drivers. Extract the complete ZIP, change to its root and run `./start.sh`. For a new Docker deployment use `docker compose -p oswiigo-forum up -d --build` instead. Building from source with `npm ci && npm start` requires Go 1.26+ and Node.js 24+.

1. Give the service account read access to the program and `dist/`, execute permission for the launcher and server, and exclusive read/write access to a persistent `DATA_DIR`. Use an absolute path outside the public web root. The default is `./data` in the working directory. On Unix, use mode `0700` on the directory and `0600` on secret files. Keep the directory on a filesystem with working locks and hard links.
2. Open [the local installer](http://127.0.0.1:4180/install.html). The defaults are `HOST=127.0.0.1` and `PORT=4180`. For direct access on a private network, bind `HOST` to the server's private interface and visit `http://SERVER-IP:PORT/install.html`. For a domain, set `PUBLIC_ORIGIN=https://forum.example.org`, forward the original `Host` header and **all paths** through the HTTPS reverse proxy to Go, and visit `https://forum.example.org/install.html`. Serve the installer through Go so it can enforce the installation lock. Never expose the extracted directory as a static file listing.
3. Restrict access during setup. Use HTTPS or a local tunnel before submitting secrets. With a public origin or a non-loopback listener, read the generated token privately from `DATA_DIR/setup-token`, or provision `SETUP_TOKEN` with at least 16 random characters. Docker uses `/app/data`. The server requires HTTPS or a loopback address for external database credentials entered in the browser.
4. Pass the environment checks, select a database, test the connection and enter site and administrator details. The connection test leaves the target database unchanged. The installer rechecks the target under a lock before creating the schema. It commits the administrator, site, default categories and installation identity together.
5. Open `/` for the forum or `/console` for administration. Once installed, `/install.html` returns HTTP 410 and setup submissions are refused. The server records `install.lock` and attempts to rename the installer to `install.html.disabled`. The database guard also works with a read-only program directory.

## Storage choices

| Engine | Where data lives | Default port |
| --- | --- | --- |
| SQLite | Local `DATA_DIR/forum.sqlite`, created automatically | — |
| PostgreSQL | Dedicated UTF-8 database, `public` schema | 5432 |
| MySQL 8.4 | Dedicated database with InnoDB and `utf8mb4` | 3306 |

For PostgreSQL and MySQL, create an empty database and a dedicated user. Multiple forums can share one database server with a separate database and account for each site. Grant connection, read, write, table and index creation, table alterations and foreign-key privileges within this database. PostgreSQL also needs `USAGE` and `CREATE` on `public`, access to its sequences and ownership privileges for schema changes. The wizard rejects occupied databases, including existing forums.

### Choose one credential source

- **Wizard** — Leave `FORUM_DB` unset or set it to `sqlite`. To connect to PostgreSQL or MySQL, enter the hostname, port, database, username, password and TLS mode. The server stores the external connection in `database.enc`, encrypted with `database.key`. Protect both files and `database.id` together. Anyone with all three can recover the credentials.
- **Server configuration** — Before first launch, set `FORUM_DB` and `DATABASE_URL` in the service environment or a private `.env` in the working directory. Process environment variables take precedence. The installer locks the configured engine and keeps the connection details out of the browser. Continue using this configuration after installation.

```dotenv
FORUM_DB=postgresql
DATABASE_URL=postgresql://<user>:<password>@db.example.org:5432/community
DB_SSL=verify-full
```

For MySQL, use `FORUM_DB=mysql` and `mysql://<user>:<password>@db.example.org:3306/community`. Replace the placeholders and percent-encode special characters in the credentials. Omit URL queries and fragments. `DATABASE_URL` alone does not select an external engine.

The default `verify-full` checks the certificate and hostname. Use a DNS name matching the certificate. For a private CA set `DB_SSL_CA_FILE` to the trusted PEM file. Inside containers, mount the file read-only and use its container path. `DB_SSL=disable` is restricted to `127.0.0.1`, `localhost` or `::1` with no custom CA. Local MySQL can use `DB_MYSQL_PUBLIC_KEY_FILE` pointing to a trusted copy of its public authentication key. Container loopback addresses refer to that container.

## Upgrade from a GitHub installation

### Upgrade 0.8.3 in place or switch editions

Free and Commercial use the same schema. Keep the existing engine and installation identity throughout an upgrade. Changing `FORUM_DB` or the URL does not migrate data between engines.

1. Record the current version, absolute `DATA_DIR`, environment, origin, proxy settings and TLS paths. Stop the old Node.js service and its automatic restarts before starting Go. Back up the entire private directory, including media, configuration, keys, `database.id` and SQLite journal files. Take a matching native backup of an external database including schema, data, indexes and sequences. Verify that the backups can be restored.
2. Extract the new package into a separate program directory. Preserve the old service configuration and explicitly set the **original absolute data path**. A relative `./data` would resolve under the new working directory. For Docker, retain the original Compose project name and named volume mounted at `/app/data`. A changed project name can select an empty volume.
3. For a wizard-configured external database, retain `database.id`, `database.key` and `database.enc`. An external `FORUM_DB` override conflicts with these stored credentials. For a server-configured database, supply the original engine, URL and TLS settings. Preserve any deployment secrets separately from the backup.
4. Start the Go service. It verifies the original installation ID and applies missing schema changes automatically. The 0.8.3 upgrade adds the site language switch, enabled by default, and optional per-user language preferences. Existing site language, accounts, topics, attachments and memberships stay in place. If the installer appears on an existing site, **stop and check the mount and settings** before proceeding.
5. Verify sign-in, posts, media and membership expiry dates. To use Commercial, get the full package and signed license from [the purchase page](https://oswiigo.com/checkout.html) or [download the full package again](https://oswiigo.com/checkout.html#download). Start the full package on the same database and upload the license in `/console/license`. First activation binds it to that installation. A general membership keeps its existing expiry and grants general member access.

For rollback, stop the service and restore the previous program, database, private directory and environment from the same backup point. Older programs reject newer schema versions.

## Capacity and recovery

- Run one active application instance per site. SQLite uses WAL, full synchronization, a single immediate writer and a separate read-only pool by default. Use local disk for SQLite. For larger or highly available databases, route PostgreSQL or MySQL connections to one writable primary with session affinity. Database failover and replication are deployment responsibilities. The application also depends on persistent local media, credentials and process-local state.
- `FORUM_READ_WORKERS` accepts 0–8. SQLite defaults to two reader connections plus its writer. External databases default to a shared pool of five connections. The external pool limit is the setting plus one. Zero limits the application to one connection. Read transactions see a consistent snapshot. Write transactions serialize per installation to protect permissions, review decisions and related records. More connections primarily help concurrent reads.
- Installation and upgrade take a short directory lock and, for server databases, an advisory lock. PostgreSQL and SQLite can roll back schema changes. MySQL commits schema statements separately. If MySQL setup is interrupted, inspect the dedicated database before retrying. The browser rejects any occupied database. A server-configured connection can resume a recognized unfinished schema with no committed site, users or installation identity.
- The pool checks replacement external connections against the original installation ID. Lost connectivity can return HTTP 503. Check whether a write completed before retrying it. There is no automatic fallback to another database. If the binding, credentials or schema fail verification, restore the matching configuration and storage before restarting. Keep the binding and lock files intact.

## 数据库安装与升级

### 新站安装

Linux amd64 和 arm64 发行包内含 Go 服务和三种数据库驱动。完整解压后，在包根目录运行 `./start.sh`。新建 Docker 部署可改用 `docker compose -p oswiigo-forum up -d --build`。从源码运行 `npm ci && npm start` 需准备 Go 1.26+ 和 Node.js 24+。

1. 服务账号需能读取程序和 `dist/`、执行启动脚本和服务程序，并独占读写持久化的 `DATA_DIR`。建议使用网站公开目录以外的绝对路径。默认值 `./data` 相对于启动目录。文件系统需支持文件锁和硬链接。Unix 目录权限建议为 `0700`，密钥文件为 `0600`。
2. 访问 [本机安装向导](http://127.0.0.1:4180/install.html)。默认监听 `127.0.0.1:4180`。如需内网通过 IP 访问，将 `HOST` 设为服务器内网地址并配置 `PORT`，打开 `http://服务器IP:端口/install.html`。域名部署需设置 `PUBLIC_ORIGIN=https://forum.example.org`，启用 HTTPS 反向代理并保留原始 `Host`，将包括 `/install.html` 在内的全部路径转给 Go。请勿公开静态托管整个解压目录。
3. 安装期间限制访问范围，通过 HTTPS 或本地隧道提交敏感信息。使用公网来源地址或监听非回环地址时，安装密钥保存在 `DATA_DIR/setup-token`，也可预设至少 16 个随机字符的 `SETUP_TOKEN`。Docker 数据目录为 `/app/data`。浏览器填写外部数据库凭证时，服务要求使用 HTTPS 或本机回环地址。
4. 依次检查环境、选择数据库、测试连接、配置站点并创建管理员。连接测试不会改动目标数据库。安装时重新加锁核验，站点、默认分类、安装身份和管理员记录在同一个事务提交。完成后访问 `/` 或 `/console`。此时 `/install.html` 返回 HTTP 410，安装接口拒绝再次提交。服务会记录 `install.lock`，并尝试将安装页改名为 `install.html.disabled`。程序目录只读时，数据库仍会阻止重复安装。

### 数据库和凭证

SQLite 默认在 `DATA_DIR/forum.sqlite` 创建数据库。外部数据库需提前准备专用空库和独立账号，同一数据库服务器可以承载多个站点，每站使用独立库。PostgreSQL 默认端口 5432，使用 UTF-8 和 `public` 模式。MySQL 8.4 默认端口 3306，使用 InnoDB 和 `utf8mb4`。账号需要连接、读写、建表、修改表、创建索引和外键权限。PostgreSQL 另需 `public` 下的 `USAGE`、`CREATE`、序列访问及升级时改表所需的所有权。

- **向导配置** — 保持 `FORUM_DB` 未设置或取值为 `sqlite`。在向导中填写外部数据库的主机、端口、库名、用户名、密码及 TLS 模式。连接信息加密保存在 `database.enc`，密钥在 `database.key`。持有这两个文件和 `database.id` 即可恢复凭证，请一并保护。
- **服务器预配置** — 启动前在进程环境或工作目录的私有 `.env` 中按上方示例设置 `FORUM_DB`、`DATABASE_URL` 和 `DB_SSL`。进程环境优先，向导会锁定连接。用户名和密码中的特殊字符需进行 URL 百分号编码，连接串不带查询参数和片段。单独设置 `DATABASE_URL` 不会启用外部数据库。

默认 `verify-full` 校验证书及主机名，私有 CA 可通过 `DB_SSL_CA_FILE` 指向受信任的 PEM 文件。容器内请只读挂载并填写容器路径。仅在未设置自定义 CA 且连接 `localhost`、`127.0.0.1` 或 `::1` 时可选 `disable`。本机 MySQL 如需固定认证公钥，可使用 `DB_MYSQL_PUBLIC_KEY_FILE`。容器内的本机地址仅指该容器。

### 从 0.8.3 原地升级或切换版本

1. 记录原版本、`DATA_DIR` 绝对路径、环境变量、域名、代理和 TLS 配置。停止旧 Node.js 服务和自动拉起任务，备份全部数据目录、附件、密钥及 SQLite 日志。外部数据库另做同一时间点的完整备份，包含结构、索引、序列和数据，确认可以恢复。
2. 将新包解压至独立目录，显式设置原数据目录的绝对路径。相对路径 `./data` 会随启动位置改变。Docker 保留原 Compose 项目名和挂载到 `/app/data` 的原数据卷，避免误用新空卷。
3. 向导配置的外部数据库沿用原 `database.id`、`database.key` 和 `database.enc`。新增外部 `FORUM_DB` 覆盖配置会触发冲突。服务器预配置的数据库则沿用原引擎、连接串和 TLS 配置。另行保存部署密钥。更改连接串无法完成跨引擎迁移。
4. 启动 Go 服务后自动核对原安装 ID 并补齐表结构。0.8.3 升级新增默认开启的多语言开关和可选的用户语言偏好，原站点语言、账号、帖子、附件及会员资料保留。旧站若出现安装向导，请立即停服核对挂载和配置。
5. 核对登录、帖子、附件和会员有效期。免费版与商业版共用数据库结构。[购买许可证](https://oswiigo.com/checkout.html)或[凭原许可证重新下载](https://oswiigo.com/checkout.html#download)完整程序包后，在原数据库上启动完整程序，原管理员进入 `/console/license` 上传许可证。首次激活绑定现有安装 ID。普通会员按原到期时间保留通用会员权益。
6. 如需回滚，停服后同时还原同一时间点的旧程序、数据库、数据目录和环境配置。旧程序会拒绝新版数据库结构。

### 并发与故障恢复

每站运行一个活跃应用实例。SQLite 使用本地磁盘、WAL、完整同步及单写连接，默认另有两个只读连接。外部数据库默认共用五个连接。`FORUM_READ_WORKERS` 可取 0 至 8，总连接上限为设置值加一。取 0 时共用单连接。读取事务使用一致快照，写事务按站点串行执行，保护权限和审核等跨表操作。增加连接主要改善并发读取。

高可用数据库需自行配置复制、故障切换和单一可写主库入口，保持连接会话状态。应用同时依赖持久化附件、凭证及进程内状态。安装和升级期间服务会获取短期目录锁及外部数据库的协作锁（advisory lock）。PostgreSQL 和 SQLite 支持回滚建表操作。MySQL 分步提交结构变更，若中断请先确认专用库状态。浏览器拒绝接入已有表的库。已识别且尚未提交站点、用户和安装身份的未完成结构，可通过服务器预配置连接继续初始化。

外部连接池建立替换连接时会核对原安装 ID。断连可能返回 HTTP 503，重试写入前先检查上次操作是否已提交。服务不会自动改用其他数据库。若启动时发现配置、身份或数据库结构不匹配，请保留绑定和锁文件，恢复对应配置和存储后重启。
