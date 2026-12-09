// Every example of GitLab's spec/lib/gitlab/quick_actions/extractor_spec.rb, as the text the spec
// hands the extractor and whether it expects a command or substitution extracted from it.
// Copied from gitlab.com/gitlab-org/gitlab at v17.9.0-ee (f5041566b342c2f30a8d63b8117272c454e18410)
// and master (94aaeb69cca46ca9b394cc40bcc2f15723ebc4a4, 2026-12-09). The two files differ only
// within lines (a spelling fix, `{}` blocks written `{ nil }`), so every example sits on the same
// line at both; `source` names it at each. A Ruby `%(…)` or `"…"` literal becomes the same
// JavaScript string; a heredoc's source line is its opening `<<~`.
// The spec's `definitions`: reopen, open, close, assign, label, power, noop_command (a noop), and
// the substitutions substitution and shrug.

export type ExtractorSpecExample = {
  /** The spec's words for it: its describe, context and it. */
  name: string;
  /** The line of extractor_spec.rb that holds its text, at each ref. */
  source: { "v17.9.0-ee": number; master: number };
  text: string;
  /** Whether the spec expects a command or substitution extracted from `text`. */
  extracts: boolean;
};

const at = (line: number) => ({ "v17.9.0-ee": line, master: line });

export const extractorSpecExamples: ExtractorSpecExample[] = [
  { name: "command with no argument at the start of content", source: at(58), text: "/reopen\nworld", extracts: true },
  { name: "command with no argument in the middle of content", source: at(65), text: "hello\n/reopen\nworld", extracts: true },
  { name: "command with no argument in the middle of a line does not extract command", source: at(72), text: "hello\nworld /reopen", extracts: false },
  { name: "command with no argument at the end of content", source: at(82), text: "hello\n/reopen", extracts: true },
  { name: "command with a single argument at the start of content", source: at(91), text: "/assign @joe\nworld", extracts: true },
  { name: "command with a single argument at the start of content allows slash in command arguments", source: at(96), text: "/assign @joe / @jane\nworld", extracts: true },
  { name: "command with a single argument in the middle of content", source: at(106), text: "hello\n/assign @joe\nworld", extracts: true },
  { name: "command with a single argument in the middle of a line does not extract command", source: at(113), text: "hello\nworld /assign @joe", extracts: false },
  { name: "command with a single argument at the end of content", source: at(123), text: "hello\n/assign @joe", extracts: true },
  { name: "command with a single argument when argument is not separated with a space does not extract command", source: at(130), text: "hello\n/assign@joe\nworld", extracts: false },
  { name: "command with multiple arguments at the start of content", source: at(142), text: '/label ~foo ~"bar baz" label\nworld', extracts: true },
  { name: "command with multiple arguments in the middle of content", source: at(149), text: 'hello\n/label ~foo ~"bar baz" label\nworld', extracts: true },
  { name: "command with multiple arguments in the middle of a line does not extract command", source: at(156), text: 'hello\nworld /label ~foo ~"bar baz" label', extracts: false },
  { name: "command with multiple arguments at the end of content", source: at(166), text: 'hello\n/label ~foo ~"bar baz" label', extracts: true },
  { name: "command with multiple arguments when argument is not separated with a space does not extract command", source: at(173), text: 'hello\n/label~foo ~"bar baz" label\nworld', extracts: false },
  { name: "command with keep_actions at the start of content", source: at(187), text: "/assign @joe\nworld", extracts: true },
  { name: "command with keep_actions in the middle of content", source: at(194), text: "hello\n/assign @joe\nworld", extracts: true },
  { name: "command with keep_actions at the end of content", source: at(201), text: "hello\n/assign @joe", extracts: true },
  { name: "extracts command with multiple arguments and various prefixes", source: at(208), text: 'hello\n/power @user.name %9.10 ~"bar baz.2"\nworld', extracts: true },
  { name: "extracts command case insensitive", source: at(216), text: 'hello\n/PoWer @user.name %9.10 ~"bar baz.2"\nworld', extracts: true },
  { name: "does not extract noop commands", source: at(224), text: "hello\nworld\n/reopen\n/noop_command", extracts: true },
  { name: "extracts and performs substitution commands", source: at(232), text: "hello\nworld\n/reopen\n/substitution", extracts: true },
  { name: "extracts and performs substitution commands (shrug)", source: at(240), text: "hello\nworld\n/reopen\n/shrug this is great?", extracts: true },
  { name: "extracts and performs multiple substitution commands", source: at(248), text: "hello\nworld\n/reopen\n/shrug this is great?\n/shrug", extracts: true },
  { name: "does not extract substitution command in inline code", source: at(256), text: "hello\nworld\n/reopen\n`/tableflip this is great`?", extracts: true },
  { name: "extracts and performs substitution commands case insensitive", source: at(264), text: "hello\nworld\n/reOpen\n/sHRuG this is great?", extracts: true },
  { name: "extracts and performs substitution commands with comments", source: at(272), text: "hello\nworld\n/reopen\n/substitution wow this is a thing.", extracts: true },
  { name: "extracts and performs substitution commands with keep_actions", source: at(281), text: "hello\nworld\n/reopen\n/substitution wow this is a thing.", extracts: true },
  { name: "extracts multiple commands", source: at(289), text: 'hello\n/power @user.name %9.10 ~"bar baz.2" label\nworld\n/reopen', extracts: true },
  { name: "extracts command when between HTML comment and HTML tags", source: at(297), text: "<!-- this is a comment -->\n\n/label ~bug\n\n<p>\n</p>", extracts: true },
  { name: "does not alter original content if no command is found", source: at(313), text: "Fixes #123", extracts: false },
  { name: "does not get confused if command comes before an inline code", source: at(321), text: "/reopen\n`some inline code`\n/label ~a\n`more inline code`", extracts: true },
  { name: "does not get confused if command comes before a code block", source: at(329), text: "/reopen\n```\nsome blockcode\n```\n/label ~a\n```\nmore blockcode\n```", extracts: true },
  { name: "does not extract commands inside block HTML tags", source: at(338), text: "Hello\r\n<div>\r\nText\r\n/close\r\n/assign @user\r\n</div>\r\n\r\nWorld", extracts: false },
  { name: "does not extract commands inside raw HTML with sourcepos", source: at(339), text: '<p data-sourcepos="0:1-2:10">\r\n/close\r\n</p>', extracts: false },
  { name: "does not extract commands inside inline html on separated rows", source: at(340), text: "Text\r\n<b>\r\n/close\r\n</b>", extracts: false },
  { name: "does not extract commands inside HTML comments", source: at(341), text: "<!--\n/assign @user\n-->", extracts: false },
  { name: "does not extract commands inside blockquotes", source: at(342), text: "> Text\r\n/reopen", extracts: false },
  { name: "does not extract commands inside multiline blockquotes", source: at(343), text: "Hello\r\n\r\n>>>\r\nText\r\n/close\r\n/assign @user\r\n>>>\r\n\r\nWorld", extracts: false },
  { name: "does not extract commands inside code blocks", source: at(344), text: "Hello\r\n```\r\nText\r\n/close\r\n/assign @user\r\n```\r\n\r\nWorld", extracts: false },
  { name: "does not extract commands inside inline code on separated rows", source: at(345), text: "Hello `Text\r\n/close\r\n/assign @user\r\n`\r\n\r\nWorld", extracts: false },
  { name: "limits to passed commands when they are passed", source: at(360), text: "Hello, we should only extract the commands passed\n/reopen\n/label hello world\n/power", extracts: true },
  { name: "fails fast for strings with many newlines", source: at(379), text: "`" + "\n".repeat(100_000), extracts: false },
  { name: "#redact_commands encloses quick actions with code span markdown (label)", source: at(389), text: "hello\n/label ~label1 ~label2\nworld", extracts: true },
  { name: "#redact_commands encloses quick actions with code span markdown (open, label)", source: at(390), text: "hello\n/open\n/label ~label1\nworld", extracts: true },
  { name: "#redact_commands encloses quick actions with code span markdown (reopen)", source: at(391), text: "hello\n/reopen\nworld", extracts: true },
  { name: "#redact_commands encloses quick actions with code span markdown (reopen first)", source: at(392), text: "/reopen\nworld", extracts: true },
  { name: "#redact_commands encloses quick actions with code span markdown (open last)", source: at(393), text: "hello\n/open", extracts: true },
  { name: "#redact_commands encloses quick actions with code span markdown (HTML comment)", source: at(394), text: "<!--\n/assign @user\n-->", extracts: false },
];
