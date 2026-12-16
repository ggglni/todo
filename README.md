# Todo

A personal task board: columns by progress (To start / In progress / Done), labels, deadlines, a "next thing to do", and a dated log of what was done.

- **App:** https://todo.ggglni.xyz (this repo, served by GitHub Pages)
- **Data:** PocketBase at https://api.todo.ggglni.xyz (admin at `/_/`), running on hermes-1

The app is plain HTML/CSS/JS with no build step. Every push to `main` deploys it.
When you change `app.css` or `app.js`, bump the `?v=` number on them in `index.html` so browsers fetch the new files.

## Files

| Path | What |
|---|---|
| `index.html`, `app.css`, `app.js` | The app |
| `vendor/pocketbase.umd.js` | PocketBase JS SDK v0.29.0, copied from npm (integrity checked) so no third-party script is loaded at runtime |
| `pocketbase/collections.json` | The `tasks` and `task_updates` collection definitions (import via admin → Settings → Import collections, with **Merge** on) |
| `CNAME` | Custom domain for GitHub Pages |

## Data model

**tasks**: `title`, `board` (`personal` or `hercle`; empty counts as personal, Hercle cards are tinted), `label` (free text; colour is assigned in the app), `progress` (0–100), `due` (date), `next` (next thing to do), `notes`.
The column comes from progress: 0 = To start, 1–99 = In progress, 100 = Done.

**task_updates**: `task` (relation, deleted with its task), `body`, `date`, `progress` (progress at the time of the update).

## Who can do what

| | tasks: read / add / edit | tasks: delete | updates: read / add | updates: edit / delete |
|---|---|---|---|---|
| You (`users` account) | ✅ | ✅ | ✅ | ✅ |
| Agents (`agents` account) | ✅ | ❌ | ✅ | ❌ |
| Anyone else | ❌ | ❌ | ❌ | ❌ |

Sign-up is closed; accounts are created by the superuser in the admin.

## Agents

```
# log in (token valid 5 days)
POST https://api.todo.ggglni.xyz/api/collections/agents/auth-with-password
{"identity": "<agent email>", "password": "<agent password>"}

# then send the token as the Authorization header:
GET   /api/collections/tasks/records?sort=due&filter=progress<100
POST  /api/collections/tasks/records            {"title": "...", "board": "hercle", "label": "Clients", "progress": 0, "due": "2027-01-30 00:00:00.000Z"}
PATCH /api/collections/tasks/records/<id>       {"progress": 50, "next": "Chase legal"}
POST  /api/collections/task_updates/records     {"task": "<id>", "body": "Call with the bank", "date": "2026-12-15 00:00:00.000Z", "progress": 50}
```

Text from agents is always displayed as plain text in the app.

## Local development

Run a throwaway PocketBase with this folder as its public directory, then open http://127.0.0.1:8090/ (on localhost the app talks to the same origin instead of api.todo.ggglni.xyz):

```
pocketbase serve --dir=/tmp/pb-dev --publicDir="$PWD"
```

Import `pocketbase/collections.json` into it and create a test user and agent.
