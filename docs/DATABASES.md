# OsWiiGo Forum Free · Database setup

## Choose storage in the installer

Use Node.js 24 or later. Start the downloadable package with `npm start`. For a source checkout, first run `npm ci` and `npm run build`. For a new installation, use a dedicated data directory and an empty database. Open the installation page at `http://127.0.0.1:4180/` locally, or use the site's public HTTPS address. Keep the site private until setup is complete. If asked, enter the server's `SETUP_TOKEN` or read the generated token in `DATA_DIR/setup-token`.

| Engine | Storage | Default port |
| --- | --- | --- |
| SQLite (default) | Local `DATA_DIR/forum.sqlite` | None |
| PostgreSQL | Dedicated empty database, public schema | 5432 |
| MySQL 8.4 | Dedicated empty database, InnoDB and utf8mb4 | 3306 |

1. For SQLite, keep the default selection. For an external database, first create an empty UTF-8 database on your server and a dedicated account. A server can host multiple forums in separate databases. Limit the account to that forum's database. Allow connections, reads, writes, creation of tables and indexes, and sequence access. Grant PostgreSQL USAGE and CREATE on the public schema or MySQL REFERENCES and INDEX as appropriate.
2. Enter the host, port, database name, username, password and TLS mode. Test the connection. This check reads the database without creating tables or saving the settings. Only the final installation saves credentials. The installer rejects occupied databases, including other OsWiiGo installations.
3. Complete the site and owner details. The installer rechecks the target under the writer lock. External schema creation precedes the transaction. The site, owner, categories, installation identity and completion flag commit together. Setup closes once installation succeeds. The online console cannot switch databases.
4. Keep the private `DATA_DIR` volume across restarts even with an external database. Wizard credentials are encrypted in `database.enc` using the separate key in `database.key`. The `database.id` file binds the data directory to the installed forum. These files use owner-only permissions. Anyone with both the key and encrypted file can recover the credentials. Protect the volume and backups accordingly.

### TLS and connectivity

Choose `verify-full` to validate the server certificate and hostname. Use a matching DNS name, especially for MySQL. To trust a private CA, set `DB_SSL_CA_FILE` on the server to a trusted PEM certificate file. The `disable` mode is available for development on `localhost`, `127.0.0.1` or `::1` only. Local MySQL without TLS may require `DB_MYSQL_PUBLIC_KEY_FILE` pointing to a trusted copy of the server's public authentication key. Keep private keys out of these files.

For Docker Compose, run `docker compose -p oswiigo-forum-free up -d --build`. Provision external storage separately. A container's localhost refers to itself. Use a resolvable database hostname. Mount a private CA read-only and set its container path when needed.

## Preconfigure an external database on the server

To keep database credentials out of the browser, configure the server before first launch. Set `FORUM_DB` and `DATABASE_URL` in your deployment secret manager or a private `.env` beside package.json. Replace placeholders and percent-encode special characters in credentials. Omit query strings and fragments.

```dotenv
FORUM_DB=postgresql
DATABASE_URL=postgresql://<user>:<password>@db.example.org:5432/community
DB_SSL=verify-full
```

For MySQL use `FORUM_DB=mysql` and the corresponding MySQL URL on port 3306. With server configuration the wizard shows a locked connection. Keep the same settings and volume after setup.

## Connections and recovery

Run one application instance per database, close to its storage. A persistent writer session holds the external database advisory lock. All connections must reach the same primary and preserve session state. Avoid statement-level or transaction pooling and automatic replica routing.

`FORUM_READ_WORKERS` accepts integers from 0 to 8. The defaults are 2 for SQLite and 4 for external databases. Allow up to this many reader connections plus one writer. Workers start on demand. With zero readers, the primary connection handles reads. Each pooled request reads authorization, membership, attachments and content from one consistent snapshot. The pool handles state, discussion listings and details, moderation listings and the overview. Above 128 waiting reads the server returns HTTP 503. Clients should wait before retrying.

If the writer connection drops, subsequent requests try to reconnect with increasing delays. They resume only after the application obtains the lock and verifies the original installation ID. Failed read requests can retry once on a new reader. Writes are never replayed. Check whether an operation completed before resubmitting it. The application never switches to SQLite to mask an external outage.

