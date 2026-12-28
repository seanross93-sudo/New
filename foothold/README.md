# Foothold

A local, single-user life assistant. Tell it what you want to change and it makes
a dated plan, reworks it when life gets in the way, keeps an editable notebook of
what it knows about you, and builds small apps on request.

## Run it

Needs Node.js 22.13 or newer.

```bash
cd foothold
npm install
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm start
```

Open http://localhost:4310. To use a key, copy `.env.example` to `.env` and add it
there. Without either, everything works except chat and app building.

## Your data

- Stored in `data/foothold.db` (SQLite, git-ignored). To back up, stop the app and
  copy the `data` folder. "Download backup" exports readable JSON; there is no JSON import.
- Each chat message sends the conversation, your goals, open and upcoming steps,
  notebook and app list to Anthropic. An app's saved data is sent only when the
  assistant opens that app to change it.
- The server listens on this computer only and has no login: anyone using your
  account on this computer can open it. The database is not encrypted.
- Generated apps run in a sandbox with no network and no access to your plan.

## Cost

Usage is billed to your Anthropic account. Long chats cost more per message, so
start a new chat now and then; the plan and notebook carry over. Set
`FOOTHOLD_MODEL` in `.env` to use a different Claude model.

## Tests

`npm test` runs against a scripted stand-in for Claude, so it needs no key.

## Updating

`git pull`, then restart `npm start`. Your data is kept and upgraded automatically.
