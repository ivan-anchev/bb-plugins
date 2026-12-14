---
name: pr-reviews
description: What the PR Reviews plugin's left-rail app and its card on the new-thread screen show (a list in the main pane of your pull requests across every GitHub project and merge requests across every GitLab project on a host glab is signed in to, in Authored by me, Needs my review and Recently merged sections with stacked pull requests as trees, one attention dot per row, a header with chips that list one section and a Filter that hides the sections you don't watch, and headings that fold their section, a page per pull request with a state badge that changes its state on GitHub (ready for review, convert to draft, close by press and hold, reopen) and a Merge button that merges an open one by press and hold (Merge, or Squash and merge or Rebase and merge from its chevron, as the repo allows), Summary, Changes and Guide tabs and a read-only side panel of reviewers, checks and labels, and a badge counting ready guides), the Summary tab's Activity (conversation comments, reviews with their threads as rows that open the Changes tab, commits and events folded into lines that open in place, and a composer that posts a conversation comment, with Quote), what the Changes tab shows (the whole diff as a file tree beside every file's diff in one scrolling list drawn like bb's own, the tree following the file you read, lockfiles and very large diffs folded behind Load diff, with path, kind and extension filters, Unified or Split, and Wrap lines), how a guide reads (the What this PR does overview, the step-by-step walkthrough with its ←/→ and J/K keys, findings under their lines with Ask about this and Comment, and the view options for tests and findings), how to select lines in any diff with the gutter's + and use the one comment box under them (drawn as bb's composer, with Preview, a Send as chip whose menu picks Ask to ask the review thread, Comment to post a GitHub review comment or Review to add it to a pending review, and one send button; nothing posts before you send, and review threads never post), how the PR's GitHub review threads show in every diff (under their lines above any finding, or at their file, outdated ones over their original lines; long threads, bot comments and resolved threads folded) with Reply, Ask about this and Quote reply in the same box, how Start review runs a hidden review thread in a new worktree that finishes with the submit_review agent tool, the Review chat side panel that shows that thread's live conversation with a composer, how a guide for an older commit reads (New commits, with Update guide asking the same thread to update it), its Review instructions setting, where its data comes from and what it posts (the GitHub CLI, or the GitLab CLI), what differs on GitLab (drafts as the pending review, Approve and Request changes as GitLab allows, comments refused once the head moved or when GitLab would run a line as a quick action, merging on GitLab), and how to point a user at it.
---

# PR Reviews

The PR Reviews plugin adds a **PR Reviews** entry to bb's left rail. It has one
agent tool, `submit_review`, offered only to its own review threads, one
setting, and no CLI command.

## The sidebar

Opening PR Reviews shows your pull requests in the main pane, keeping bb's
thread sidebar (or Activity) visible. In wide panes the PR list sits beside the
selected review. In narrow panes, opening a PR shows its review; **Pull requests**
above it returns to the list. The list includes every bb project whose git remote is on github.com
(`git@github.com:owner/name.git`, `ssh://git@github.com/owner/name`, or
`https://github.com/owner/name`). The remote is the one bb recorded for the
project. When bb recorded none (a project created before its `origin`
existed), PR Reviews reads `git remote get-url origin` in the project's default
checkout instead. There is no project picker. Three sections show, in this
order, each with a sticky heading and its count; an empty one shows one quiet
line instead:

- **Authored by me**: your open pull requests, drafts included, and the ones
  you closed without merging in the last 7 days. Most recently updated first.
- **Needs my review**: open, non-draft pull requests by others that request a
  review from you or a team you are on (GitHub's `review-requested:@me`). Most
  recently updated first.
- **Recently merged**: pull requests you authored or reviewed that merged in
  the last 7 days. Most recently merged first.

**Fold a section.** Click a section's heading to fold it to just its heading
and count; click again to open it. Which sections are folded is kept in this
browser across reloads, like the Filter's choice.

**The header.** A bar at the top of the list, the height of bb's own pane
headers, holds the section chips and the Filter icon; it stays put as the list
scrolls. The chips are **All**, then **Mine**, **Review** and **Merged** for the
sections the Filter shows. A chip lists only its section; **All** lists every
shown section again. The chip lasts for this session, not across reloads, and
hides nothing for good. Hiding the chip's section with the Filter goes back to
**All**.

**Filter sections.** The Filter icon at the header's end opens a menu, **Show sections**, with one checkbox
per section and its count, and **Show all sections**. Unchecking a section
hides it; the menu stays open while you toggle. While any section is hidden
the Filter icon shows brighter. Hiding all three leaves one line, "All
sections are hidden · Show all". The choice is kept in this browser across reloads, not on the
bb server, so another browser or computer starts with all three shown.
A stack-mate row still says where it is listed (**Yours**, **Review**) when
that section is hidden.

Each search reads up to 100 pull requests. Each row is one line: the author's
GitHub avatar (two initials when it has none), the title, and at the end a
badge with the PR's state icon and number on a wash of its state's colour:
green open, grey draft, purple merged, red closed. A title too long for the row
fades out at its end and, under the pointer, slides through to its end. The
title is quiet, and firm on the open row and on a row with an attention dot.
Rows show no guide state.
Hovering a row, focusing it with the keyboard, or opening it shows the repo's
name at its end; the row's tooltip names the title, `owner/name #number` and
the author.

A row may carry one dot on its avatar's corner, the first of: **CI failing**
(red), **Changes requested** (amber), **New activity** (white in the dark
theme): GitHub updated the pull request after you last opened its page in PR
Reviews. A pull request you never opened has new activity only in Needs my
review. Merged and closed pull requests carry no dot. The tooltip and a screen
reader name the dot in words. If PR Reviews cannot record that you opened a
page, the page says so above its header with **Try again**.

**Stacks.** A pull request whose base branch is another pull request's head
branch, in the same repo, sits on it. When a section lists two or more pull
requests of one stack, they show as a tree under a heading **Stack #N** (N is
the bottom pull request, the one the others build on) with how many of the
stack's pull requests the section lists ("3 of 5"). The tree lists the whole
stack, top first with the bottom pull request last, so a merged bottom stays in
place; a pull request of the
stack listed in another section, or in none, is a dim row that says where it is
listed (**Yours**, **Review**, or its merged icon). When a section lists only
one pull request of a stack, it is a plain row with its place, such as `1/7`.
The stack's other pull requests come from each listed repo's open pull
requests (up to 100) and its 20 most recently merged ones.

Clicking a row, dim ones included, opens that pull request's page in the first
bb project (in bb's project order) with its repo. A repo that no bb project has
lists nothing.

The rail entry shows a badge with the number of open pull requests that have a
guide for their current commit, in the project of the pull request page you
opened last, and no badge at zero.

## The homepage card

The new-thread screen shows a card under the composer with one of the
sidebar's sections, **Needs my review** by default. Its title is a menu:
click it to switch to **Authored by me** or **Recently merged**, each with its
count. The choice holds until bb reloads. The card lists the section's first
three PRs, in the sidebar's order, and in the header how many it lists in all.

Each row is the title, then a badge at the right with the PR's number and
state icon, coloured as the page's state badge: green open, grey draft, purple
merged, red closed. Under the title,
`owner/repo · avatar author · age`; the avatar carries the sidebar's one
attention dot (CI failing, changes requested, or new activity). The age is
since the PR merged in Recently merged, else since it last changed. Clicking a row opens that PR's page.

It reads the same data as the sidebar, so the two always agree; an empty
section shows the sidebar's empty line. The Homepage plugin, when installed,
places it beside its Activity card; without it, the card has its own row under
the composer.

## The page

Clicking a row opens that PR's page. It opens on a header bar, as tall as bb's own pane headers
and ruled off from the page the same way: the PR's state in the sidebar's badge, by name (green
Open, grey Draft, purple Merged, red Closed), with `owner/repo #number` beside it, and at the bar's
end **Review**, or **Finish review** while you have a pending review (see "Reviewing on GitHub" below),
**Merge** while the PR is open (see "Merging" below), then icon
buttons, each named by its tooltip: **Review chat** (opens the review thread's chat beside the
page; shown once a review has started, see "Review chat" below) and **Open on GitHub** (opens the
PR on github.com). Under the bar sit the title and the author's GitHub avatar and login with
`base-branch ← head-branch`.

### Changing the state

The badge opens a menu of the changes GitHub allows: click it, or focus it and
press Enter, Space or ↓ (the arrows move, Esc closes it). Each row names the
state it leads to on its badge. An open PR offers **Convert to draft** and **Hold
to close**; a draft, **Ready for review** and **Hold to close**; a closed PR,
**Reopen** (a closed draft comes back as GitHub decides, as a draft). Close runs
only after you hold its row about 0.7 seconds, with the pointer or with Enter or
Space, as a red wash fills it; a shorter press says "Keep holding to close".
The others run on one choice. A merged PR's badge is not a button; hovering it
says "Merged pull requests can't change state".

While `gh` runs, the chosen row says so ("Converting to draft…") and the menu
stays open. Once GitHub has the change the menu closes, and the badge and the
sidebar row show the new state without a Refresh; the sidebar row can take a
few seconds longer, while GitHub's search catches up. If GitHub refuses, the
reason shows under the rows and nothing changes: not signed in to `gh`, no
permission, no network, a PR your account can't see, or a PR merged or closed
on GitHub since the page read it (Refresh to see it). When GitHub doesn't
answer within a minute the change may still have happened, so it says to
Refresh and check before trying again, and never retries by itself.

### Merging

An open PR whose repository allows merging has a **Merge** button in the header bar, a quiet
toolbar action like Review beside it, with a purple merge mark, and a chevron beside it when the repository allows more than one method. The chevron's menu lists the
methods the repository allows, each with a line on what it does: **Merge** (a merge commit),
**Squash and merge** and **Rebase and merge**. The one you pick names the button. It starts on
Merge, or on the first method allowed when the repository turns merge commits off. A draft, a
closed PR and a merged one have no Merge button.

A merge can't be undone, so the button merges only after you hold it about 0.7 seconds, with the
pointer or with Enter or Space, as a purple wash fills it. Its tooltip says "Hold to merge" (or
"Hold to squash and merge"), and a shorter press shows it at once saying "Keep holding to merge".
While `gh` runs a spinner takes the merge mark's place. It merges only the head the page shows: if commits were pushed since the page read
the PR, GitHub refuses, and the button says "New commits were pushed to this pull request since
the page loaded. Refresh to see them before you merge." A branch GitHub found conflicting can't
merge: the button stays inert, a warning takes the merge mark's place, and its tooltip says why. Any other refusal, such as a required
review or check (branch protection), shows in GitHub's words under the button until you press
Esc or click away. Once GitHub has merged, the button reads "Merged" until the badge turns
purple Merged; the sidebar row follows as it does for a state change.

Under the header sit three tabs, **Summary**, **Changes** and **Guide**, as one segmented control:
the selected tab is raised on a recessed track. A PR opens on Summary. The Changes tab carries the PR's lines added and removed,
`Changes +A −D`, as GitHub counts them. The header and the tabs stay put, and each tab scrolls on its
own. Switching tabs keeps the guide where you left it, on the same step and
scroll position, and Changes at the same place in its list and with the same
open folders. Leaving the PR and coming back opens Changes at the file you were
reading, until bb reloads. With focus on a tab, ← and → (and Home and End) move between the tabs.

**Summary** shows the PR's own description, rendered as markdown, or "No
description provided." when the PR has none, and under it the PR's **Activity**
(see "Activity" below). Beside them, a side panel shows the PR's details as
GitHub has them, read only:

- **Reviewers**: everyone asked for a review that is still outstanding (a team
  shows as the team), and everyone whose latest review approved, requested
  changes or commented. Each row has a glyph for where they stand (Approved,
  Changes requested, Commented or Awaiting review, which screen readers hear by
  name), the GitHub avatar (the login's first letter when it fails to load), and
  the login or team name. Someone asked again after an earlier review shows as
  Awaiting review; dismissed and draft reviews are left out.
- **Checks**: one status beside the heading, `N failing` when any check fails,
  else `N running` when any is still pending, else `N passing`; then the checks
  by name, failing first, then pending, then passing. The first three always
  show; any more sit behind **Show N more**. Each check with a details page
  opens it outside bb; one without is plain text.
- **Labels**: one chip per label, with a dot in the label's GitHub color.

A section with nothing in it is left out, and a PR with no reviewers, checks or
labels has no side panel. The panel never changes anything on GitHub. It comes
with the PR's own read, so Refresh updates it. With no side panel, or on a page
narrower than 600px, the description takes the whole width.

### Activity

Under the description, **Activity** shows what happened on the PR, oldest
first, the way GitHub's Conversation tab does. Everything but a message is one
quiet line: a small grey glyph in a left gutter, a sentence in grey, then how
long ago ("· 8d ago", in days up to a month). A thin line joins the glyphs of
neighbouring lines and stops at every message.

- **The first line** is the PR's opening: "Opened by X", or "Opened as a draft
  by X" when its timeline shows it opened as a draft, with a green glyph.
- **Conversation comments**, **reviews with an open thread**, and **reviews
  with a body and no thread** sit on the page: the avatar, then one line of the
  name, `author` after the PR author's, `bot` after an app's, a review's
  verdict (`approved` in green, `requested changes` in red, else `reviewed`)
  and how long ago, with the markdown under it in a borderless bubble. A bot's body is clamped to three lines with **Show more**; nobody
  else's is. **Quote** and a link to GitHub show on hover or focus.
- **A review's threads** show under it as rows in a tinted group: the file name
  and line in monospace, the thread's first line, and "resolved", "outdated" or
  both when they apply. A row opens the **Changes** tab at that file, with the
  thread opened, in view and focused, its diff drawn even if it was folded;
  if the Changes filters hide the file, they are cleared. A thread on a file the diff no longer changes is plain
  text, with "not in this diff" after its state, and opens nothing.
- **Commits and events** (labels, title changes, review requests, assignees,
  milestones, force-pushes, base branch changes, mentions, ready for review,
  draft, closed, reopened, branch deleted or restored, auto-merge) are one line
  each, as GitHub words them. Consecutive changes of one kind between two
  messages fold into one line: commits ("Pushed 3 commits"), and one person's
  force-pushes ("X force-pushed 7 times"), labels ("X added a and b and removed
  c"), review requests ("X requested a review from a, b and c") and mentions.
  Commit lines name no one: GitHub's timeline gives a commit no author. A
  folded line with a count ends in ›: Enter or a click opens it in place to its
  commits (sha and headline), force-pushes (sha → sha) or mentions, each with
  its clock time, and closes it again. A label added and later removed in the
  same run is a line of its own, "X added and removed a".
- **A review with only a verdict** is one line, "X approved · 5d ago". A review
  whose threads are all resolved is one line too, "X reviewed · 1 resolved
  thread · 6d ago ›", which opens in place to its body, if it has one, and its
  thread rows.
- **The merge** is one line with the purple merged glyph, "X merged into
  main". The close a merge causes is left out.

Opening eases out and closing is quicker; with reduced motion both are
instant. Which lines you opened is kept while the page is open; whether a
review is a line comes from each read, so a thread GitHub reopens shows its
review on the page again. When a read changes how a review shows while focus
is in it, focus moves to the line or the review that replaces it.

At the foot, the comment box comments on the PR's conversation: write, preview,
then **Comment** (⌘↵) posts it (see "Commenting on GitHub"). **Quote** on a
message adds it to the box as a `> ` quote after any text there, and takes you
to the box; nothing posts before Comment. The posted comment shows in the
activity when it re-reads.

Activity comes from the same read as the review threads, so Refresh updates it,
and a failed read shows its error above the activity already shown.

**Changes** shows the PR's whole diff, base to head, as GitHub serves it now.
It needs no guide: it works on any PR, before a review starts. It reads the diff (`gh pr diff`) the first time the
tab is opened, not when the page opens.

- **The tree**: every changed file in its folders, with its `+N −M` (an added
  file shows only `+N`, a deleted one only `−M`, a binary file "Binary") and a
  letter for how it changed (A, M, D or R). Click a file, or move to it with
  the arrow keys and press Enter or Space, to scroll the list to its diff. As
  you scroll the list, the tree highlights the file you are reading and keeps
  its row in view.
- **The diffs**: every listed file, top to bottom in the tree's order, in one
  scrolling list, as GitHub's Files changed shows them. Each file is a card:
  its header (its path, and its `+N −M` as bb's own diff shows them) stays at
  the top while you read the file, over its diff, drawn with bb's own diff
  engine and code theme, so it looks like bb's diff view. A file's diff draws
  as you scroll near it. A lockfile (`pnpm-lock.yaml`, `package-lock.json`,
  `yarn.lock`, `Cargo.lock` and the like) and any diff of over 1,000 changed
  lines is folded, with **Load diff** to draw it.
  A binary file, a file renamed without changes, or a file with no changed
  lines shows a sentence saying so instead, with the file's review threads
  under it. Once the file's text at the PR's
  head has loaded (`gh api`, for a modified or renamed file of up to 1 MB),
  clicking "N unmodified lines" between hunks shows those lines; until then,
  or when that read fails, the diff shows as the patch draws it.
- **The header**: "N files, +A −D" (hover or focus it for the lines by kind:
  code, tests, mocks, generated files, docs), then four icon buttons:
  - **Search filenames** opens a path filter: comma-separated plain text or
    globs (`*.md`, `docs/**`), with `!` to exclude (`!*.test.ts`). A renamed
    file matches by either path. Escape closes it and clears the filter.
  - **Filter files**: Hide tests, each kind, each file extension, Deleted
    files, and Reset filters. While a filter is on, the summary reads "M of N
    files" and the button carries a dot.
  - **Collapse all folders** / **Expand all folders**.
  - **Diff settings**: Unified or Split, and Wrap lines.
- **The divider** between the tree and the diff drags, or takes ← → (↑ ↓ when
  stacked), Home and End. Below a 48rem-wide panel the tree sits above the
  diff.

The path filter and the filters are kept per PR, and the diff settings for
every PR, until bb reloads.

**Guide** shows one screen per review state, and its label carries the state: a
dot once a guide exists, a spinner while the review thread writes one:

- **No guide yet**, with **Start review**.
- **Writing the guide**, while the review thread works: a spinner, the time
  since the review started ("4:12 so far."), **Review chat**, and **Cancel**.
  Cancel stops the thread and the page returns to No guide yet. Cancel needs
  only bb, not GitHub, so it works while GitHub is unreachable. If bb cannot
  stop the thread, Cancel shows the error, the page keeps showing Writing the
  guide, and clicking Cancel again retries.
- **The review finished without a guide**, when the review thread for the PR's
  current commit stopped without submitting one: **Ask it to submit the
  guide** messages the thread to finish (the page reads Writing the guide while
  it answers), and **Review chat** shows what it said.
- **The guide**, once one exists (see "Reading a guide" below).
- **The guide with new commits**, when the PR's newest guide is for an older
  commit: the guide shows as usual under a banner, "N new commits since this
  guide was written", with **Update guide** (see "Update guide" below). After a
  force push removed the guide's commit from the PR, the banner reads "The PR
  changed since this guide was written". New commits show after a Refresh.

The page and the badge follow the review thread on their own; no refresh is
needed. Archiving or deleting a review thread returns the PR to No guide yet.

## Review chat

Review threads are hidden from bb's thread sidebar: PR Reviews starts them
hidden, and the first time it loads it hides the ones it started earlier. A
review thread you show again yourself (`bb thread update <id> --visibility
visible`) stays shown.

**Review chat** opens a **Review chat** tab in the page's side panel with the
review thread's whole conversation, live: its messages, tool calls and a
composer to write to it. It is bb's own chat, so it streams, queues and stops
like any thread. While a review runs you watch the thread work. Everything the
page sends the thread appears there too: Ask about this, questions about
selected lines, Ask it to submit the guide, and Update guide.

The tab always shows the review thread of the PR on screen. Open another PR and
it shows that PR's thread, or says the PR has no review thread yet; when a PR
gets a new review thread, it switches to it. The panel's **+** menu also lists
Review chat on a PR's page. Close the tab with its ×, or the panel with the
title bar's panel button.

## Selecting lines and the comment box

Every diff on the page can select lines: the Changes tab's file diff, each
guide step's hunks, and the overview's hidden hunks. Hover a line to show the
gutter's **+** (the one bb's own Changes tab shows): click it to select that
line, or drag from it for a range. Clicking a line number selects that line
too, shift-click extends the selection, and a drag over the numbers selects a
range. In Split view a range can start in one column and end in the other. A
context line counts as new, whichever column it was clicked in. Clicking the
code itself selects nothing.

Each diff has one comment box. Selecting lines highlights them and opens the
box under the last one, after any finding there, with its text field focused.
Pick other lines in the same diff and the box moves there, keeping what you
wrote. The box has:

- Your text, written in markdown. ⌘B, ⌘I, ⌘E and ⌘K (Ctrl on Windows and
  Linux) wrap the selected text in bold, italic, `code` or a link.
- **×** at the top right to discard: the text and the selection go.
- **Send as** at the bottom left, a chip naming what your text goes as, like
  the model chip in bb's own composer. It opens a menu of **Ask the agent**
  (the review thread), **Comment** (GitHub, at once; **Reply** in a thread)
  and, on a PR you didn't write, **Add to review** (your pending GitHub
  review; see "Reviewing on GitHub"), each with a line on what it does. One
  that can't send stays in the menu, greyed out, with its reason in place of
  that line. The box opens on the one you last picked in any box, where it can
  send; otherwise on Comment, or on Review while you have a pending review.
  The placeholder says what your text goes as. Where there is only one thing
  to send as, the Summary tab's box, the chip is a label, not a menu.
- **Preview** (the eye) at the bottom right renders your markdown as bb's chat
  does, in place of the text; press it again to go back to writing.
- The **send** button after it (⌘↵, Ctrl+↵ off a Mac) sends your text as the
  chip says; its tooltip names the action, such as "Comment (⌘↵)". It needs
  some text.

The box is drawn as bb's composer, so it follows your theme as bb's own does.

Esc in an empty box closes it and clears the lines; a box with text ignores
Esc, so a draft is never lost to it. While the box is open, Esc elsewhere on
the page, after a click outside it, does nothing; with nothing open, Esc does
what it always does. Pressing the one selected line's number again closes an
empty box; a box with text stays where it is, with nothing selected.

Sent as **Ask**, your text goes to the review thread, queued behind anything it is
doing: the file, the lines and their sides, the commit the diff shows, the
selected lines themselves (marked as untrusted PR data) and your text, as
markdown. The box then says "Sent to the review thread", with **Open Review
chat**, where the answer arrives, and **Done**. With no review thread yet Ask is
disabled, its tooltip saying to start an agent review. If the send fails, the
text stays in the box with the error beside the switch until you change the
text.

If you change the text while it is still sending, the box stays
open with your new text, unsent. A line above the buttons says the earlier text
went ("Commented with your earlier text." with **View on GitHub ↗**, or "Sent
your earlier text to the review thread." with **Open Review chat**), and Esc
keeps the box as for any text. When a send finishes, **Done** takes focus only
if focus was in that box; focus you have moved on, such as into another step's
box, stays where it is.

## GitHub's comments in the diffs

Every review thread GitHub has on the PR shows in each diff that holds it: the
Changes tab's file diff and the guide step whose hunk has its lines. A thread
sits under its last line, above any finding there, as a band across the
whole diff, gutter included. Each comment, in GitHub's order, shows its
author's avatar, then one line: the name, `author` after the PR author's, `bot`
after an app's, an amber **Pending** for a comment in your pending review,
which only you can see until you submit it, a warning badge on the first comment of a thread whose lines
are stale (**Outdated**, or **On another commit**), and how long ago (the exact
time on hover). Its markdown sits under that line in a borderless
bubble. **Quote** and a link to the comment on GitHub show when you hover or
focus the comment.

- **A long thread** (more than three comments) shows its first and latest
  comments, with **N more** between them to show the rest.
- **A bot's comment** is clamped to three lines, with **Show more**.
- **A resolved thread** is one row, "Resolved · name · first line", with the
  number of comments when there is more than one; the row opens it. Open, its
  footer says "Resolved by X", with **Collapse**. A thread GitHub reopens shows
  open again on the next read.

Threads on no line of the diff show above it, at their file. A comment on the
whole file needs no label. An **Outdated** thread, whose lines GitHub no longer
has in the PR's diff, opens with the lines it was written on, drawn like the
diff's code across the band; when they are wider than the band, Tab to them and
scroll them with the arrow keys. A thread on another commit's lines than the
diff shows, such as a guide written before new commits, does the same, its badge
saying "On another commit". In a guide, a
file's threads at the file show on its first hunk in each step; a file with no
text changes shows them under its one line, in a step or under "Not in this
guide".

**Reply** and **Ask about this**, under a thread, open the diff's one comment
box there, keeping any text it held, on Comment (or Review, if you last
picked it) and on Ask. **Quote** on a comment does the same on the mode you
last picked, and adds the comment as a `> ` quote after that text, as GitHub's
Quote reply does. In a thread, **Ask** sends the review thread your question
with the GitHub thread's comments, and **Comment** posts your text as a reply
in that thread. While you have a pending review, **Review** adds the reply to
it.

## Commenting on GitHub

PR Reviews posts to GitHub only a review comment, reply or conversation
comment you wrote or picked, when you send it as **Comment** from a comment
box (the send button, or ⌘↵, Ctrl+↵ off a Mac), from any tab, and a review you
add to and submit yourself (see "Reviewing on GitHub"). The only other change
it makes on GitHub is a PR's state, when you choose it from the header's state
badge (see "Changing the state"), or merge it with the header's Merge button (see "Merging"). It
posts nothing else: no edit, and
no review or approval you didn't submit. Review threads never post. A conversation comment,
from the Summary tab's box, goes to the PR's conversation, on no file.

The comment goes through `gh` as your account, on the commit the diff shows,
which GitHub may later mark outdated. The box then reads "Commented", with
**View on GitHub ↗** and **Done**, and the PR's comments are read again, so the
new comment or reply shows in its thread in place. A double click posts once.

- **One line** is a line comment on that line: the `RIGHT` side for added and
  context lines, `LEFT` for removed ones. **Several lines inside one hunk**
  are a multi-line comment from the first to the last, across sides too.
- **Lines GitHub can't anchor to**, such as unchanged lines you expanded or
  lines across two hunks, become a comment on the whole file that starts by
  quoting them: the file, the lines and the commit, then the lines in a `diff`
  block, then your text.

The box says where a comment goes only when that isn't obvious, in a line
above the buttons: "Comments on commit abc1234, not the latest." when the diff
shows an older commit than the PR's (a guide written before new commits), and
"Posts as a file comment:" with the reason for a file comment.

Comment is disabled, with the reason beside the buttons, for:

- **A commit no longer in the PR** (force-pushed away): "Commit abc1234 is no
  longer in the PR (force-pushed). To comment on the current code, Refresh and
  use the Changes tab, or update the guide."
- **Over 65,536 characters**, GitHub's limit, quote included.

If posting fails, the text stays with the reason beside the buttons, until you
change the text or one of the reasons above disables Comment, which then shows
instead: not
signed in to `gh`, no permission, a locked conversation, a PR or repository
your account can't see, GitHub's own words for a comment it refused (most
often lines no longer in that commit's diff), no network, or a comment too
long to hand to `gh`. When GitHub doesn't answer within a minute the comment
may have been posted, so it says to check the PR before posting again, and
never retries by itself.

## Reviewing on GitHub

On a PR you didn't write, the comment box on lines (in the Changes tab and in
a guide) also offers **Review** in Send as, as GitHub's "Start a review" does. It
adds your comment to your pending review on GitHub, starting one if you have
none, or joining the one you have, even one started on github.com. No one else
sees it until you submit the review; the comment shows in its thread marked
**Pending**, and the box reads "Added to your review". GitHub puts a review
comment on the PR's latest commit, so Review shows only on a diff of it.

While you have a pending review:

- **Finish review**, with the number of pending comments, sits at the top of
  the page, in its header bar beside Review chat, on every tab. It opens a summary field
  (optional) and **Comment**, **Approve** or **Request changes**, then
  **Submit review**, which publishes the review and its comments; or **Discard
  review**, which asks once, then deletes the review and its comments. On your
  own PR it offers Comment only, since GitHub refuses the others. The summary
  stays when the popover closes, and while it holds text Esc does not leave
  the PR. Once GitHub has it, the control says "Review submitted" or "Review
  discarded" until the comments are read again, then goes.
- The comment box opens on **Review**, on lines and in a thread, and
  **Comment** is greyed out: GitHub refuses a comment or reply on its own
  then, as GitHub.com does. On lines of an older commit Review is greyed out
  too, its tooltip giving the reason.
- If GitHub refuses the submit (a review submitted or discarded elsewhere, or
  no network), its words show in Finish review and your summary stays.

With no pending review, on a PR you didn't write, the same place holds
**Review**, as GitHub's "Review changes" does: it approves, requests changes
or comments at once, with no line comments first. Its popover has a comment
field, required for Comment (GitHub refuses an empty one) and optional for
Approve and Request changes, the same three choices and **Submit review**;
there is nothing to discard. Once GitHub has it, the control says "Review
submitted" for a moment, then offers Review again. On your own PR it doesn't
show: comment from the Summary tab's composer instead.

A review started elsewhere shows after Refresh. A Comment that GitHub refuses
because a review went pending elsewhere says to add it to your review instead,
and the box then opens on Review.

## Reading a guide

A guide opens on **What this PR does**:

- The guide's problem and approach, then **Before** and **After** lists when
  the change alters behaviour.
- **Findings**: each finding's priority, **Must fix**, **Should fix** or
  **Nit**, and its title, with **Step n** going to the step that shows its
  hunk. A finding on a hunk the guide leaves out, or on a test the view
  options hide, has no step link.
- **Not in this guide**: each hunk or set of files the agent left out, with
  its reason. Show expands the hunk's diff, or lists the files.
- A byline: "Written by <model> for <short commit>, <how long ago>" ("the
  review thread" when bb reported no model).

The bar at the bottom reads **Start the walkthrough · N steps**. Each step
shows its title, its explanation, **For you to decide** when the agent left the
reader a decision, then its hunks: each one diff, drawn with bb's own diff
engine and code theme, under its file path. A hunk the agent
collapsed is one line, its path and reason, with Show. A file with no text
changes (a binary file, a pure rename) is one line saying so.

A finding sits in a grey block directly under its line, inside its hunk's diff:
its priority, title and body, then **Ask about this** and **Comment**. A
finding on a removed line
sits under that removed line, and the replaced pair keeps its word
highlighting. Findings on the same line stack in the order the thread gave
them. Both buttons select the finding's line and open the diff's comment box
under the finding (see Selecting lines and the comment box). **Ask about this**
opens it empty, on Ask; asking from it, while the box is still on that line, sends the
question quoting the finding, so the thread knows which one. **Comment** fills
the box with the finding's title in bold over its body, unless the box already
holds your text, on Comment (or Review, if you last picked it), and sends it
as Commenting on GitHub describes. Closing the box
returns focus to the finding's button.

The view-options icon at the right end of the tab bar, shown on the Guide tab
once there is a guide, opens a popover of switches, each shown only when the
guide has something for it:

- **Show tests and mocks**, off by default. Tests and mocks are spotted from
  the file path. While it is off, their hunks leave the steps, a step of tests
  alone leaves the walkthrough, the step count follows, and Not in this guide
  shows a Tests and mocks row whose Show turns the switch on.
- **Show findings**, on by default. Off, the overview's Findings and every
  block in the steps are hidden, and each diff is drawn whole.

The switches are remembered for the session, across PRs, and reset when bb
reloads. Turning one keeps the reader on their step, or on the nearest
earlier step still shown.

On a step the bar reads `‹ n / N ›`. **→** or **J** goes to the next step,
**←** or **K** to the previous one; Next on the last step returns to the
overview, and Previous on the first step does too. Hovering or focusing an
arrow shows where it leads ("What this PR does" before step 1, "Back to the
overview" after the last); Escape closes that tooltip. The keys do nothing
while you type in a text field, such as bb's composer in a split view, or
with ⌘, Ctrl or Alt held. All guide text renders inline markdown (`code`,
emphasis, links) the same way.

## Start review

Start review pins the PR's diff at its current head and base commits, fetches
both commits into the project's repository, then starts a thread titled
`Review #<number>: <title>` in the PR's bb project, in a new worktree of the
default branch (never your own checkout), with permission mode `auto`. Its
first message is PR Reviews' own rules, then the **Review instructions**
setting as written, then the PR's facts: title, author, branches, head and
base commits, and the list of hunks the guide must cover. The PR's text is
marked as untrusted, and the thread is told never to write to GitHub. Each
file in the hunk list is written as a JSON string, so a file name with an
invisible character (a zero-width space, a bidi override) shows it as an
escape such as `\u200B` instead of hiding it. The thread's plugin metadata
records `{repo, number, headSha}`.

Clicking Start review twice starts one thread. If a push lands while the diff
is being read, Start review says "The PR is being pushed to right now" and
starts nothing; try again.

A review thread cannot reach GitHub: bb's workspace sandbox blocks it. So
before the thread starts, PR Reviews runs `git fetch origin <head>:refs/pr-reviews/<number>/head
<base>:refs/pr-reviews/<number>/base` (by commit, so a later push cannot move
them) in the project's default checkout, whose repository the review worktree
shares. The thread is told not to run `gh` or fetch, to run `git checkout
--detach <head>`, and to read the change with `git diff <base>...<head>`,
which shows the same hunks as GitHub. If the fetch fails, Start review shows
"Could not fetch PR #<number>'s commits" with git's message, and starts
nothing.

The fetch runs on the machine that runs bb, so Start review works only for a
project whose default checkout is on that machine. For a project whose default
checkout is on another enrolled machine, Start review says "PR Reviews can
only review a project whose default checkout is on the machine running bb"
and runs nothing: no diff read, no fetch, no thread.

A PR that already has a guide for its current commit cannot be started again:
Start review says "This PR already has a guide for its current commit."

## Update guide

Update guide brings a guide for an older commit up to the PR's current head.
Like Start review, it first pins the PR's diff at the current head and base,
and fetches both commits into `refs/pr-reviews/<number>/`, in the project's
default checkout on the machine running bb (a checkout on another machine is
refused the same way). Then it messages the **same** review thread that wrote
the guide, queued behind anything it is still doing. The message gives the new
head and the guide's head, tells it to `git checkout --detach <new head>`, to
review only the new commits with `git diff <guide head>..<new head>`, and to
call `submit_review` again with a complete guide for the new head, covering
every hunk in the new hunk list it carries. From then on, that thread's
`submit_review` calls are accepted only for the new head, and checked against
its diff; a call its earlier turn makes for the old head is refused.

The page reads Writing the guide while the thread works, then shows the guide,
and the guide's byline names the new commit. The older guide is kept: it is stored by
its commit, and no submission can overwrite it once Update guide (or Start
review) has asked for a newer one, even after a Cancel. If the thread that wrote the guide was
archived or deleted, Update guide starts a new review instead, exactly as Start
review does. Clicking Update guide twice sends one message. If it fails, the
error shows beside the button and the guide stays.

## The submit_review tool

A review thread finishes by calling `submit_review` with the head commit the
guide is for (`headSha`, as Start review's or Update guide's message names it)
and the whole guide: `overview` (`problem`, `approach`, optional `behaviour {before, after}`), 1 to
7 `steps` (each a `title`, an `explanation`, an optional `forYou`, and `hunks`
of `{file, hunk, collapsed?}`), `hidden` (`{file, hunk, reason}` or `{files,
reason}`), and `findings` (`{file, line, side?, priority: p0|p1|p2, title,
body}`). A hunk is named by its range header (`@@ -18,9 +18,19 @@`; the `@@`
marks, trailing function text and an omitted `,1` are accepted), and a file
with no text changes by `whole file`.

The tool is offered only to threads PR Reviews started, recognised by the
thread's origin and its `{repo, number, headSha}` metadata; a thread started
from bb's composer does not have it. A PR has one review run at a time: the
review Start review or Update guide last asked for, replacing any earlier one.
On each call PR Reviews looks up the thread's run, accepts the call only when
its `headSha` is that run's commit, checks the guide against the diff pinned for
it, and stores it by repo, PR number and head commit. A second accepted guide
for the same commit replaces the first. A rejected call saves
nothing, and its message lists every problem at once:

- **Missing**: hunks in no step and not in `hidden`.
- **Listed more than once**: hunks placed twice, with both places.
- **Unknown files** and **Unknown hunks** (with the file's real hunks).
- **Findings outside the diff**: a finding's line is in none of its file's
  hunks on that side (the message lists the file's line ranges).

More than 7 steps is refused by the tool's own input check: "Invalid arguments
for tool "submit_review": steps: Too big: expected array to have <=7 items".
A call for any other commit, or from a thread whose review was cancelled or
replaced by a newer review, is refused ("this thread is not writing a guide for
"<headSha>" in PR Reviews"); the refusal never names the run's commit.

When a guide is accepted, the page shows the guide and the badge counts it,
without a refresh.

## Settings

**Settings → PR Reviews → Review instructions** (`instructions`): a multi-line
text field, empty by default. Its text is sent as-is to every new review
thread, after PR Reviews' own rules. Put your review rules and any skill text
here. A blank field sends nothing.

## Refresh and errors

The **Refresh** button in the page's title bar re-reads the sidebar's pull
requests, the open PR, its diff once the Changes tab has read it, its
guide, and the selected file's text. Clicking the PR that is already open does
the same as Refresh. When a read fails, its error shows above
whatever was already on screen, and the old sidebar stays. GitHub-side
changes (new pull requests, merges, reviews, CI) show after a Refresh; review
threads starting or stopping, and a state change made from the badge, re-read
the sidebar on their own. Typical errors:

- "PR Reviews needs the GitHub CLI": `gh` is not installed or not on the
  login shell's `PATH`.
- "The GitHub CLI isn't signed in": run `gh auth login`, then Refresh.
- "Could not read the git remote of <project>": `git remote get-url origin`
  failed in that project's default checkout for a reason other than a missing
  checkout, a folder that is not a git repository, or a missing `origin` (those
  just leave the project out of the sidebar). The message is git's own, for
  example a broken `.git/config` or a permission error. The other projects
  still list.

## GitLab

PR Reviews reads and writes GitLab merge requests as it does GitHub pull
requests, on every GitLab host the GitLab CLI (`glab`) on the machine that runs
bb is signed in to (`glab auth login --hostname <host>`). That sign-in is what
makes a host trusted: there is no setting, and a project on a host `glab`
isn't signed in to is left out quietly. A project is on GitLab when its remote
(`git@host:group/project.git`, `ssh://`, or `https://` without a port) names
such a host; an https remote with a port isn't read.

What is the same: the sidebar's three sections (Needs my review is the merge
requests that list you as a reviewer; Recently merged counts one you were a
reviewer of as reviewed by you), stacks, the page, the Changes tab, the guide,
Review chat, the comment box with Ask, Comment and Review, Reply and Quote, the
state badge's Ready for review, Convert to draft, Close and Reopen, and Finish
review.

What differs:

- A merge request reads `group/project !number`, and the page links to it on
  GitLab. Avatars are initials; bb fetches nothing from GitLab with your
  credentials, so an image uploaded to a private project doesn't render.
- **Merging stays on GitLab.** The page has no Merge button for a merge
  request: GitLab's page has the approvals, pipelines and merge train a merge
  needs.
- **Your pending review is your GitLab drafts.** Review adds a draft; Finish
  review counts every draft you have on the merge request, those on the
  conversation too, and publishes all of them, as GitLab's own Submit review
  does. A draft shows as Pending, with no time, since GitLab keeps none, and
  a thread of drafts has no Reply until it is published. While you have
  drafts, Comment still posts at once, as GitLab allows; the box starts on
  Review. If your drafts changed on GitLab since the page read them, Submit
  review is refused until you Refresh, so it publishes only what you saw.
  Discard review deletes the drafts you saw, and keeps any written since.
- **Submitting:** Comment marks you as having reviewed. Approve is offered when
  GitLab lets you approve, and approves the head the page showed when you
  chose it: after a push, choose it again; GitLab refuses an approval of an
  older head and nothing is published. Request changes is offered only when
  you are a listed reviewer who didn't write the merge request and may
  approve, since GitLab records it from no one else, and PR Reviews checks
  afterwards that GitLab recorded it. When GitLab takes only part of a review
  (it approved but didn't publish, published but refused the summary, kept a
  draft, or didn't record the request for changes), or PR Reviews couldn't
  confirm what it took, the popover says so, and the page re-reads. Once the
  publish was sent, your summary counts as sent and the field clears, so
  submitting again never posts it twice; only a publish GitLab refused (a 4xx)
  with nothing published keeps it. A new pending review starts the popover afresh.
- **Comments go on the diff GitLab holds now.** A line, range or file comment
  is placed by PR Reviews' own reading of that diff, a range within one hunk,
  and is refused once new commits have been pushed: Refresh, then comment.
- **Quick actions are refused.** GitLab runs a comment line that starts with
  `/` and a word (`/approve`, `/merge`) as a command. Any comment, reply,
  draft or review summary holding such a line is refused before anything
  runs, naming the command: put it in backticks. A review is refused too when
  one of your saved drafts, written on GitLab or anywhere else, holds one,
  naming the draft: edit or delete it on GitLab first.
- **A write goes to the merge request the page shows.** If the project's
  remote now points elsewhere, the write is refused: Refresh.
- GitLab's own lines (`marked this merge request as draft`, `added 1 commit`)
  show in the Summary's activity, their links pointed at the host; a thread on
  a file a later push dropped from the diff shows there too. A bot is an
  account GitLab marks as one.
- A write GitLab didn't confirm may have happened: one that got no answer in
  time, no response, any 5xx (GitLab may have acted before it failed), or a
  success that isn't GitLab's JSON (a proxy's page). A 4xx is GitLab's
  refusal, in its words. It says so and is never sent again, and a review's drafts are
  not read back as unpublished. Refresh to check.
- `glab` follows a redirect the signed-in instance sends, with your credentials.

## Where the data comes from

PR Reviews runs `gh pr list`, `gh pr view` and `gh pr diff` (for the Changes
tab, and to pin a reviewed commit's diff) for the project's `owner/name` on the
machine that runs bb; for the sidebar, one `gh api graphql` call with one search
per section over every project's repo, and one more for the open and recently
merged pull requests of the repos it found; and `git remote get-url origin` for a
project whose remote bb did not record. On Start review and Update guide it
also runs `git fetch` in the project's default checkout, which only adds the refs under
`refs/pr-reviews/`. Its writes are `gh api --method POST` to
`repos/<owner>/<name>/pulls/<number>/comments` (a review comment, or a reply
under `…/comments/<id>/replies`) or `repos/<owner>/<name>/issues/<number>/comments`
(a conversation comment), run when you click Comment or Reply; `gh api
graphql` mutations for your pending review (`addPullRequestReviewThread`,
`addPullRequestReviewThreadReply`, `submitPullRequestReview`,
`deletePullRequestReview`), run when you add to, submit or discard it; and
`gh pr ready <number>`, `gh pr ready <number> --undo`, `gh pr close <number>`
or `gh pr reopen <number>` with `-R <owner>/<name>`, run when you choose a
change from the state badge. The diff pinned for each reviewed commit, each review run, each guide, and
when you last opened each pull request are kept in the plugin's own SQLite database (`plugins/pr-reviews/data.db` in bb's data
directory).

On GitLab it runs `glab api --hostname <host>` only, as your `glab` account,
with every request pinned to that host over verified https and every body on
stdin: GraphQL for the sidebar, a merge request's detail and its reviewers,
and REST for the diff (`raw_diffs`), files, discussions and drafts. Its writes
are `POST …/merge_requests/<iid>/discussions` (a comment on lines or a file),
`…/discussions/<id>/notes` (a reply), `…/notes` (a conversation comment) and
`…/draft_notes` (a draft); `…/approve` and `…/draft_notes/bulk_publish` to
submit; `DELETE …/draft_notes/<id>` to discard; the `mergeRequestSetDraft`
mutation for draft and ready; and `PUT …/merge_requests/<iid>` with
`state_event` to close or reopen.
