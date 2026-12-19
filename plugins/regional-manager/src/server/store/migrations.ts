// The plugin's schema: one list, written whole, in the words of issues and agents. bb records each
// statement's hash by its index and rejects a changed or reused one, so from this release on the
// list only grows. Nothing here drops, renames or rewrites a table.
//
// why every table of the design from the start, issue_relations and issues.parent_id included:
// the schema reads top to bottom in one place. Those two stay empty until dependencies and sub-issues
// write them. A table or column a later release needs is appended at the end.

export const MIGRATIONS: readonly string[] = [
  // A ticket is minted before its thread is spawned, and the thread's metadata carries it until bb
  // answers with the thread's id. why JSON: a role is read and written whole, never queried inside.
  `CREATE TABLE roles (ticket TEXT PRIMARY KEY, thread_id TEXT UNIQUE, role TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  // A regional manager. Its memory folder is named by its id; `verify` is whether its agents' done
  // handoffs get a verifier, the user's switch.
  `CREATE TABLE coordinators (id TEXT PRIMARY KEY, ticket TEXT NOT NULL UNIQUE REFERENCES roles (ticket),
     project_id TEXT NOT NULL, verify INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`,
  // Each memory file's revision, and the version it was last seen at (null: it doesn't exist).
  `CREATE TABLE memory_revisions (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), file TEXT NOT NULL, version TEXT,
     revision INTEGER NOT NULL, PRIMARY KEY (coordinator_id, file))`,

  // An issue, numbered per regional manager after its issue key: BBP-1, BBP-2… (issue_key below).
  // why kind without a CHECK: a new kind is a value of kindSchema, not a table rebuild. why JSON: the
  // criteria and the verifier are read and written whole; a null verifier lets the plugin pick. rest
  // is where it sits while no agent's work places it; closed_as is how the manager closed it.
  `CREATE TABLE issues (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT NOT NULL,
     kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, brief TEXT,
     done_criteria TEXT NOT NULL, verifier TEXT, parent_id TEXT,
     rest TEXT NOT NULL CHECK (rest IN ('backlog', 'todo')),
     closed_as TEXT CHECK (closed_as IN ('canceled', 'accepted')), closed_at INTEGER,
     created_at INTEGER NOT NULL, PRIMARY KEY (coordinator_id, id),
     FOREIGN KEY (coordinator_id, parent_id) REFERENCES issues (coordinator_id, id),
     CHECK ((closed_as IS NULL) = (closed_at IS NULL)))`,
  `CREATE INDEX issues_of_parent ON issues (coordinator_id, parent_id) WHERE parent_id IS NOT NULL`,
  // An issue depends on another. why a table: it is read from both sides ("blocks").
  `CREATE TABLE issue_relations (coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, depends_on TEXT NOT NULL,
     PRIMARY KEY (coordinator_id, issue_id, depends_on),
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id),
     FOREIGN KEY (coordinator_id, depends_on) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_relations_blocks ON issue_relations (coordinator_id, depends_on)`,

  // An agent: one thread holding one issue for its life, numbered a1, a2… per regional manager, so
  // the ended_* columns end the assignment. Its thread is its ticket's. why JSON: placement, base and
  // execution are read and written whole. environment_id, branch and head are where its work was
  // last seen, read as it handed off; fix_rounds counts the failed verdicts sent back to it.
  `CREATE TABLE agents (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT NOT NULL, issue_id TEXT NOT NULL,
     ticket TEXT NOT NULL UNIQUE REFERENCES roles (ticket), placement TEXT NOT NULL, base TEXT NOT NULL, execution TEXT NOT NULL,
     environment_id TEXT, branch TEXT, head TEXT, fix_rounds INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL,
     ended_how TEXT, ended_at INTEGER, left_handoff_id TEXT,
     PRIMARY KEY (coordinator_id, id), FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id),
     CHECK ((ended_how IS NULL) = (ended_at IS NULL)))`,
  // why: an issue has at most one agent at a time, as a fact of the database that two agent_start
  // calls at once can't both pass.
  `CREATE UNIQUE INDEX agents_holding ON agents (coordinator_id, issue_id) WHERE ended_at IS NULL`,

  // An agent's handoff, as it wrote it (why JSON: read and written whole), and the turn it was made in.
  `CREATE TABLE handoffs (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, agent_id TEXT NOT NULL,
     report TEXT NOT NULL, turn_seq INTEGER NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, agent_id) REFERENCES agents (coordinator_id, id),
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX handoffs_of_agent ON handoffs (coordinator_id, agent_id)`,
  `CREATE INDEX handoffs_of_issue ON handoffs (coordinator_id, issue_id)`,
  // A verifier's job and its verdict. why the subject as JSON: what a check judges is a variant
  // (check.ts), not a table. criteria and verifier are the issue's, copied when it was made.
  `CREATE TABLE checks (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL,
     handoff_id TEXT UNIQUE REFERENCES handoffs (id), subject TEXT NOT NULL, criteria TEXT NOT NULL,
     verifier TEXT, verdict TEXT NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX checks_of_issue ON checks (coordinator_id, issue_id)`,
  // The tick reads every check waiting for its verifier, and every returned verdict nobody has been told of.
  `CREATE INDEX checks_open ON checks (id) WHERE json_extract(verdict, '$.state') IN ('queued', 'running')`,
  `CREATE INDEX checks_unsettled ON checks (id) WHERE json_extract(verdict, '$.settlement.kind') IN ('pending', 'sending-back', 'waiting-for-ci')`,
  // A branch's pull request as the latest read that found one returned it (null: none has), with
  // when a read first saw its head commit, when this one was read, and the latest handoff as it
  // began; and, of every read, why the latest failed (null: it didn't), and when one was last tried.
  // why by branch: the pull request belongs to the branch, whichever agent works on it.
  `CREATE TABLE pr_snapshots (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), branch TEXT NOT NULL,
     snapshot TEXT, head_seen_at INTEGER, read_at INTEGER, handoff_at_read TEXT, unavailable TEXT, polled_at INTEGER NOT NULL,
     PRIMARY KEY (coordinator_id, branch))`,

  // Everything the plugin tells a regional manager about, in the order recorded. A doorbell
  // announced it once announced_at is set; crew_catch_up returned it once read_at is.
  `CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     event TEXT NOT NULL, at INTEGER NOT NULL, announced_at INTEGER, read_at INTEGER)`,
  `CREATE INDEX events_unread ON events (coordinator_id) WHERE read_at IS NULL`,
  `CREATE INDEX events_own_tree ON events (coordinator_id, id) WHERE json_extract(event, '$.kind') IN ('coordinator-edited-files', 'coordinator-tree-clean')`,
  // A doorbell bb queued and hasn't dispatched yet. While one is queued, no other is sent.
  `CREATE TABLE doorbells (coordinator_id TEXT PRIMARY KEY REFERENCES coordinators (id), queued_message_id TEXT NOT NULL UNIQUE)`,
  // A reminder: its note, when it is next due, and how often it repeats (null: once). why
  // AUTOINCREMENT here and on decisions: an id is never reused, so an old one can't reach a newer row.
  `CREATE TABLE reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     note TEXT NOT NULL, due_at INTEGER NOT NULL, every_ms INTEGER)`,
  `CREATE INDEX reminders_due ON reminders (due_at)`,
  `CREATE INDEX reminders_of_coordinator ON reminders (coordinator_id)`,
  // A decision put to the user: its question, its options (why JSON: read and written whole), the
  // issue it flags Needs you until answered (null: none), and the user's answer once given.
  `CREATE TABLE decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     issue_id TEXT, question TEXT NOT NULL, options TEXT NOT NULL, asked_at INTEGER NOT NULL, answer TEXT, answered_at INTEGER,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX decisions_of_coordinator ON decisions (coordinator_id)`,

  // Of a dependency, the close the regional manager knows of (null: it has known it open), by its key
  // (relations.ts unblockedSince): what the next read of every issue is compared with to announce
  // what was unblocked, once per close. why on the relation: it is written with the relation, from
  // the read the manager was answered from, and goes with it, so no relation is without one and none
  // outlives its relation. A fact about what the manager was told, read by nothing else: blocked and
  // ready are derived on every read.
  `ALTER TABLE issue_relations ADD COLUMN known_close TEXT`,

  // How many times each regional manager's issue facts were written: a row added to, changed in or
  // removed from any table its issues are viewed from (issue-facts.ts), or an agent's thread bound.
  // A read of its issues is current while this stays as it was when the read began
  // (current-views.ts). why triggers: the count moves in the statement that writes, inside its
  // transaction, so no write can forget it or count it late, and a write added later is counted by
  // the table it writes. A table the views come to read later gets its triggers appended after this.
  [
    `CREATE TABLE fact_writes (coordinator_id TEXT PRIMARY KEY, writes INTEGER NOT NULL)`,
    ...["issues", "issue_relations", "agents", "handoffs", "checks", "pr_snapshots", "decisions"].flatMap((table) => [
      countWrites(`${table}_inserted`, `INSERT ON ${table}`, "NEW.coordinator_id"),
      countWrites(`${table}_updated`, `UPDATE ON ${table}`, "NEW.coordinator_id"),
      countWrites(`${table}_deleted`, `DELETE ON ${table}`, "OLD.coordinator_id"),
    ]),
    countWrites("roles_bound", "UPDATE OF thread_id ON roles", "json_extract(NEW.role, '$.coordinatorId')"),
  ].join(";\n"),

  // A regional manager's profile but its name, which is its thread's title (profile.ts): its
  // description (null: none) and its avatar, as JSON, read and written whole. One started before
  // profiles has no description and the plugin's own icon. why the literal: a statement never changes.
  `ALTER TABLE coordinators ADD COLUMN description TEXT`,
  `ALTER TABLE coordinators ADD COLUMN avatar TEXT NOT NULL DEFAULT '{"kind":"icon","icon":"Workflow"}'`,

  // Whether a regional manager still waits for its goal: 0.3.0 spawned its thread with a placeholder
  // its hook held, and wrote 1 until the user's first message there was taken as its goal. One
  // started before it was given its goal as it started. Later releases have no hook: they read and clear the
  // flag only as they upgrade the regional managers 0.3.0 left waiting (held-managers.ts).
  `ALTER TABLE coordinators ADD COLUMN awaiting_goal INTEGER NOT NULL DEFAULT 0`,

  // A regional manager's name until it starts, the title its thread is spawned with; from then on its
  // thread's title is its name, and this one is written no more. A regional manager is created with no
  // thread, and its project is written as it starts: until then project_id is '' (the column is NOT
  // NULL since the first release). A started row's name is read nowhere, and null on one started before
  // this release; a row with no name and no thread is one 0.3.0 left waiting for its goal, which no list
  // shows until its upgrade (store.ts startOf and notStarted).
  `ALTER TABLE coordinators ADD COLUMN name TEXT`,

  // A decision the regional manager recorded on one of its issues with issue_update: what was decided
  // and why, and when, in the order recorded. Read with the questions put to the user naming the issue
  // as the issue's decisions (decision.ts issueDecisions). why no write count (fact_writes): no status
  // is viewed from it.
  `CREATE TABLE issue_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL,
     text TEXT NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_decisions_of_issue ON issue_decisions (coordinator_id, issue_id)`,

  // A regional manager's issue key (issue-key.ts), taken from its project's name as it starts: every
  // issue id of its opens with it, as BBP in BBP-4. Null until it starts. One started before this
  // release numbered its issues i1, i2… and has none until the plugin keys them (issue-keys.ts), which
  // writes it with its issues renamed, in one transaction.
  `ALTER TABLE coordinators ADD COLUMN issue_key TEXT`,

  // A done handoff's review (review.ts), read before its verifier starts: where it stands, and what
  // its reviewer found, as JSON read and written whole. A check made before reviews existed has no
  // review stage, so its verifier starts as before. why the literal: a statement never changes.
  `ALTER TABLE checks ADD COLUMN review TEXT NOT NULL DEFAULT '{"state":"none"}'`,

  // A returned verdict and one that could not run, and a reported or missed review, keep when they
  // came (verdict.ts, review.ts). One stored before: the time of the inbox event that announced its
  // check (checked, sent-back), else the check's own.
  `UPDATE checks SET verdict = json_set(verdict, '$.at', COALESCE(
       (SELECT min(e.at) FROM events e WHERE e.coordinator_id = checks.coordinator_id AND json_extract(e.event, '$.checkId') = checks.id), checks.at))
     WHERE json_extract(verdict, '$.state') IN ('returned', 'could-not-run')`,
  `UPDATE checks SET review = json_set(review, '$.at', COALESCE(
       (SELECT min(e.at) FROM events e WHERE e.coordinator_id = checks.coordinator_id AND json_extract(e.event, '$.checkId') = checks.id), checks.at))
     WHERE json_extract(review, '$.state') IN ('reported', 'missed')`,

  // An issue's feed reads the inbox events naming it (feed.ts).
  `CREATE INDEX events_of_issue ON events (coordinator_id, json_extract(event, '$.issueId')) WHERE json_extract(event, '$.issueId') IS NOT NULL`,

  // How many times each issue's feed facts were written: a row added to, changed in or removed from
  // any table its feed is read from (feed-reader.ts), an inbox event naming it, or one of its agents'
  // threads bound. An open tab of the issue is current while this stays (issue-tags.ts). why
  // triggers, as fact_writes: the count moves in the statement that writes, so no writer can forget
  // it, and a table the feed comes to read later gets its triggers appended after this. A relation
  // counts for both its issues: the one that depends, and the one it blocks.
  [
    `CREATE TABLE issue_writes (coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, writes INTEGER NOT NULL, PRIMARY KEY (coordinator_id, issue_id))`,
    ...[
      ["issues", "id"],
      ["issue_relations", "issue_id"],
      ["issue_relations", "depends_on"],
      ["agents", "issue_id"],
      ["handoffs", "issue_id"],
      ["checks", "issue_id"],
      ["issue_decisions", "issue_id"],
    ].flatMap(([table, column]) => [
      countIssueWrites(`${table}_${column}_inserted`, `INSERT ON ${table}`, "NEW.coordinator_id", `NEW.${column}`),
      countIssueWrites(`${table}_${column}_updated`, `UPDATE ON ${table}`, "NEW.coordinator_id", `NEW.${column}`),
      countIssueWrites(`${table}_${column}_deleted`, `DELETE ON ${table}`, "OLD.coordinator_id", `OLD.${column}`),
    ]),
    // A question put to the user names its issue, or none.
    countIssueWrites("decisions_issue_inserted", "INSERT ON decisions WHEN NEW.issue_id IS NOT NULL", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("decisions_issue_updated", "UPDATE ON decisions WHEN NEW.issue_id IS NOT NULL", "NEW.coordinator_id", "NEW.issue_id"),
    // An inbox event naming an issue: the feed shows some, and times its rounds by others.
    countIssueWrites("events_issue_inserted", "INSERT ON events WHEN json_extract(NEW.event, '$.issueId') IS NOT NULL", "NEW.coordinator_id", "json_extract(NEW.event, '$.issueId')"),
    // An agent's thread bound: the feed links it. why EXISTS: a ticket is minted before its agent's row.
    countIssueWrites(
      "roles_issue_bound",
      "UPDATE OF thread_id ON roles WHEN EXISTS (SELECT 1 FROM agents WHERE ticket = NEW.ticket)",
      "json_extract(NEW.role, '$.coordinatorId')",
      "(SELECT issue_id FROM agents WHERE ticket = NEW.ticket)",
    ),
  ].join(";\n"),

  // Whether a confirmed must-fix finding fails a returned verdict (verdict.ts mustFixFails), as it
  // does since this release. One that settled before keeps the outcome it was settled and announced
  // with, and so does one whose findings were on their way back, as they were sent; one still to
  // settle (pending, or waiting for CI) settles by the rule. A waiter the rule now fails is left
  // for that settlement, never superseded first (checks-store.ts supersedeChecks).
  `UPDATE checks SET verdict = json_set(verdict, '$.mustFixFails',
     json(CASE WHEN json_extract(verdict, '$.settlement.kind') IN ('pending', 'waiting-for-ci') THEN 'true' ELSE 'false' END))
   WHERE json_extract(verdict, '$.state') = 'returned'`,

  // An issue's log (log-event.ts): what has no other home, in the order written. Its plan's changes,
  // written with the edit (issues-store.ts updateIssue); each status the plugin observed it move to
  // (log-store.ts observeStatuses); and a log-began row, written here for every issue filed before
  // it, as the time of this release. why JSON: an event is read and written whole. why counted per
  // issue (issue_writes) and not in fact_writes: an open tab reads the issue again when its log
  // grows, while a status row must never overtake the read it was observed from (current-views.ts).
  `CREATE TABLE issue_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_log_of_issue ON issue_log (coordinator_id, issue_id)`,
  // The last status logged for each issue is read after every change.
  `CREATE INDEX issue_log_statuses ON issue_log (coordinator_id, issue_id, seq) WHERE json_extract(event, '$.kind') = 'status'`,
  // why julianday: it gives the milliseconds of now on every SQLite bb ships.
  `INSERT INTO issue_log (coordinator_id, issue_id, at, event)
     SELECT coordinator_id, id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), '{"kind":"log-began"}' FROM issues ORDER BY rowid`,
  [
    countIssueWrites("issue_log_issue_id_inserted", "INSERT ON issue_log", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("issue_log_issue_id_updated", "UPDATE ON issue_log", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("issue_log_issue_id_deleted", "DELETE ON issue_log", "OLD.coordinator_id", "OLD.issue_id"),
  ].join(";\n"),

  // Comments on issues (comment.ts): the user's, from an issue's tab, and the replies of its regional
  // manager and of the agent holding it, in the order posted. A reply answers a comment of the same
  // issue (comments-store.ts commentIssue). why JSON: an author is read and written whole. why
  // counted per issue: an issue's tab shows its comments.
  `CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL,
     reply_to INTEGER REFERENCES comments (id), at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX comments_of_issue ON comments (coordinator_id, issue_id)`,
  [
    countIssueWrites("comments_issue_id_inserted", "INSERT ON comments", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("comments_issue_id_updated", "UPDATE ON comments", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("comments_issue_id_deleted", "DELETE ON comments", "OLD.coordinator_id", "OLD.issue_id"),
  ].join(";\n"),

  // The submission a comment of the user's was posted by (comment.ts SubmissionId), so a retry of
  // the same one posts nothing more; null for a tool's comment. One comment per submission.
  `ALTER TABLE comments ADD COLUMN submission TEXT`,
  `CREATE UNIQUE INDEX comments_by_submission ON comments (coordinator_id, submission) WHERE submission IS NOT NULL`,

  // The count of failed verdicts at which the plugin itself asked the user about an issue
  // (rounds/cap.ts); null for every question the regional manager asked. why the only stored fact
  // of the cap: the failures are counted from the checks, and the lock is the open question.
  `ALTER TABLE decisions ADD COLUMN cap INTEGER`,

  // The queued message of the doorbell that announced the event while bb held it (null: none did,
  // or bb sent it at once), written with announced_at. why kept: a catch-up takes a queued doorbell
  // back only once no event it announced is unread (inbox.ts withdraw).
  `ALTER TABLE events ADD COLUMN doorbell TEXT`,

  // The follow-up issue a check's findings that held without blocking were filed in when its issue
  // passed, or, on the passing check, the one its pass filed (rounds/follow-up.ts); null: none. why on the check: a round is collected
  // once, and its issue's feed and catch-up read it from the check it describes, written in the
  // settling transaction that files the follow-up (checks-store.ts settleReturned).
  `ALTER TABLE checks ADD COLUMN follow_up_id TEXT`,

  // When the regional manager accepted the check's failed verdict as it is, into In review
  // (issues.ts statusEdit); null: never. why on the check: the issue reads In review from the check
  // that places it, and the time is written in the accept's one transaction with its reason, a
  // recorded decision, and the follow-up that collects its unfixed findings (issues-store.ts updateIssue).
  `ALTER TABLE checks ADD COLUMN accepted_at INTEGER`,

  // The branch a done handoff's work is on, kept on its check's subject (check.ts). A check made
  // before gets its agent's branch as last recorded, the one its issue's pull request was read on
  // until then.
  `UPDATE checks SET subject = json_set(subject, '$.branch',
       (SELECT a.branch FROM agents a WHERE a.coordinator_id = checks.coordinator_id AND a.id = json_extract(checks.subject, '$.agentId')))
     WHERE json_extract(subject, '$.kind') = 'handoff'`,

  // The option the regional manager recommended when it asked (decision.ts); null: none, as for
  // every question asked before, and the plugin's own at a cap.
  `ALTER TABLE decisions ADD COLUMN recommended TEXT`,

  // Attachment bytes (attachments-store.ts): a handoff's files, their records kept in its JSON.
  // why a BLOB and not a file: it is written in the handoff's one transaction, and goes with its manager.
  `CREATE TABLE attachment_files (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     name TEXT NOT NULL, type TEXT NOT NULL, bytes BLOB NOT NULL)`,

  // The reviewer the manager named on an issue (issues.ts), and on a check of a done handoff the
  // issue's when it was made, copied as its verifier is; null: the plugin picks (review.ts). why
  // JSON: an execution is read and written whole, as the verifier's is.
  `ALTER TABLE issues ADD COLUMN reviewer TEXT`,
  `ALTER TABLE checks ADD COLUMN reviewer TEXT`,

  // The latest turn of its agent's thread a handoff stands through (handoff.ts standsThrough): its
  // own turn, a later one once that turn's end left its code unchanged (turn-end.ts); null once a
  // later turn changed it, or a later handoff of its agent replaced it. why its own turn for each
  // agent's latest handoff stored before: it stood through exactly that turn under the rule it was
  // stored under; an earlier one was replaced.
  `ALTER TABLE handoffs ADD COLUMN stands_through INTEGER`,
  `UPDATE handoffs SET stands_through = turn_seq
     WHERE rowid = (SELECT MAX(later.rowid) FROM handoffs later WHERE later.coordinator_id = handoffs.coordinator_id AND later.agent_id = handoffs.agent_id)`,

  // The Jira ticket an issue was started from (jira-ticket.ts); null: none, as for every issue filed
  // before. why one JSON column: its key and link are one fact, never half written.
  `ALTER TABLE issues ADD COLUMN jira TEXT`,

  // How a question was settled (decision.ts Outcome), as JSON; null while it is open. why one
  // column: an answer with where it was given and when, or a withdrawal with its reason, is one
  // fact, never half written. An answer stored before reads as given in its card. why even on a
  // question naming no issue: before its row opened the manager's thread, the Board answered it as
  // a card does, and the stored row can't tell the two apart.
  `ALTER TABLE decisions ADD COLUMN outcome TEXT`,
  `UPDATE decisions SET outcome = json_object('kind', 'answered', 'text', answer, 'source', json_object('kind', 'feed'), 'at', answered_at)
     WHERE answer IS NOT NULL`,
  `ALTER TABLE decisions DROP COLUMN answer`,
  `ALTER TABLE decisions DROP COLUMN answered_at`,

  // The regional manager's own threshold for compacting its context (compact-at.ts), as JSON; null:
  // the default, so a manager set to nothing follows it if it changes. why beside verify: both are
  // the user's settings for one manager.
  `ALTER TABLE coordinators ADD COLUMN compact_at TEXT`,

  // What the plugin knows of its own last compaction of the manager (compact-at.ts
  // AfterCompaction), as JSON; null: it never compacted it. why JSON: a reading is one fact, the
  // turn it was taken of with its figure, never half written.
  `ALTER TABLE coordinators ADD COLUMN after_compaction TEXT`,

  // Whether the regional manager's Board shows a status with no issues, under its header with a 0
  // count; off for every manager until the user turns it on in the Board's Settings. why beside
  // verify: both are the user's settings for one manager.
  `ALTER TABLE coordinators ADD COLUMN show_empty_statuses INTEGER NOT NULL DEFAULT 0`,

  // A question's options as objects, each its label and its details (decision.ts Option); every
  // option stored before, a label alone, reads as that label with no details. why json_each's key
  // order: an option's place is its number in the card. why only text: an option already an object
  // stays as it is, so the statement changes nothing run twice.
  `UPDATE decisions SET options = (SELECT json_group_array(CASE type WHEN 'text' THEN json_object('label', value, 'details', NULL) ELSE json(value) END)
       FROM (SELECT type, value FROM json_each(decisions.options) ORDER BY key))`,
  // Why a question is asked and what rides on it, as Markdown (decision.ts); null: none, as for every
  // question asked before, and the plugin's own at a cap.
  `ALTER TABLE decisions ADD COLUMN context TEXT`,

  // The ticket of a regional manager's chat (chat-store.ts): its role, a chat on one of the plugin's
  // desks, binds the thread the user talks to it in. Null: no chat, and the user reads the manager in
  // its own thread. why an index for uniqueness: SQLite adds no UNIQUE column to a table.
  `ALTER TABLE coordinators ADD COLUMN chat_ticket TEXT REFERENCES roles (ticket)`,
  `CREATE UNIQUE INDEX coordinators_chat_ticket ON coordinators (chat_ticket)`,
  // Each message a manager posted in its chat with crew_reply: its id, the item's key in the chat,
  // and the work turn it was written in, by the seq of that turn's turn/started in the work thread,
  // with the seq of a message of that turn the work thread shows, where it opens on the reply
  // (chat/reply-anchor.ts; null: none yet, or the turn showed none).
  // why unique by work turn: the user gets one reply per turn, however many times the call is made.
  `CREATE TABLE chat_replies (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT PRIMARY KEY,
     chat_thread_id TEXT NOT NULL, work_thread_id TEXT NOT NULL, work_turn_seq INTEGER NOT NULL, anchor_seq INTEGER,
     at INTEGER NOT NULL, UNIQUE (work_thread_id, work_turn_seq))`,
  // Whether a reply's anchor search is settled: found (anchor_seq set), or its turn ended showing no
  // message, so it is never searched for again (chat/reply-anchor.ts). 0: still to search, after a
  // read that failed or found its turn running. why set for each anchored reply: those are settled.
  `ALTER TABLE chat_replies ADD COLUMN anchor_searched INTEGER NOT NULL DEFAULT 0`,
  `UPDATE chat_replies SET anchor_searched = 1 WHERE anchor_seq IS NOT NULL`,
  // That the manager's chat's last turn failed on a message of the user's bb refused for the work
  // thread, so Continue there sends nothing (chat-store.ts): JSON, bb's reason. Null: none stands.
  // why on the manager's row, beside its chat's ticket: it is that chat's, and goes with it as the chat closes.
  `ALTER TABLE coordinators ADD COLUMN chat_refusal TEXT`,
  // What each reply a manager wrote with crew_reply says (store/chat/note-store.ts): its summary, the
  // chat message's first paragraph; its one picture shown open, and its details, folded (null: none);
  // each image in them pointed at its copy in attachment_files. why its reply's id: a note is its
  // work turn's one reply, and that id keys its message in the chat.
  `CREATE TABLE chat_notes (id TEXT PRIMARY KEY REFERENCES chat_replies (id), coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     summary TEXT NOT NULL, visual TEXT, details TEXT)`,
  // A note is any message the plugin posts in the chat as a summary and folded details: a reply, and
  // now also a turn's fallback and a question's context (note-store.ts insertNotes), which no reply
  // row stands for. why rebuilt: SQLite can't drop a column's REFERENCES in place; nothing refers to chat_notes.
  `CREATE TABLE chat_notes_unbound (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id), summary TEXT NOT NULL, visual TEXT, details TEXT)`,
  `INSERT INTO chat_notes_unbound (id, coordinator_id, summary, visual, details) SELECT id, coordinator_id, summary, visual, details FROM chat_notes`,
  `DROP TABLE chat_notes`,
  `ALTER TABLE chat_notes_unbound RENAME TO chat_notes`,
  // The details folded under a question's context in the manager's chat (decision.ts): the context is
  // its one-line summary there. Null: none, as for every question asked before, and any on an issue.
  `ALTER TABLE decisions ADD COLUMN details TEXT`,
  // How a note reaches the chat (model/chat/note.ts): 'answer', with the user's own turn; 'news' or
  // 'now', from a wake, written at `at`, which waits until it is due (posted_at null) and is then
  // posted with the rest of the chat's waiting news at posted_at. why posted_at: a chat with news
  // posted since the user's last read counts as unread before bb counts the message (news.ts).
  `ALTER TABLE chat_notes ADD COLUMN urgency TEXT NOT NULL DEFAULT 'answer'`,
  `ALTER TABLE chat_notes ADD COLUMN at INTEGER`,
  `ALTER TABLE chat_notes ADD COLUMN posted_at INTEGER`,
  // The manager's line over all the news a note goes out with (model/chat/note.ts): it leads that
  // message and is its push. Null: the note goes out alone, or is an answer.
  `ALTER TABLE chat_notes ADD COLUMN unread_summary TEXT`,
  // What a note of news is `about` (model/chat/news/subject.ts): an issue's id, or the manager's few
  // words; null: none, and always for an answer. why rebuilt: a note is a sum, an answer or news, and
  // SQLite adds a CHECK only with the table; nothing refers to chat_notes.
  `CREATE TABLE chat_notes_sum (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id), summary TEXT NOT NULL, visual TEXT, details TEXT,
     urgency TEXT NOT NULL CHECK (urgency IN ('answer', 'news', 'now')), at INTEGER, posted_at INTEGER, unread_summary TEXT, about TEXT,
     CHECK ((urgency = 'answer') = (at IS NULL)),
     CHECK (urgency <> 'answer' OR (posted_at IS NULL AND unread_summary IS NULL AND about IS NULL)))`,
  `INSERT INTO chat_notes_sum (id, coordinator_id, summary, visual, details, urgency, at, posted_at, unread_summary)
     SELECT id, coordinator_id, summary, visual, details, urgency, at, posted_at, unread_summary FROM chat_notes`,
  `DROP TABLE chat_notes`,
  `ALTER TABLE chat_notes_sum RENAME TO chat_notes`,
  // The composer's choices a manager started in a chat spawns its work thread on, once its chat passes
  // on its first message (contract.ts StartChoices, JSON); null: it has a work thread, or no chat start.
  `ALTER TABLE coordinators ADD COLUMN start_choices TEXT`,

  // A question on an issue asked while its manager's chat was bound gets one line in that chat
  // pointing to it (model/chat/news/pointer.ts): chat_pointer is 1, written by the statement that
  // asks it, so no way of asking can leave it out. The pointer, once posted, is the note that names
  // the question (decision_id), and a question has one; one answered or withdrawn first gets none.
  // why the pointer is made as it goes out, not as the question is asked: the question's open state
  // stays in one place, and the line takes the link the plugin's id gives, which bb hands the server.
  `ALTER TABLE decisions ADD COLUMN chat_pointer INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE chat_notes ADD COLUMN decision_id INTEGER REFERENCES decisions (id)`,
  `CREATE UNIQUE INDEX chat_notes_of_decision ON chat_notes (decision_id) WHERE decision_id IS NOT NULL`,

  // Where the work thread opens on a note, Show in work thread's target (note-store.ts): the seq of
  // a message the work thread shows, of the work turn that wrote the note; null: none (yet), as for
  // the plugin's pointer. why moved off chat_replies: a turn's fallback is a note too, with no reply
  // row, so every note keeps its anchor in one place.
  `ALTER TABLE chat_notes ADD COLUMN anchor_seq INTEGER`,
  `UPDATE chat_notes SET anchor_seq = (SELECT anchor_seq FROM chat_replies WHERE chat_replies.id = chat_notes.id)`,
  `ALTER TABLE chat_replies DROP COLUMN anchor_seq`,

  // The chat message each note of news went out in (note-store.ts): the note it is kept under, the
  // oldest it was posted with, or the answer that carried it. A note that joins an unread news
  // message later takes that message's, which is how the directive, whose ids are fixed in the
  // posted Markdown, finds it. Null: waiting, an answer, or posted before this. unread_summary, the
  // manager's line over a batch, is no longer written: news no longer waits for a read to need one.
  `ALTER TABLE chat_notes ADD COLUMN message_id TEXT`,
  `CREATE INDEX chat_notes_of_message ON chat_notes (message_id) WHERE message_id IS NOT NULL`,
];

/** The trigger `name`: after each row `on` names, one more write of the issue `issue` of the regional manager `manager`. */
function countIssueWrites(name: string, on: string, manager: string, issue: string): string {
  return `CREATE TRIGGER ${name} AFTER ${on} BEGIN
     INSERT INTO issue_writes (coordinator_id, issue_id, writes) VALUES (${manager}, ${issue}, 1)
       ON CONFLICT (coordinator_id, issue_id) DO UPDATE SET writes = writes + 1;
   END`;
}

/** The trigger `name`: after each row `on` names, one more write of the regional manager `manager` names. */
function countWrites(name: string, on: string, manager: string): string {
  return `CREATE TRIGGER ${name} AFTER ${on} BEGIN
     INSERT INTO fact_writes (coordinator_id, writes) VALUES (${manager}, 1) ON CONFLICT (coordinator_id) DO UPDATE SET writes = writes + 1;
   END`;
}
