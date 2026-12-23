Experimental: it may break with a bb update.

Replaces bb's thread list with one Activity list of every parent thread from
every project, latest first, with pinned threads above it and the Working,
Asleep and Archived shelves folded at its foot. While you have regional
managers, a row tops it with a small Managers | Threads icon segment and the
shown view's options: Managers shows the pinned ones as a grid of avatars above
the rest, listed oldest first by their avatar, name and the first sentence of
their latest message, and Threads is the list without them. Each view has its
own project filter and a Compact switch for one-line rows. Each row shows the thread's agent, its project's coloured initial, its
title, its pull request, how many threads run under it, and its state or how
long ago it last moved. Right-click a row for bb's own thread menu, with Sleep (or
Wake) added; under the pointer, its corner offers Archive. A thread put to
sleep waits on Asleep until its time, then comes back to the top. Rest on a row
for its card: its state and since when, machine, project, branch, pull request,
its plan while it works, and a tree of its subthreads to open.

## What you get

- **Managers | Threads**, only while a regional manager is open: a small
  segment of two icons (a plain white blob for Managers, a list for Threads,
  each named in a tooltip) at the left of a row at the top, which switches the
  whole list. The shown view's options button sits at the row's right end.
  Managers shows each regional manager
  by its avatar, its name and, under it, the first sentence of its latest
  message (one line), oldest first; a click opens its thread and right-click opens bb's thread menu.
  Pinned managers leave that list for a grid of tiles above it, at most three
  a row: each its avatar and its name, in bb's pin order, parted from the list
  by a gap. An avatar is the robot the Regional Manager plugin draws, which makes
  one small gesture as the pointer enters its row or tile, or, under that
  plugin's Blob avatars setting, a blob whose eyes follow the pointer while it
  rests there.
  Threads is everything below, with the open managers taken out of every
  section but Archived. The choice is remembered in this browser; ← and →
  move between the tabs. Managers' own options hold a Compact switch (off by
  default), which makes each manager one line, its avatar and name, and, once
  your managers span two or more projects, a filter among those projects.
- **Pinned** at the top, only while something is pinned, in bb's pin order.
- **Activity** below it: every parent thread from every project, the one whose
  turn most recently ended first; opening or reading a thread doesn't move it.
  Subthreads and bb's hidden helper threads never get
  a row of their own.
- **Shelves** at the foot of the list: **Working** holds the threads under way
  (running, or waiting on background work or on a subthread that reports back
  to them; a thread whose wait just ended stays there a few seconds while its
  next turn starts, so it doesn't flash Completed on Activity), **Asleep** the threads put to
  sleep, soonest to wake first, and **Archived** holds bb's archived threads. They start folded, showing how many they hold.
  Archived counts every archived parent thread, loaded or not (only the
  chosen project's while the list is narrowed to one). Opened,
  Archived shows its latest 10 and loads more 25 at a time.
- Click any section's title to fold or unfold it. The threads' options button
  (at the end of Activity's title, or at the right of the top row while there
  are managers) narrows every section to one project, and the title
  then reads "Activity · project". Its Compact switch picks one line a row
  (the default) or two. The folds, the filter and the density are remembered
  in this browser.
- A row shows the thread's agent, its project's coloured initial, its
  title (fading out where it doesn't fit, and running through to its end
  under the pointer), its branch's pull request (number,
  coloured open, draft, merged or closed), how many threads run under it, and
  in its corner either its state (working, connecting, waiting, awaiting input,
  pending approval, done, failed) or how long ago it last moved. With Compact
  off, a second line says its branch and its machine.
- The open thread's row, or its parent's when a subthread is open, is
  highlighted. Clicking a row opens the thread; dragging it out to the main
  area opens it in a split.
- Right-click a row (or press the Menu key or Shift+F10 on it) for bb's own
  thread menu, the same one bb's list opens, with **Sleep** (or **Wake**) added
  to it.
- **Sleep** puts a thread away until a time: in 1 hour, in 3 hours, this
  evening, tomorrow at 9, next Monday at 9, or a moment you pick with Custom….
  It waits on Asleep, its corner saying how soon it wakes (`45m`, `3h`, `2d`).
  At its time it comes back to the top of Activity with a yellow alarm glyph,
  which opening the thread clears. It wakes early, for good, when it asks you
  something or fails, and Wake brings it back at once. Pinned and archived
  threads don't sleep. Sleep times are kept by the plugin's server, so every
  client shows the same; bb itself and its CLI know nothing of them.
- Rest the pointer on a row (or move keyboard focus to it) and, after a
  moment, its card opens beside it: the full title, its state and since when
  ("Working · for 4m", "Asleep · wakes at 9:00 AM", "Completed · 5m ago"), the
  machine, project and branch it runs on ("· worktree off main"), its pull
  request, its plan while it works ("Todo 3/9", folded past six steps to the
  one in progress and its neighbours, "2 earlier" and "4 later" opening the
  rest), and its subthreads as a small tree, busy ones first. Click a
  subthread to open it, or "Show all" to open the thread. Once a card is open,
  moving to another row swaps it at once, and the pointer can cross other rows
  on its way to the card. From a focused row, Tab reaches its subthreads and
  Escape comes back. Escape, a click, a right-click or a scroll puts it away.
  There is no card on a phone-width screen.
- Under the pointer, a row's corner becomes an Archive button (Unarchive on the
  Archived shelf). As in Zeron, it works even while the agent does, and bb
  stops the agent. Double-click a row to rename it in place.

## How it works

The list reads bb's own live sidebar data, so it costs no extra request and
updates exactly when bb's list would. Pull requests come from bb's GitHub PR
Status plugin, one batched read for the rows on screen; a thread waiting for
you is asked what it waits on (an approval or an answer) while its row is on
screen. Sleep times are one small read from the
plugin's own database, refreshed on every client when one changes. Managers'
avatars come from the Regional Manager plugin's published `coordinators` read,
read again when a manager's thread is created, renamed or archived, when a
plugin is updated or its settings change, and every minute; without it, a manager shows a plain disc. A manager's line is its own
latest reply with text, read from its thread's events and read on as they
arrive. It draws only the rows on screen. The New
thread button, search, navigation and footer stay bb's. To go back to bb's list,
choose it under Settings → Appearance → Sidebar.
