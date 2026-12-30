export const APPEND_ONLY_MIGRATIONS: readonly string[] = [
  `CREATE TABLE roles (ticket TEXT PRIMARY KEY, thread_id TEXT UNIQUE, role TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE coordinators (id TEXT PRIMARY KEY, ticket TEXT NOT NULL UNIQUE REFERENCES roles (ticket),
     project_id TEXT NOT NULL, verify INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)`,
  `CREATE TABLE memory_revisions (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), file TEXT NOT NULL, version TEXT,
     revision INTEGER NOT NULL, PRIMARY KEY (coordinator_id, file))`,

  `CREATE TABLE issues (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT NOT NULL,
     kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, brief TEXT,
     done_criteria TEXT NOT NULL, verifier TEXT, parent_id TEXT,
     rest TEXT NOT NULL CHECK (rest IN ('backlog', 'todo')),
     closed_as TEXT CHECK (closed_as IN ('canceled', 'accepted')), closed_at INTEGER,
     created_at INTEGER NOT NULL, PRIMARY KEY (coordinator_id, id),
     FOREIGN KEY (coordinator_id, parent_id) REFERENCES issues (coordinator_id, id),
     CHECK ((closed_as IS NULL) = (closed_at IS NULL)))`,
  `CREATE INDEX issues_of_parent ON issues (coordinator_id, parent_id) WHERE parent_id IS NOT NULL`,
  `CREATE TABLE issue_relations (coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, depends_on TEXT NOT NULL,
     PRIMARY KEY (coordinator_id, issue_id, depends_on),
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id),
     FOREIGN KEY (coordinator_id, depends_on) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_relations_blocks ON issue_relations (coordinator_id, depends_on)`,

  `CREATE TABLE agents (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT NOT NULL, issue_id TEXT NOT NULL,
     ticket TEXT NOT NULL UNIQUE REFERENCES roles (ticket), placement TEXT NOT NULL, base TEXT NOT NULL, execution TEXT NOT NULL,
     environment_id TEXT, branch TEXT, head TEXT, fix_rounds INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL,
     ended_how TEXT, ended_at INTEGER, left_handoff_id TEXT,
     PRIMARY KEY (coordinator_id, id), FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id),
     CHECK ((ended_how IS NULL) = (ended_at IS NULL)))`,
  `CREATE UNIQUE INDEX agents_holding ON agents (coordinator_id, issue_id) WHERE ended_at IS NULL`,

  `CREATE TABLE handoffs (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, agent_id TEXT NOT NULL,
     report TEXT NOT NULL, turn_seq INTEGER NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, agent_id) REFERENCES agents (coordinator_id, id),
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX handoffs_of_agent ON handoffs (coordinator_id, agent_id)`,
  `CREATE INDEX handoffs_of_issue ON handoffs (coordinator_id, issue_id)`,
  `CREATE TABLE checks (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL,
     handoff_id TEXT UNIQUE REFERENCES handoffs (id), subject TEXT NOT NULL, criteria TEXT NOT NULL,
     verifier TEXT, verdict TEXT NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX checks_of_issue ON checks (coordinator_id, issue_id)`,
  `CREATE INDEX checks_open ON checks (id) WHERE json_extract(verdict, '$.state') IN ('queued', 'running')`,
  `CREATE INDEX checks_unsettled ON checks (id) WHERE json_extract(verdict, '$.settlement.kind') IN ('pending', 'sending-back', 'waiting-for-ci')`,
  `CREATE TABLE pr_snapshots (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), branch TEXT NOT NULL,
     snapshot TEXT, head_seen_at INTEGER, read_at INTEGER, handoff_at_read TEXT, unavailable TEXT, polled_at INTEGER NOT NULL,
     PRIMARY KEY (coordinator_id, branch))`,

  `CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     event TEXT NOT NULL, at INTEGER NOT NULL, announced_at INTEGER, read_at INTEGER)`,
  `CREATE INDEX events_unread ON events (coordinator_id) WHERE read_at IS NULL`,
  `CREATE INDEX events_own_tree ON events (coordinator_id, id) WHERE json_extract(event, '$.kind') IN ('coordinator-edited-files', 'coordinator-tree-clean')`,
  `CREATE TABLE doorbells (coordinator_id TEXT PRIMARY KEY REFERENCES coordinators (id), queued_message_id TEXT NOT NULL UNIQUE)`,
  `CREATE TABLE reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     note TEXT NOT NULL, due_at INTEGER NOT NULL, every_ms INTEGER)`,
  `CREATE INDEX reminders_due ON reminders (due_at)`,
  `CREATE INDEX reminders_of_coordinator ON reminders (coordinator_id)`,
  `CREATE TABLE decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     issue_id TEXT, question TEXT NOT NULL, options TEXT NOT NULL, asked_at INTEGER NOT NULL, answer TEXT, answered_at INTEGER,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX decisions_of_coordinator ON decisions (coordinator_id)`,

  `ALTER TABLE issue_relations ADD COLUMN known_close TEXT`,

  [
    `CREATE TABLE fact_writes (coordinator_id TEXT PRIMARY KEY, writes INTEGER NOT NULL)`,
    ...["issues", "issue_relations", "agents", "handoffs", "checks", "pr_snapshots", "decisions"].flatMap((table) => [
      countWrites(`${table}_inserted`, `INSERT ON ${table}`, "NEW.coordinator_id"),
      countWrites(`${table}_updated`, `UPDATE ON ${table}`, "NEW.coordinator_id"),
      countWrites(`${table}_deleted`, `DELETE ON ${table}`, "OLD.coordinator_id"),
    ]),
    countWrites("roles_bound", "UPDATE OF thread_id ON roles", "json_extract(NEW.role, '$.coordinatorId')"),
  ].join(";\n"),

  `ALTER TABLE coordinators ADD COLUMN description TEXT`,
  `ALTER TABLE coordinators ADD COLUMN avatar TEXT NOT NULL DEFAULT '{"kind":"icon","icon":"Workflow"}'`,

  `ALTER TABLE coordinators ADD COLUMN awaiting_goal INTEGER NOT NULL DEFAULT 0`,

  `ALTER TABLE coordinators ADD COLUMN name TEXT`,

  `CREATE TABLE issue_decisions (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL,
     text TEXT NOT NULL, at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_decisions_of_issue ON issue_decisions (coordinator_id, issue_id)`,

  `ALTER TABLE coordinators ADD COLUMN issue_key TEXT`,

  `ALTER TABLE checks ADD COLUMN review TEXT NOT NULL DEFAULT '{"state":"none"}'`,

  `UPDATE checks SET verdict = json_set(verdict, '$.at', COALESCE(
       (SELECT min(e.at) FROM events e WHERE e.coordinator_id = checks.coordinator_id AND json_extract(e.event, '$.checkId') = checks.id), checks.at))
     WHERE json_extract(verdict, '$.state') IN ('returned', 'could-not-run')`,
  `UPDATE checks SET review = json_set(review, '$.at', COALESCE(
       (SELECT min(e.at) FROM events e WHERE e.coordinator_id = checks.coordinator_id AND json_extract(e.event, '$.checkId') = checks.id), checks.at))
     WHERE json_extract(review, '$.state') IN ('reported', 'missed')`,

  `CREATE INDEX events_of_issue ON events (coordinator_id, json_extract(event, '$.issueId')) WHERE json_extract(event, '$.issueId') IS NOT NULL`,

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
    countIssueWrites("decisions_issue_inserted", "INSERT ON decisions WHEN NEW.issue_id IS NOT NULL", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("decisions_issue_updated", "UPDATE ON decisions WHEN NEW.issue_id IS NOT NULL", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("events_issue_inserted", "INSERT ON events WHEN json_extract(NEW.event, '$.issueId') IS NOT NULL", "NEW.coordinator_id", "json_extract(NEW.event, '$.issueId')"),
    countIssueWrites(
      "roles_issue_bound",
      "UPDATE OF thread_id ON roles WHEN EXISTS (SELECT 1 FROM agents WHERE ticket = NEW.ticket)",
      "json_extract(NEW.role, '$.coordinatorId')",
      "(SELECT issue_id FROM agents WHERE ticket = NEW.ticket)",
    ),
  ].join(";\n"),

  `UPDATE checks SET verdict = json_set(verdict, '$.mustFixFails',
     json(CASE WHEN json_extract(verdict, '$.settlement.kind') IN ('pending', 'waiting-for-ci') THEN 'true' ELSE 'false' END))
   WHERE json_extract(verdict, '$.state') = 'returned'`,

  `CREATE TABLE issue_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX issue_log_of_issue ON issue_log (coordinator_id, issue_id)`,
  `CREATE INDEX issue_log_statuses ON issue_log (coordinator_id, issue_id, seq) WHERE json_extract(event, '$.kind') = 'status'`,
  `INSERT INTO issue_log (coordinator_id, issue_id, at, event)
     SELECT coordinator_id, id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), '{"kind":"log-began"}' FROM issues ORDER BY rowid`,
  [
    countIssueWrites("issue_log_issue_id_inserted", "INSERT ON issue_log", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("issue_log_issue_id_updated", "UPDATE ON issue_log", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("issue_log_issue_id_deleted", "DELETE ON issue_log", "OLD.coordinator_id", "OLD.issue_id"),
  ].join(";\n"),

  `CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, coordinator_id TEXT NOT NULL, issue_id TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL,
     reply_to INTEGER REFERENCES comments (id), at INTEGER NOT NULL,
     FOREIGN KEY (coordinator_id, issue_id) REFERENCES issues (coordinator_id, id))`,
  `CREATE INDEX comments_of_issue ON comments (coordinator_id, issue_id)`,
  [
    countIssueWrites("comments_issue_id_inserted", "INSERT ON comments", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("comments_issue_id_updated", "UPDATE ON comments", "NEW.coordinator_id", "NEW.issue_id"),
    countIssueWrites("comments_issue_id_deleted", "DELETE ON comments", "OLD.coordinator_id", "OLD.issue_id"),
  ].join(";\n"),

  `ALTER TABLE comments ADD COLUMN submission TEXT`,
  `CREATE UNIQUE INDEX comments_by_submission ON comments (coordinator_id, submission) WHERE submission IS NOT NULL`,

  `ALTER TABLE decisions ADD COLUMN cap INTEGER`,

  `ALTER TABLE events ADD COLUMN doorbell TEXT`,

  `ALTER TABLE checks ADD COLUMN follow_up_id TEXT`,

  `ALTER TABLE checks ADD COLUMN accepted_at INTEGER`,

  `UPDATE checks SET subject = json_set(subject, '$.branch',
       (SELECT a.branch FROM agents a WHERE a.coordinator_id = checks.coordinator_id AND a.id = json_extract(checks.subject, '$.agentId')))
     WHERE json_extract(subject, '$.kind') = 'handoff'`,

  `ALTER TABLE decisions ADD COLUMN recommended TEXT`,

  `CREATE TABLE attachment_files (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     name TEXT NOT NULL, type TEXT NOT NULL, bytes BLOB NOT NULL)`,

  `ALTER TABLE issues ADD COLUMN reviewer TEXT`,
  `ALTER TABLE checks ADD COLUMN reviewer TEXT`,

  `ALTER TABLE handoffs ADD COLUMN stands_through INTEGER`,
  `UPDATE handoffs SET stands_through = turn_seq
     WHERE rowid = (SELECT MAX(later.rowid) FROM handoffs later WHERE later.coordinator_id = handoffs.coordinator_id AND later.agent_id = handoffs.agent_id)`,

  `ALTER TABLE issues ADD COLUMN jira TEXT`,

  `ALTER TABLE decisions ADD COLUMN outcome TEXT`,
  `UPDATE decisions SET outcome = json_object('kind', 'answered', 'text', answer, 'source', json_object('kind', 'feed'), 'at', answered_at)
     WHERE answer IS NOT NULL`,
  `ALTER TABLE decisions DROP COLUMN answer`,
  `ALTER TABLE decisions DROP COLUMN answered_at`,

  `ALTER TABLE coordinators ADD COLUMN compact_at TEXT`,

  `ALTER TABLE coordinators ADD COLUMN after_compaction TEXT`,

  `ALTER TABLE coordinators ADD COLUMN show_empty_statuses INTEGER NOT NULL DEFAULT 0`,

  `UPDATE decisions SET options = (SELECT json_group_array(CASE type WHEN 'text' THEN json_object('label', value, 'details', NULL) ELSE json(value) END)
       FROM (SELECT type, value FROM json_each(decisions.options) ORDER BY key))`,
  `ALTER TABLE decisions ADD COLUMN context TEXT`,

  `ALTER TABLE coordinators ADD COLUMN chat_ticket TEXT REFERENCES roles (ticket)`,
  `CREATE UNIQUE INDEX coordinators_chat_ticket ON coordinators (chat_ticket)`,
  `CREATE TABLE chat_replies (coordinator_id TEXT NOT NULL REFERENCES coordinators (id), id TEXT PRIMARY KEY,
     chat_thread_id TEXT NOT NULL, work_thread_id TEXT NOT NULL, work_turn_seq INTEGER NOT NULL, anchor_seq INTEGER,
     at INTEGER NOT NULL, UNIQUE (work_thread_id, work_turn_seq))`,
  `ALTER TABLE chat_replies ADD COLUMN anchor_searched INTEGER NOT NULL DEFAULT 0`,
  `UPDATE chat_replies SET anchor_searched = 1 WHERE anchor_seq IS NOT NULL`,
  `ALTER TABLE coordinators ADD COLUMN chat_refusal TEXT`,
  `CREATE TABLE chat_notes (id TEXT PRIMARY KEY REFERENCES chat_replies (id), coordinator_id TEXT NOT NULL REFERENCES coordinators (id),
     summary TEXT NOT NULL, visual TEXT, details TEXT)`,
  `CREATE TABLE chat_notes_unbound (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id), summary TEXT NOT NULL, visual TEXT, details TEXT)`,
  `INSERT INTO chat_notes_unbound (id, coordinator_id, summary, visual, details) SELECT id, coordinator_id, summary, visual, details FROM chat_notes`,
  `DROP TABLE chat_notes`,
  `ALTER TABLE chat_notes_unbound RENAME TO chat_notes`,
  `ALTER TABLE decisions ADD COLUMN details TEXT`,
  `ALTER TABLE chat_notes ADD COLUMN urgency TEXT NOT NULL DEFAULT 'answer'`,
  `ALTER TABLE chat_notes ADD COLUMN at INTEGER`,
  `ALTER TABLE chat_notes ADD COLUMN posted_at INTEGER`,
  `ALTER TABLE chat_notes ADD COLUMN unread_summary TEXT`,
  `CREATE TABLE chat_notes_sum (id TEXT PRIMARY KEY, coordinator_id TEXT NOT NULL REFERENCES coordinators (id), summary TEXT NOT NULL, visual TEXT, details TEXT,
     urgency TEXT NOT NULL CHECK (urgency IN ('answer', 'news', 'now')), at INTEGER, posted_at INTEGER, unread_summary TEXT, about TEXT,
     CHECK ((urgency = 'answer') = (at IS NULL)),
     CHECK (urgency <> 'answer' OR (posted_at IS NULL AND unread_summary IS NULL AND about IS NULL)))`,
  `INSERT INTO chat_notes_sum (id, coordinator_id, summary, visual, details, urgency, at, posted_at, unread_summary)
     SELECT id, coordinator_id, summary, visual, details, urgency, at, posted_at, unread_summary FROM chat_notes`,
  `DROP TABLE chat_notes`,
  `ALTER TABLE chat_notes_sum RENAME TO chat_notes`,
  `ALTER TABLE coordinators ADD COLUMN start_choices TEXT`,

  `ALTER TABLE decisions ADD COLUMN chat_pointer INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE chat_notes ADD COLUMN decision_id INTEGER REFERENCES decisions (id)`,
  `CREATE UNIQUE INDEX chat_notes_of_decision ON chat_notes (decision_id) WHERE decision_id IS NOT NULL`,

  `ALTER TABLE chat_notes ADD COLUMN anchor_seq INTEGER`,
  `UPDATE chat_notes SET anchor_seq = (SELECT anchor_seq FROM chat_replies WHERE chat_replies.id = chat_notes.id)`,
  `ALTER TABLE chat_replies DROP COLUMN anchor_seq`,

  `ALTER TABLE chat_notes ADD COLUMN message_id TEXT`,
  `CREATE INDEX chat_notes_of_message ON chat_notes (message_id) WHERE message_id IS NOT NULL`,

  `ALTER TABLE coordinators ADD COLUMN caught_up TEXT`,
  `CREATE INDEX decisions_of_issue ON decisions (coordinator_id, issue_id) WHERE issue_id IS NOT NULL`,

  `ALTER TABLE decisions ADD COLUMN asked_by TEXT`,

  `ALTER TABLE handoffs ADD COLUMN changes TEXT`,
];

function countIssueWrites(name: string, on: string, manager: string, issue: string): string {
  return `CREATE TRIGGER ${name} AFTER ${on} BEGIN
     INSERT INTO issue_writes (coordinator_id, issue_id, writes) VALUES (${manager}, ${issue}, 1)
       ON CONFLICT (coordinator_id, issue_id) DO UPDATE SET writes = writes + 1;
   END`;
}

function countWrites(name: string, on: string, manager: string): string {
  return `CREATE TRIGGER ${name} AFTER ${on} BEGIN
     INSERT INTO fact_writes (coordinator_id, writes) VALUES (${manager}, 1) ON CONFLICT (coordinator_id) DO UPDATE SET writes = writes + 1;
   END`;
}
