# OsWiiGo Forum · Free Edition

A self-hosted community platform for discussions, social feeds and member groups. Run it on your own infrastructure, choose a database during setup and manage the community from a separate administration console.

[Product website](https://oswiigo.com/forum.html) · [Live demo](https://demo.oswiigo.com/) · [Database guide](docs/DATABASES.md) · [Terms of use](https://oswiigo.com/terms.html)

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

[Download the 0.8.2 ZIP](https://oswiigo.com/downloads/OsWiiGo-Forum-0.8.2.zip) and [SHA-256 checksum](https://oswiigo.com/downloads/OsWiiGo-Forum-0.8.2.zip.sha256). Extract the whole archive into a new directory. In the folder containing `package.json`, run `npm start` with Node.js 24 or later. The ZIP includes the built interface, server and database drivers. You can also use the Docker Compose instructions below.

### Build from source

Install Node.js 24 or later and npm. For a new site, use a fresh directory and an empty database. For an existing installation, follow the upgrade guide below.

```sh
git clone https://github.com/OswiiGo/Forum.git
cd Forum
npm ci
npm run build
npm start
```

1. Open [the local installation wizard](http://127.0.0.1:4180/). SQLite creates a local database automatically. For PostgreSQL or MySQL, provide a dedicated empty database and test its connection in the wizard.
2. Configure the forum and create the administrator account. There are no default credentials. Keep the site private until setup is complete.
3. Open [the administration console](http://127.0.0.1:4180/console) to configure access. Use a separate member account to create topics and replies. Administrators can review and remove posts.

### Docker Compose

```sh
docker compose -p oswiigo-forum-free up -d --build
```

The service listens on the host's loopback port 4180. When prompted, retrieve the setup token privately from `/app/data/setup-token` inside the container. Keep the original Compose project name and named volume across restarts and upgrades. Native Node.js and Compose installations use separate data locations by default.

### Build the downloadable ZIP

With Node.js 24 or later and Info-ZIP `zip` and `unzip` installed, run `npm ci` in a clean source checkout, then run the following command.

```sh
node scripts/build-distribution.mjs
```

The script builds production assets, bundles the server and its workers, verifies the ZIP and writes it alongside its SHA-256 checksum in `release/`. To select another output directory, pass its path as the first argument. No running forum or configured database is needed.

## Data and deployment

### Upgrade without reinstalling

The GitHub and full editions use **the same storage schema**. Version 0.8.2 can upgrade a GitHub 0.7.1 site in place, including existing memberships, media, moderator permissions, sessions and the original installation ID.

1. After [purchasing Commercial](https://oswiigo.com/checkout.html), download the full package and the `.license` file from the payment confirmation page. With an existing valid license, you can [download the full package again](https://oswiigo.com/checkout.html#download). Downloading does not bind the license to a forum.
2. Stop the old service and back up the data directory and database together. Extract the full package into a separate folder. Reuse the existing database and **the same absolute `DATA_DIR`**. With Compose, reuse the original project name and volume. Start only the new program. It applies the migration automatically. If the setup wizard appears, stop and verify the data mount.
3. Check your existing community. Sign in as the original administrator and upload the license at `/console/license`. The first online activation binds it to this forum.

See [step-by-step instructions](docs/DATABASES.md#upgrade-from-a-github-installation) or `/console/upgrade`.

The public repository includes the shared table definitions. The license activation service, paid membership processing and merchant integrations are outside this repository.

### Forum logo

Administrators can upload or reset the logo under **Appearance** (`/console/appearance`) or **General**. Choose a PNG, JPEG or WebP up to 8 MB. The browser fits it inside a square of up to 320 pixels while preserving proportions and transparency. Preview it with each theme on desktop or mobile, then select **Save changes**. The logo appears in the forum, administration console and browser tab.

### Profile pictures

Choose **Edit avatar** from the account menu to upload a PNG, JPEG or WebP image, adjust the crop and save. Restore the default at any time. The circular defaults use [Open Peeps](https://www.dicebear.com/styles/open-peeps/) artwork by Pablo Stanley, released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) and adapted by DiceBear. Each browser generates them locally from the account ID.

For public access, terminate HTTPS at a reverse proxy, set `PUBLIC_ORIGIN` to the exact site origin, and keep the API out of caches. Run one writer per database. Back up the entire data directory together with the matching database before upgrading. See [storage and recovery](docs/DATABASES.md) and the [configuration template](.env.example).

## Review the source

- [HTTP entry point](server/index.mjs) and [API request handling](server/api.mjs)
- [Forum and permissions](server/forum.mjs), [social features](server/social.mjs) and [review workflow](server/review.mjs)
- [Web application](src/main.jsx) and [administration console](src/Console.jsx)
- [Automated tests](tests) and [Free Edition checks](tests/free-edition.test.mjs)

Run `npm test` for local tests, or `npm run check` to build and test. PostgreSQL and MySQL tests require dedicated disposable test databases and skip when these are absent. See the [database tests](tests/databases.test.mjs) and [installation tests](tests/database-setup.test.mjs).

## Use and attribution

OsWiiGo Forum Free Edition is available for noncommercial use. Retain the “Powered by OsWiiGo Forum” footer credit and link. See the [product terms](https://oswiigo.com/terms.html) for details. Third-party packages and fonts retain their respective licenses. See [notices](THIRD-PARTY-NOTICES.md) and [font licenses](public/fonts).
