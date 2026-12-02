# Projects, users and roles

How Mailcubby separates mail into projects, and in server mode who can see what: roles, invites, the client view, API tokens, the audit log and admins.

## Projects

A project is one inbox. Each project has a name (1 to 80 characters), a slug, a colour, its own messages, tags and retention settings, and in server mode its own members and SMTP credentials.

### Slugs

The slug appears in URLs (`/p/<slug>`), in the API (`/api/v1/projects/<slug>/...`) and in recipient routing addresses, so it must be a valid DNS label:

- lowercase letters, digits and `-`, 1 to 63 characters;
- it starts and ends with a letter or digit;
- it has no `--` at positions 3 and 4 (the punycode prefix).

When a slug is derived from a name or an SMTP username, Mailcubby lowercases it, turns common accented letters into plain ASCII (`ç` to `c`, `ã` to `a`), replaces every other invalid character with `-`, collapses repeats, trims `-` from both ends and truncates to 63 characters.

These slugs are reserved and cannot be used; a derived slug that hits one gets `-1` appended: `api`, `admin`, `assets`, `render`, `mcp`, `setup`, `login`, `logout`, `invite`, `reset`, `settings`, `events`, `healthz`, `readyz`, `static`, `new`.

## Local mode

Local mode has no login. Everyone who can open the web UI acts as the owner of every project.

- **The SMTP username picks the project.** Any username and password are accepted. The username is turned into a slug and the project is created on its first message. For example, `MAIL_USERNAME=shop-staging` sends mail to project `shop-staging`. An auto-created project is named after the original username and gets the `slate` colour and default settings.
- **Mail without SMTP AUTH** goes to the default project, `default` (change it with `MAILCUBBY_DEFAULT_PROJECT`), which is created at startup. If `MAILCUBBY_INBOX_DOMAIN` is set, recipient routing applies first (see [SMTP settings](smtp-settings.md)).
- **You can also create projects in the web UI.**
- **There are no users, members, invites, API tokens or SMTP credentials in local mode.** Their screens are hidden and their API endpoints return `404`.

The projects home always shows every project in local mode. See [Local mode](local-mode.md) for setup.

## Server mode

In server mode (`MAILCUBBY_MODE=server`) every page and API call needs a signed-in user or a personal API token. There is no public sign-up: users are created by an instance admin or by accepting an invite. The first admin is created in the setup wizard (see [Server mode](server-mode.md)).

### Creating, renaming and deleting projects

- **Create:** instance admins, and users an admin allows to create projects, can create projects. The creator becomes the project's owner. Others get `403`.
- **Rename the slug:** owners can change the slug. This changes the project's routing addresses and URLs, so the UI warns before saving. Old slugs are not reserved.
- **Delete:** an owner deletes a project by typing its slug to confirm. Its SMTP credentials stop working immediately and its stored files are removed in the background.

### Roles

Roles are per project: **owner**, **member** and **viewer**. **Instance admins** have owner rights on every project, even ones they are not a member of; when an admin opens such a project, that access is written to the audit log (once per session per project).

| Action | viewer | member | owner | admin |
|---|---|---|---|---|
| See the project, read the message list and message content (HTML preview, text, attachments) | yes | yes | yes | yes |
| Raw source, headers, HTML source, `.eml` download, HTML check, extracted links, Tech tab | yes, unless technical views are hidden | yes | yes | yes |
| Mark messages read or unread | no | yes | yes | yes |
| Add and remove tags on messages; create, edit and delete tags | no | yes | yes | yes |
| Delete messages, delete all, send a test email, run active link checks | no | yes | yes | yes |
| See the SMTP host, port and usernames | no | yes | yes | yes |
| Reveal SMTP passwords | no | if allowed by the owner | yes | yes |
| Create, rotate, disable and delete SMTP credentials | no | no | yes | yes |
| List members | no | yes | yes | yes |
| Invite, change roles, remove members, revoke invites | no | no | yes | yes |
| Edit project settings and retention, rename, delete the project | no | no | yes | yes |
| Project audit log | no | no | yes | yes |
| Users, instance settings, all projects, instance audit log | no | no | no | yes |

A few rules:

- **Viewers are read-only.** Opening a message as a viewer does not mark it read. Read state is shared by everyone in the project, not per user.
- **Hidden projects return `404`.** A request for a project you cannot access gets `404`, so its existence is not revealed. A request for a project you can see but with too low a role gets `403`.
- **A project always keeps at least one owner.** Removing or demoting the last owner fails with `409`.
- **Leaving:** any member can leave a project, unless they are its last owner.
- **One project, straight to the inbox.** A user who is not an admin, cannot create projects and belongs to exactly one project skips the projects home and lands in that project's inbox. Everyone else sees the projects home.

### The client view

Two project settings, under **Project settings > Routing & client view**, control what clients and members see:

