# bb-plugin-regional-manager

Experimental: it may break with a bb update.

A long-lived regional manager, started from a panel in bb's navigation rail.
See `PLUGIN_OVERVIEW.md` for the user-facing description and
`skills/crew-board/SKILL.md` for how it behaves. The product name lives only in
`package.json`'s `bb.name`, read by `src/name.ts`; everything else is named for
its role.

## Layout

- `server.ts`, `app.tsx`: composition roots, registrations only.
- `src/contract.ts`: the rpc contract (`coordinators`, `primaryHost`,
  `createCoordinator`, `startCoordinator`, `setProfile`, `deleteCoordinator`, `board`, `issue`, `setVerify`, `compaction`, `setCompactAt`, `answerDecision`, `needsYou`,
  `memoryList`, `memoryRead`, `memoryWrite`;
  tags `coordinators`, `board:<regional manager id>`, `compaction:<regional manager id>` and `memory:<regional manager id>`).
  `src/model/compaction/compact-at.ts`: a regional manager's compaction threshold,
  the token count it comes to on a model's context window, its bounds, and
  whether a wake compacts the manager's context first.
- `src/model/role.ts`: the role a thread holds (coordinator, agent or
  verifier), and the ticket its metadata carries until it is bound.
  `src/model/memory-file.ts`: a memory file's name, version, revision and
  write outcome, shared by tools, rpc and editor. `src/model/issue/`: an
  issue and its plan (`issue.ts`), its kinds and the pipeline each runs
  (`kind.ts`), and `status.ts`, the one derivation of an issue's status and
  Needs you, used by the board, `crew_catch_up`, `issue_read`, the rail badge
  and the PR watch. `src/model/agent.ts`: an agent, where it runs, and the
  branch an issue's pull request is read on. `src/model/execution.ts`: what a
  thread runs on, resolved against bb's catalog or refused.
  `src/model/handoff.ts`: an agent's handoff, and `handoffIsCurrent`, the one
  definition of a current handoff (no later turn started).
  `src/model/verdict/`: a check of a done handoff, its verdict, the plugin's
  read of the commit and the tree, and a branch's pull request and CI.
  `src/model/board/board-groups.ts`: the board's lanes. `src/model/inbox/`:
  the events the plugin tells a regional manager about, and `doorbellText`,
  the wake message, which holds no agent-written text; `own-tree.ts` in it
  decides, from the latest stored event, whether a read of the regional
  manager's own working tree records a warning or its clearing.
  `src/model/reminder.ts`: a reminder, and the one parser of `crew_remind`'s
  times. `src/model/decision.ts`: a question put to the user, and an issue's
  decisions: those questions naming it and those recorded on it, oldest first.
  `src/model/profile/`: a regional manager's profile (name, description,
  avatar), and its avatar: a look, one of 21 shapes in one of the
  user's 11 hues, stored once and never taken from the name; the name is the
  thread's title, which bb keeps, and the store keeps the rest.
  `avatar-art.ts` in it is the plugin's one setting, which picks the art every
  look is drawn in: `roster/`, the isometric robots and their gestures, which
  `src/app/profile/avatar/roster/` draws and plays, or
  `src/app/profile/avatar/blob.tsx`, the blobs from before them. Both draw the
  same stored look, so the setting changes no data. `roster/picture.ts` is a
  robot as plain data, its paths in named parts and its gestures as keyframes:
  this plugin's pages draw and play it, and so do the other plugins
  `coordinators` answers.
- `src/server/`: `store/` holds every SQL statement, one file per cluster
  (issues, agents, checks, inbox, pull requests) composed by `store.ts`, and
  `migrations.ts`, the one list of statements, which only grows; `inbox/` is
  the only writer of events and the only sender of doorbells, each of
  which compacts the manager's context first once it is past its threshold
  (`compactFirst`, falling back to a plain doorbell when bb refuses;
  `manager/compaction-watch.ts` reads what that compacted wake's own turn
  ended at, the loop guard's figure, and `manager/context-start.ts` whether
  the thread's session started, its context was compacted (a
  `thread/compacted` event or, from Codex, a completed `contextCompaction`
  item) or cleared since the last catch-up, which tells a catch-up whether its
  context still holds what an earlier one gave), with the
  thread watch that turns an agent's idle, failure or question into an
  event, and the own-tree watch that reads the regional manager's working
  tree through `bb--git` when its turn ends; `spawn.ts` mints a ticket and
  spawns a regional manager, agent or verifier thread, and binds it on the
  spawn answer and on `thread.created`; `roles.ts` is the one `configure`
  callback, with each role's tools, skills and rule text; `issues/` the
  issue tools, their texts (the catch-up's Board among them: open issues in
  compact rows, the link's form once, a count of closed ones) and the one
  read of an issue's facts; `agents/`
  the agent tools, starting, messaging, stopping and ending agents, an
  agent's brief, and the thread events that end an agent or refresh the
  board; `execution/` reads bb's provider catalog and what a thread runs on;
  `tools/` the fleet-wide `crew_` tools, `agent_handoff`, `agent_ask_user`, and the catch-up
  texts (its updates, and its memory: `GOAL.md` and `RULES.md` whole in a
  context's first catch-up and once they change, by version otherwise, a
  file the user edited whole once, the rest by name); `verify/` the verify step (a verifier per done handoff, its brief,
  model and `issue_verdict`, and the one automatic fix round that sends a
  first failed verdict's findings back to the agent); `watch/` the PR watch
  through `gh`; `board/` the board's read and its rpc handlers (the
  verification switch and the answers to decisions); `memory/` the memory
  files beside `data.db` (compare-and-swap writes through a temp file and a
  rename) and the board Memory's rpc handlers (a save there wakes the
  regional manager); `manager/` a regional manager's record as the panel
  changes it, one operation per regional manager at a time: created with no
  thread, started by the goal from its page (its thread spawned once, however
  often the goal is sent), its profile edited, which retitles a started one's
  thread before it stores the rest, and deleted while it has no thread (a
  start finds the thread an earlier start spawned but never bound before it
  spawns one).
  `server.ts` runs the once-a-minute tick: agents, then
  the PR watch, then the verifiers, then the inbox (due reminders, unsent
  doorbells).
- `src/app/panel/`: the nav panel, its list (not started first, then by
  project), the New page (the profile and Create) and its routes, and the
  name it puts in bb's title bar. `src/app/profile/`: the avatar tile, the
  profile's fields, shared by the New page and the profile's editor, Delete
  for a manager not started yet, and `useManager`, a started one's name from
  bb's thread list joined with what the plugin keeps. The panel's page of a
  manager not started yet holds its profile and bb's composer for its goal;
  a started one's opens its thread. `src/app/thread/`: the manager's avatar
  and name above its thread's composer, which open the profile's editor.
  `src/app/board/`: the Board and its thread tab, with Memory at its bottom;
  `top-bar/` its verification chip and Settings menu, `issue/` its lanes and issue rows, `issue/detail/` an issue opened in
  place. `src/app/memory/`: the board's Memory section, its editor
  and the drafts it keeps.
- `skills/regional-manager/`: the regional manager's playbook, selected only
  for it. `skills/agent-work/`: an agent's playbook, selected only for
  agents. `skills/verifying/`: a verifier's playbook. `skills/crew-board/`:
  the user guide, selected for every thread.

## Develop

```sh
npm run typecheck
npm test
bb plugin build
```