At startup a missing, damaged or mismatched configuration, unknown schema or occupied writer lock stops the server. Restore connectivity and the original settings, then restart. An occupied lock can indicate a second running instance. Do not delete any database or local file to clear it.

## Back up and upgrade

- Stop the application and back up the entire private data directory. This includes uploaded files in `media/`, the installation binding and any stored credentials. Protect the backups and store deployment secrets separately.
- For PostgreSQL and MySQL take a matching native backup including the schema, indexes, sequences and data. Restore the database and volume together. For SQLite preserve the whole directory, including any journal files.
- On upgrade, keep the existing engine, volume and connection settings. Both editions use the same schema. Existing sites keep their database and data directory. A new database has a different identity. The installer does not convert between engines.
- To roll back, restore the backup with its matching application version. An older release rejects newer schemas.

## Upgrade from a GitHub installation

Free and Commercial share a database schema starting in **0.8.0**. A GitHub 0.7.1 installation can upgrade directly using the same database engine.

Get the full package before stopping the service. The public download is the Free edition. When you [buy a license](https://oswiigo.com/checkout.html), save both the full package and the `.license` file on the payment confirmation page. If you already have a valid license, [download the full package again](https://oswiigo.com/checkout.html#download) using your original file. Downloading does not bind your license.

1. Record the absolute path to the current `DATA_DIR`, the running version and the active server settings. Stop the old service and disable automatic restarts. Keep its program files separate from its data.
2. While the site is stopped, back up the full data directory, including the installation identity, keys, media and any SQLite journal files. For external databases, take a matching backup of the entire database. Verify that both backups can be read.
3. Unpack the full package into a new application directory. Keep the old program intact. Use the original environment and the **same absolute data path**, including the existing `database.id` file. Retain the same database connection or wizard configuration, TLS files, proxy settings and site origin. Container operators must reuse the exact existing data volume mounted at `/app/data` and preserve the original service environment. A new Compose project name can select a new volume.
4. Start only the new program. It checks the installation identity and applies pending schema additions. If a setup wizard appears on an existing site, stop and check the data mount and configuration. Do not initialize another forum. Check existing logins, content, memberships and files.
5. The full program can run in Free mode. To activate Commercial, use the original administrator account and open **Administration → License** (`/console/license`). Upload the signed file there. The first online activation binds it to the existing installation ID. A general membership stays valid until its original expiry. It does not grant a specific tier.

If a rollback is needed, stop the service and restore the old application together with its matching database and data volume from the same backup. Keep both backups until after verification.

## 从 GitHub 免费版原地升级

从 0.8.0 起，免费版与商业版共用一套数据库结构。GitHub 0.7.1 可直接升级，原数据库引擎保持不变。

停服前请先取得完整运行包。官网公开下载的是免费版。[购买许可证](https://oswiigo.com/checkout.html)后，在付款成功页保存完整运行包与 `.license` 文件。已有有效许可证的用户可[凭原文件重新下载](https://oswiigo.com/checkout.html#download)。下载不会绑定许可证。

1. 记下当前程序版本、配置及 `DATA_DIR` 绝对路径，停掉旧进程并暂停自动重启。备份整个数据目录和密钥。外部数据库还须备份同一时间点的完整数据库，并确认可恢复。
2. 将完整运行包解压到新目录，保留旧程序。沿用原站点配置、数据库和 `DATA_DIR`，保留 `database.id`、媒体文件及连接凭证。Docker 必须复用原命名卷并挂载到 `/app/data`，避免用新项目名创建空卷。
3. 仅启动新服务。程序核对原安装身份并补齐缺失的表和字段。若意外出现安装向导，停服核对挂载和连接，切勿再次初始化。确认账号、主题、附件和会期后，用原管理员账号在 `/console/license` 上传许可证。首次联网激活成功后绑定原安装 ID。未激活时仍以免费模式运行。
4. 如需回滚，请停服并同时还原升级前的程序、数据库和整个数据目录。保留备份直至验收结束。