- **Hide technical views from viewers** (`viewer_hide_technical`): viewers no longer see Raw source, HTML source, Headers, `.eml` downloads, the Tech tab, the HTML check or extracted links. They still get Preview, Text and Attachments, including the attachment strip and inline PDF preview. This is the setting to turn on before inviting a client.
- **Members can reveal SMTP passwords** (`members_can_reveal_smtp`): lets members, not just owners, reveal and copy SMTP credential passwords. Every reveal is recorded in the audit log.

### Invites

Owners invite people from **Project settings > Members & invites**, choosing an email address and a role.

- **Mailcubby does not send email.** Creating an invite returns a link (`<base URL>/invite/<token>`) that is shown **once**. Copy it and send it yourself. Only a hash of the token is stored.
- **Invites expire after 7 days** by default (`MAILCUBBY_INVITE_TTL`). Owners can revoke pending invites. Inviting the same email to the same project again revokes the older invite.
- **The invite list** shows email, role, who invited, expiry and status (`pending`, `accepted`, `revoked`, `expired`).

What happens when someone opens the link:

- **Signed in:** the membership is added to the signed-in account. The invite's email address is informative only; owners see who accepted.
- **Not signed in, no account with that email:** the person picks a name and password, and the account is created.
- **Not signed in, account already exists:** they are asked to sign in first, then the invite is accepted.
- **Already a member:** the role is raised if the invite's role is higher, never lowered.

Each invite link works once. Expired or revoked links return an error.

**Instance invites** onboard a user without adding them to a project. An admin creates them from **Admin > Users** or with `mailcubby admin create-user`; the new user sets their own password through the link. Admins never set passwords for other users.

### SMTP credentials

In server mode each project has its own SMTP credentials (up to 20), and the credential used decides the project the mail lands in. Owners create, rotate, disable and delete them; members see the host, port and usernames. Details are in [SMTP settings](smtp-settings.md).

### Personal API tokens

Users create personal API tokens under **Account > API tokens** for scripts, CI and [MCP](mcp.md) clients. A token is shown once and starts with `mailcubby_`.

- **Scope:** a `read` token acts like a viewer, a `write` token like a member, and never more than the user's own role in the project. A token never acts as owner.
- **Project restriction:** a token can be limited to one project, and can have an expiry date.
- **What tokens can do:** messages, tags, live events, waiting for messages, listing and reading projects, and `auth/me`. Management endpoints (members, invites, SMTP credentials, project settings, tokens, admin) return `403` for tokens.
- **Hidden technical views** apply to a token only when its user is a viewer of that project. A member's `read` token can still download raw sources.

Changing your password or completing a password reset signs out your other sessions but does not revoke your API tokens. Revoke them separately if an account may be compromised.

### Audit log

Mailcubby records security-relevant actions with the time, actor (user, token, system or SMTP), project, target, client IP and details. Secrets are never recorded.

- **Project audit log:** owners and admins see it under **Project settings > Audit log**.
- **Instance audit log:** admins see every entry under **Admin > Audit log**.

Recorded actions include: setup and sign-in (successful and failed logins, logouts); user creation, changes, disabling, enabling, deletion, password changes and reset links; project creation, changes, deletion and admin access; member and invite changes; SMTP credential creation, reveal, rotation, changes and deletion; SMTP AUTH lockouts; API token creation and revocation; delete-all on messages; and settings changes.

Entries older than 180 days are deleted (`MAILCUBBY_AUDIT_RETENTION`).

### Instance admin

Admins have an **Admin** area with:

- **Users:** list, create (returns an invite link), edit name and the admin and can-create-projects flags, disable and enable, delete, and generate password reset links. The last admin cannot be deleted.
- **Projects:** every project with its counters and owners.
- **Settings:** instance name and default retention. Values saved here override the environment variables, and the UI shows which one applies.
- **Stats:** totals for projects, users, messages and storage, ingest rate in the last hour, version and uptime.
- **Audit log:** the instance-wide log.

Password resets never use email either. An admin generates a single-use link that is valid for 1 hour. Using it sets a new password and signs the user out everywhere, but keeps their API tokens. **Disabling a user** signs them out everywhere and revokes all their API tokens at once; use it if an account may be compromised.

The same tasks are available from the command line, on the server where Mailcubby runs:

| Command | What it does |
|---|---|
| `mailcubby admin create-user --email <email> --name <name> [--admin]` | Create a user and print a one-time invite link |
| `mailcubby admin list-users` | List users with their flags, project count and status |
| `mailcubby admin enable-user --email <email>` | Re-enable a disabled user |
| `mailcubby admin reset-password --email <email>` | Print a single-use password reset link (valid 1 hour) |

With Docker Compose, run them inside the container, for example `docker compose -f deploy/compose.server.yml exec mailcubby /mailcubby admin list-users`.

## Switching modes

You can move a local-mode data directory to server mode: projects and messages are kept and the setup wizard runs. Going back from server to local mode needs `MAILCUBBY_MODE=local` set explicitly, because every project then becomes visible without login. A data directory that has users refuses to start unless `MAILCUBBY_MODE` is set.
