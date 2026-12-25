# Install OswiiGo Forum on Linux

English · [简体中文](README.zh-CN.md) · [Server configuration](../INSTALL.md) · [Databases and upgrades](../DATABASES.md)

This guide takes a **new forum** from the Linux ZIP to the first administrator sign-in. The screenshots show the five steps in the 0.9.0 wizard using SQLite, followed by the forum home page.

> **Already running a forum?** Stop here and follow the [upgrade guide](../DATABASES.md). Back up the database and the entire private data directory together. If setup opens after an upgrade, stop the service and check the original database, `DATA_DIR` and volume mounts before continuing.

## Start the server

Use the [Free Edition ZIP](https://oswiigo.com/downloads/OswiiGo-Forum-0.9.0.zip) or the authorized Commercial package from your order. Both include the Go service and the web client for Linux x86-64 and ARM64. You need a POSIX shell, CA certificates and a way to extract the ZIP.

Sign in as the unprivileged account that will run the forum. Work in a private directory outside the web root. For the Free Edition, save the [SHA-256 checksum](https://oswiigo.com/downloads/OswiiGo-Forum-0.9.0.zip.sha256) alongside the ZIP. Run the check below and continue only if it reports `OK`. For the Commercial Edition, use the package downloaded from your order and skip the Free Edition check. The two ZIPs have different checksums.

```sh
sha256sum -c OswiiGo-Forum-0.9.0.zip.sha256
```

1. Extract the package to a new, empty directory. For example, run `unzip OswiiGo-Forum-0.9.0.zip -d forum` and then `cd forum`.
2. Open the directory containing `start.sh`. The default `./data` directory holds private files. To use a separate persistent location, copy `.env.example` to `.env` and set `DATA_DIR` to an absolute path writable by the service account.
3. Run the following commands and leave the service running.

```sh
chmod 755 start.sh bin/oswiigo-linux-*
./start.sh
```

### Open the installer

On the server, open `http://127.0.0.1:4180/install.html`. If the server is remote and uses the defaults, open a second terminal **on your computer**. Replace the SSH user and hostname, then keep this tunnel open while you install.

```sh
ssh -N -L 127.0.0.1:4180:127.0.0.1:4180 user@server.example.org
```

Visit the same local address in your browser. For a public domain, set `PUBLIC_ORIGIN` before startup, configure the [HTTPS reverse proxy](../INSTALL.md) and open `/install.html` on that domain instead.

## 1. Check your server

Confirm that all five checks pass. The site address should match your browser. The service account needs read access to the website files and write access to the private data and media directories. Select **Continue**.

![Server checks for the runtime, site address, website files and writable directories](en/01-environment.png)

The screenshots use a local macOS build, so the runtime shows `darwin / arm64`. The Linux package shows `linux / amd64` or `linux / arm64`.

## 2. Choose your database

For a single server, leave **SQLite** selected. The forum creates `forum.sqlite` in the data directory. For PostgreSQL or MySQL, prepare a dedicated empty database and an account with permission to create tables. Use the host name on the TLS certificate for remote connections. A database configured on the server appears as a fixed choice.

If you see **Setup token**, read `setup-token` privately in the server’s data directory, or use the `SETUP_TOKEN` configured by the administrator. This field normally appears for a non-loopback listener or a configured public origin. Keep the token out of screenshots and messages.

Select **Test and continue**. The next screen confirms the connection.

![Database selection with SQLite selected and the Test and continue button](en/02-database.png)

## 3. Set up your community

Enter a **Site name** and an optional description. Choose the forum’s **Default language** separately from the wizard’s language switch. Leave **Allow language switching** enabled if members should be able to choose their own interface language.

Under **Registration**, choose **Open to everyone**, **Invitation only** or **Closed**. For invitations, create single-use codes in **Administration → Invitations** after setup. Select **Continue**.

![Community settings for site name, language and registration](en/03-community.png)

## 4. Customize your forum

Keep the default logo or select **Upload logo** to choose a PNG, JPEG or WebP file up to 8 MB. Select one of the eight styles and choose **Continue**. You can change both settings later in **Administration → Appearance**.

![Logo preview and default style choices](en/04-appearance.png)

## 5. Create your administrator account

Enter a username of 2–32 characters, an email address and a unique password of 10–128 characters. Repeat the password and select **Create forum**. The service creates the administrator and default categories, closes the installer and signs you in.

![Administrator account form and Create forum button](en/05-admin.png)

## Verify the installation

![The newly installed forum home page with the administrator signed in](en/06-complete.png)

- Open `/console` in the same browser and check that you can access **Administration**. Commercial customers can upload their order’s `.license` file under **Administration → License**. First activation binds it to this forum.
- Visit `/api/health` on the same site. Both `ok` and `installed` should be `true`. A return visit to `/install.html` should now give HTTP 410.
- Configure your service manager to start the same launcher after a restart. Keep the same data directory and database. Include uploaded media, configuration and keys in your backups.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The home page says installation is required | Open `/install.html` directly. The home page and console open after setup. |
| A server check fails | Check directory permissions, `PUBLIC_ORIGIN` and the proxy’s original `Host` header. Restart the service and select **Check again**. |
| A database test fails | Check the host, port, account permissions and TLS certificate. For a new site, use an empty database. See the [database guide](../DATABASES.md). |
| Setup finished but the logo is missing | Upload the logo again in **Administration → General**. The administrator account already exists. |
