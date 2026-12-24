# OsWiiGo Forum 0.9.0

The ZIP contains a native Go service for Linux x86-64 and ARM64, the web client and an installation wizard. The host needs a POSIX shell and CA certificates. No compiler, package manager or JavaScript server is needed.

## Upgrading an existing forum?

**Do not reinstall.** Stop the old process. Back up the database, private files, configuration and media together. Extract the new package in a separate folder. Point it to the original absolute `DATA_DIR` and the same database, keys and public origin. Start a single instance. For Compose, keep the project name and volume. If setup appears, stop and check the mount. For rollback, restore the old program and matching snapshot. See [storage and upgrade guide](docs/DATABASES.md).

## 1. Prepare your server

- Extract the archive into an empty private application directory. Keep it outside the document root. Never serve the directory with a static file server. The Go service serves the public files and the API.
- Run under a dedicated unprivileged account. Give it read and traverse access to the program, execute permission on the launcher and binaries, and write access to the private data directory and its `media` subdirectory. Restrict `.env` and private files to that account. Do not make the application world-writable.
- By default data is stored in `./data`. To keep it across upgrades, set `DATA_DIR` to an absolute directory owned by the service account, outside `dist`. Optionally copy `.env.example` to `.env` and edit before starting. Process environment variables take precedence.
- For a domain, point DNS at your web server. Set `PUBLIC_ORIGIN=https://forum.example.org` using your own domain, without a path. Terminate HTTPS at your reverse proxy and forward all paths including `/install.html` to `http://127.0.0.1:4180`. Preserve the original Host header, allow uploads up to 48 MiB and disable caching of the API and HTML. Do not expose the upstream port to the Internet.

## 2. Start the forum

```sh
chmod 755 start.sh bin/oswiigo-linux-*
./start.sh
```

Keep the process running. For production, configure your service manager to run the same command from this directory with automatic restart.

| Access | Configuration | First visit |
| --- | --- | --- |
| On the server or through an SSH tunnel | Defaults | `http://127.0.0.1:4180/install.html` |
| Trusted, isolated private network | Set `HOST` to your private server IP and `PORT` to the desired port | `http://SERVER_IP:4180/install.html` |
| Public domain | HTTPS proxy and `PUBLIC_ORIGIN` as above | `https://forum.example.org/install.html` |

Plain HTTP exposes credentials in transit. Use HTTPS or a local tunnel for remote setup. Enter remote database credentials only over HTTPS or loopback. For a remote listener or configured public origin, read the single-use token privately from `DATA_DIR/setup-token` on the server when prompted. A private `SETUP_TOKEN` override must have at least 16 characters. Remove overrides after setup.

**Docker option.** Run `docker compose -p oswiigo-forum up -d --build` instead of the launcher. Compose binds only to host loopback and stores private data in the `forum-data` volume. The setup token is inside the container at `/app/data/setup-token`. Preserve the same project name and volume on every restart.

## 3. Complete the wizard

1. Open the exact `/install.html` path. The home page and administration console stay unavailable until installation finishes. Check runtime, address, application files and directory permissions. If a check fails, correct the server configuration and restart.
2. Choose SQLite for an automatically created local file, or provide a dedicated empty PostgreSQL or MySQL database. Test connectivity and TLS before continuing.
3. Set the community name, logo, registration policy and site language. New installations default to English. Choose a theme, then enter the first administrator’s username, email and a unique password. Save the credentials privately.
4. Finish setup. The database and `install.lock` guard against a second installation. The service renames the root page to `install.html.disabled` when permitted. Even on read-only deployments the installer returns HTTP 410 and the setup API rejects further requests.
5. Open `/` and `/console`. Verify `/api/health` reports `installed` and `ok`. Keep backups of the entire private data directory and database, including any encryption keys.

Only administrators can change the site default or enable multiple languages in General settings. When enabled, signed-in users can save a personal preference and guests can select a language in their own browser. Turning it off applies the site default to everyone without erasing saved preferences.
