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

Install Node.js 24 or later and npm. Use a fresh directory and an empty database.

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

The service listens on the host's loopback port 4180. When prompted, retrieve the setup token privately from `/app/data/setup-token` inside the container. Keep the named volume across restarts.

## Data and deployment

This source edition has its own database schema. Give it a **new database and a separate data directory**. Do not point it at an existing installation from a different distribution. There is no in-place migration between those distributions.

For public access, terminate HTTPS at a reverse proxy, set `PUBLIC_ORIGIN` to the exact site origin, and keep the API out of caches. Run one writer per database. Back up the entire data directory together with the matching database before upgrading. See [storage and recovery](docs/DATABASES.md) and the [configuration template](.env.example).

## Review the source

- [HTTP entry point](server/index.mjs) and [API request handling](server/api.mjs)
- [Forum and permissions](server/forum.mjs), [social features](server/social.mjs) and [review workflow](server/review.mjs)
- [Web application](src/main.jsx) and [administration console](src/Console.jsx)
- [Automated tests](tests) and [Free Edition checks](tests/free-edition.test.mjs)

Run `npm test` for local tests, or `npm run check` to build and test. PostgreSQL and MySQL tests require dedicated disposable test databases and skip when these are absent. See the [database tests](tests/databases.test.mjs) and [installation tests](tests/database-setup.test.mjs).

## Use and attribution

OsWiiGo Forum Free Edition is available for noncommercial use. Retain the “Powered by OsWiiGo Forum” footer credit and link. See the [product terms](https://oswiigo.com/terms.html) for details. Third-party packages and fonts retain their respective licenses. See [notices](THIRD-PARTY-NOTICES.md) and [font licenses](public/fonts).
