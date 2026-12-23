# OsWiiGo Forum Free · Database setup

## Choose storage in the installer

Use Node.js 24 or later. Run `npm ci`, `npm run build` and `npm start`. Use a dedicated data directory and a new database for this source edition. Open the installation page at `http://127.0.0.1:4180/` locally, or use the site's public HTTPS address. Keep the site private until setup is complete. If asked, enter the server's `SETUP_TOKEN` or read the generated token in `DATA_DIR/setup-token`.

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
- On upgrade, keep the existing engine, volume and connection settings. Only start this edition against a matching Free Edition schema or an empty database. A new database has a different identity. The installer does not convert between engines.
- To roll back, restore the backup with its matching application version. An older release rejects newer schemas.
