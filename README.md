# OswiiGo Forum · Free Edition

A self-hosted community platform for discussions, social feeds and member groups. Run it on your own infrastructure, choose a database during setup and manage the community from a separate administration console.

[Product website](https://oswiigo.com/forum.html) · [Live demo](https://demo.oswiigo.com/) · [Database guide](docs/DATABASES.md) · [Terms of use](https://oswiigo.com/terms.html)

[Installation walkthrough](docs/installation/README.md) · [中文图文安装指南](docs/installation/README.zh-CN.md)

## What you can do

| Area | Free Edition |
| --- | --- |
| Community | Create topics and replies, attach images, audio or video, and search across categories. |
| Social feeds | Follow people, read a chronological feed, repost topics, like topics and replies, and save posts. |
| Access | Open registration, require invitations or close registration. Grant, extend and revoke free memberships manually. |
| Moderation | Assign category moderators, delegate limited permissions and review posts that match keywords. Authors can withdraw pending posts and see review outcomes. |
| Administration | Use `/console` to set the site name and icon, preview eight themes, and manage people and content in English or Chinese. |

The hosted demo opens as a guest. Use **Demo tools → Try user** to participate or **Try admin** to explore the console. Each tab gets a temporary community that resets after ten minutes. The demo also previews features outside this repository.

## Run locally

### Use the downloadable Free Edition

[Download the 0.9.0 ZIP](https://oswiigo.com/downloads/OswiiGo-Forum-0.9.0.zip) and [SHA-256 checksum](https://oswiigo.com/downloads/OswiiGo-Forum-0.9.0.zip.sha256). Extract the archive into an empty private directory on Linux x86-64 or ARM64. Follow the [installation guide](docs/INSTALL.md). The package includes the compiled Go service and web client.

```sh
./start.sh
```

Open [the installer](http://127.0.0.1:4180/install.html). For remote access, configure the listening address or HTTPS proxy before starting. Keep the web application read-only and allow writes to the private data directory. Installation retires `/install.html` and locks the setup API. New sites default to English. Only administrators can set the site default and enable or disable individual language selection. A member’s choice is saved on their account. Guests use a browser preference.

Follow the [five illustrated steps](docs/installation/README.md) to check the server, connect a database, configure the community, select a theme and create the administrator account.

[<img src="docs/installation/en/02-database.png" alt="OswiiGo Forum installer with SQLite selected" width="540">](docs/installation/README.md)

### Build from source

Install Go 1.26+ and Node.js 24+ with npm to build from source. For a new site, use a fresh directory and an empty database. For an existing installation, follow the upgrade guide below.

```sh
git clone https://github.com/OswiiGo/Forum.git
cd Forum
npm ci
npm start
```

1. Open [the local installation wizard](http://127.0.0.1:4180/install.html). SQLite creates a local database automatically. For PostgreSQL or MySQL, provide a dedicated empty database and test its connection in the wizard.
2. Configure the forum and create the administrator account. There are no default credentials. Keep the site private until setup is complete.
3. Open [the administration console](http://127.0.0.1:4180/console) to configure access. Use a separate member account to create topics and replies. Administrators can review and remove posts.

### Docker Compose

```sh
docker compose -p oswiigo-forum-free up -d --build
```

The service listens on the host's loopback port 4180. When prompted, retrieve the setup token privately from `/app/data/setup-token` inside the container. Keep the original Compose project name and named volume across restarts and upgrades. Native Go and Compose installations use separate data locations by default.

### Build the downloadable ZIP

With Go 1.26+, Node.js 24+ and Info-ZIP `zip` and `unzip` installed, run `npm ci` in a clean source checkout, then run the following command.

```sh
node scripts/build-distribution.mjs
```

The script builds production assets, cross-compiles the Go server for both Linux targets, verifies the ZIP and writes it alongside its SHA-256 checksum in `release/`. To select another output directory, pass its path as the first argument. No running forum or configured database is needed.

## Data and deployment

### Upgrade without reinstalling

The GitHub and full editions use **the same storage schema**. Version 0.9.0 can upgrade a GitHub 0.8.3 site in place, including existing memberships, media, moderator permissions, sessions and the original installation ID.

1. After [purchasing Commercial](https://oswiigo.com/checkout.html), download the full package and the `.license` file from the payment confirmation page. With an existing valid license, you can [download the full package again](https://oswiigo.com/checkout.html#download). Downloading does not bind the license to a forum.
2. Stop the old service and back up the data directory and database together. Extract the full package into a separate folder. Reuse the existing database and **the same absolute `DATA_DIR`**. With Compose, reuse the original project name and volume. Start only the new program. It applies the migration automatically. If the setup wizard appears, stop and verify the data mount.
3. Check your existing community. Sign in as the original administrator and upload the license at `/console/license`. The first online activation binds it to this forum.

See [step-by-step instructions](docs/DATABASES.md#upgrade-from-a-github-installation) or `/console/upgrade`.

The public repository includes the shared table definitions. The license activation service, paid membership processing and merchant integrations are outside this repository.

### Forum logo

Administrators can upload or reset the logo under **Appearance** (`/console/appearance`) or **General**. Choose a PNG, JPEG or WebP up to 8 MB. The browser fits it inside a square of up to 320 pixels while preserving proportions and transparency. Preview it with each theme on desktop or mobile, then select **Save changes**. The logo appears in the forum, administration console and browser tab.

### Profile pictures

The forum, social feeds and administration console use [dice-thumb](https://dice-thumb.oswiigo.com/) pixel avatars. The forum server fetches and caches the default PNG from dice-thumb using only the public numeric account ID. It does not forward the visitor’s IP address. The browser loads the image from the forum’s own domain. Account 2 matches [avatar 2](https://dice-thumb.oswiigo.com/v1/2.png). Uploaded pictures take priority. If an upload cannot load, the forum tries the default avatar, then a local placeholder. Choose **Edit avatar** in the account menu to upload a PNG, JPEG or WebP, adjust the crop or restore the default. See the [avatar license](https://dice-thumb.oswiigo.com/docs#license) for commercial attribution and lifetime licensing options.

For public access, terminate HTTPS at a reverse proxy, set `PUBLIC_ORIGIN` to the exact site origin, and keep the API out of caches. Run one writer per database. Back up the entire data directory together with the matching database before upgrading. See [storage and recovery](docs/DATABASES.md) and the [configuration template](.env.example).

## Review the source

- [HTTP entry point](backend/main.go) and [API request handling](backend/core.go)
- [Forum and permissions](backend/community.go), [social features](backend/community_social.go) and [review workflow](backend/community_review.go)
- [Web application](src/main.jsx) and [administration console](src/Console.jsx)
- [Installer tests](backend/installer_test.go), [community tests](backend/community_test.go) and [storage migrations](backend/db_schema.go)

Run `npm test` for local tests, or `npm run check` to build and test. The production server is in `backend/`. The previous `server/` and `tests/` directories provide 0.8.x compatibility fixtures and regression tests only. Neither is shipped in the ZIP. Legacy PostgreSQL and MySQL tests require dedicated disposable test databases and skip when these are absent. See the [database tests](tests/databases.test.mjs) and [installation tests](tests/database-setup.test.mjs).

## Use and attribution

OswiiGo Forum Free Edition is available for noncommercial use. Retain the “Powered by OswiiGo Forum” footer credit and link. See the [product terms](https://oswiigo.com/terms.html) for details. Third-party packages and fonts retain their respective licenses. See [notices](THIRD-PARTY-NOTICES.md) and [font licenses](public/fonts).
