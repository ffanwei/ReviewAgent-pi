# Output contract

Everything here is derived from `review-pi` 0.6.x. If the CLI and this file
disagree, the CLI output wins.

## stdout — one JSON document

`review-pi review` writes exactly one JSON document to stdout. Diagnostics,
progress, parameter echo, and warnings go to stderr.

```json
{
  "ok": true,
  "caseId": "change-001",
  "runId": "20261031_101500_000",
  "truncated": false,
  "rounds": 5,
  "toolCalls": 23,
  "findings": [ "...Finding objects..." ],
  "auditPath": "C:\\Users\\me\\.PiAgent\\tasks\\change-001\\audit\\20261031_101500_000.json"
}
```

| Key | Meaning |
|---|---|
| `ok` | The review completed. `false` should not appear with exit 0 |
| `caseId` | Derived from the diff filename (extension removed) |
| `runId` | First model-request timestamp, also the audit filename stem |
| `truncated` | `true` = honest truncation by round/tool budget; findings are incomplete |
| `rounds` | Six-phase loop rounds used |
| `toolCalls` | Review-tool calls used |
| `findings` | The full finding list (same objects as `reviews_all.json`) |
| `auditPath` | Absolute path to the audit JSON |

Cost and token usage are **not** in stdout; read `run.json` / the audit
document if needed.

## Finding object

```json
{
  "id": "F001",
  "severity": "P1",
  "category": "安全",
  "file": "src/main/java/.../Foo.java",
  "line": 42,
  "title": "用户可控输入直接拼进查询串",
  "description": "……",
  "evidence": [
    "Foo.java:42 query = \"...\" + userInput;",
    "review.find_references \"userInput\" → ..."
  ],
  "rule": "GEN-SQL-001",
  "confidence": 0.86,
  "tips": {
    "review": "……[缺陷类型] …… 影响评估：……",
    "suggestion": "[重构思路] …… 代码示例：```...```",
    "subcategory": "SQL 注入"
  }
}
```

- `severity`: exactly `P0` `P1` `P2` `P3`.
- `category`: one of `可维护` `安全` `可靠性` `可测试性` `性能` `可移植` `可读性`.
- `file` / `line`: repository-relative POSIX path and 1-based line in the
  post-change file.
- `evidence`: concrete symbols, line numbers, or code excerpts. A finding
  without evidence is rejected by the review's evidence gate.
- `confidence`: 0–1. It is a confidence signal, not a severity.
- `tips`: Chinese-native narrative produced with the candidate (not a second
  model call). It is optional in storage but normalized before delivery.

**Language**: natural-language fields are Chinese by design (ADR-0090).
Structured fields (`id`, `severity`, `file`, `line`, `rule`, code excerpts)
stay English/verbatim. Translate for the user if needed; do not rewrite the
stored artifacts.

## Opinion files: `reviews_submit.json` / `reviews_eval.json`

Two task-level files under `<tasks-dir>/<taskId>/runs/` describe what was
submitted (ADR-0152):

| File | Meaning |
|---|---|
| `reviews_submit.json` | **Actual per-file delivery result** (object envelope). Empty-tip files are kept as coverage records. Each file entry carries `shard` (MR), `group` / `attempt` (repo), `ok` / `reason`. `excluded[]` explains findings not delivered (`below-confidence`, `below-severity`, `out-of-shard`, `code-unreadable`). |
| `reviews_eval.json` | Evaluation view = **local filter** (genericReview + confidence + severity). Tips keep 12 keys + optional `skillName` / `ruleSkillName`; `code` may be `""` when the source line is unreadable. Not a projection of `reviews_submit.json`. Always written; `[]` when empty. |
| `reviews_tips_zh.json` | Temporary alias of `reviews_eval.json`, removed after one minor. |

`reviews_submit.json` shape:

```json
{
  "schemaVersion": 1,
  "mode": "mr",
  "taskId": "change-001",
  "runId": "20261031_101500_000",
  "reviewsAllPath": "reviews_all.json",
  "transport": { "kind": "mcp", "enabled": true },
  "filters": { "confidenceMin": 0.5, "severityMin": "P3", "genericReview": true },
  "files": [
    {
      "filePath": "src/a.ts",
      "shard": 1,
      "reviewTips": [ "...12-key tip..." ],
      "ok": true,
      "reason": null
    }
  ],
  "summary": { "files": 1, "tips": 1, "filesFailed": 0 },
  "excluded": []
}
```

When MCP reporting is off, the file is still written with
`transport: { "kind": "none" }` and per-file `ok: false` /
`reason: "mcp-disabled"` — it records the intended submission set.

## `reviews_eval.json` (formerly `reviews_tips_zh.json`)

Top-level shape is a plain array of file groups:

```json
[
  {
    "filePath": "src/a.ts",
    "reviewTips": [
      {
        "id": "F001",
        "code": "line 42 source text",
        "review": "……",
        "suggestion": "……",
        "category": "安全",
        "subcategory": "SQL 注入",
        "severity": "Major",
        "level": "Major",
        "ruleId": "1852",
        "lineNum": 42,
        "source": "rule-reviewer",
        "confidence": "High"
      }
    ]
  }
]
```

- `severity` mapping: `P0→Fatal`, `P1→Major`, `P2→Minor`, `P3→Suggestion`.
- `source` is `rule-reviewer` for findings whose id starts with `RULE-CHECK@`,
  otherwise a model-source label.
- `ruleId` is reported only for rule-skill findings whose `rule` carries a
  `规则ID：<number>` marker (the number is extracted); frontmatter ids
  (`GEN-SQL-001`), skill names and free-form labels yield an empty `ruleId`
  here and `null` in MCP.
- Optional `skillName` / `ruleSkillName` carry skill attribution (ADR-0144).
- `code` is the source line at `file:line`. When it cannot be read (file absent
  from the snapshot, line out of range), eval keeps the tip with `code: ""`;
  the same finding is not delivered over MCP and appears in
  `reviews_submit.json.excluded[]` as `code-unreadable`.
- Filters (`limits.confidence.min`, `limits.severity.min`) affect the submit
  set and eval view **only**; stdout / `reviews_all.json` stay complete.
- Evaluation baseline is the **local filtered view** (genericReview +
  confidence + severity), not the MCP delivery set. This keeps environment
  gaps (missing snapshot files, out-of-range lines) from looking like missing
  findings.

## Artifacts

Given `--tasks-dir <root>` and `--taskId <id>`:

```text
<root>/<id>/
├── runs/
│   ├── run.json                 # RunRecord (usage, timing)
│   ├── reviews_all.json         # { generatedAt, runId, caseId, model, findings, ... }
│   ├── reviews_submit.json      # actual per-file delivery result
│   ├── reviews_eval.json        # local-filtered evaluation view (always written)
│   ├── reviews_tips_zh.json     # temporary alias of reviews_eval.json
│   ├── session-*.json           # transcripts (main + rule-skill sessions)
│   ├── request-timeline.jsonl   # per-request timing (diagnostics)
│   └── review-pi.log
└── audit/<runId>.json           # audit + effective config snapshot
```

The process cwd also receives `review-result.json` (the same content as
`reviews_eval.json`) and a hidden `.review-pi-session.json` index on success.
Run the CLI from a scratch directory if you do not want those in a repo.

Sharded reviews put per-shard artifacts under
`runs/shards/sNN/run-<entryTs>/` and `audit/shards/sNN/run-<entryTs>/`; the top
level holds the merged findings and run record. Shard directories carry no
opinion copies — `reviews_all.json` findings carry a `shard` origin instead.

Repo reviews use the same two-tree shape with `groups/` as the unit kind:

```text
<root>/<id>/
├── runs/
│   ├── run.json                 # task record: groups[] index + merged findings
│   ├── reviews_all.json         # pre-filter full set; each finding carries group / attempt
│   ├── reviews_submit.json      # per-file delivery (group / attempt / ok / reason)
│   ├── reviews_eval.json
│   ├── opencode-trace/
│   └── groups/g001-<slug>/attempt-<NN>/
│       ├── run.json             # group run record (resume; not an opinion source)
│       ├── session-*.json
│       ├── request-timeline.jsonl
│       └── review-pi.log
└── audit/
    ├── <aggRunId>.json          # aggregate audit: groups[] index
    └── groups/g001-<slug>/attempt-<NN>/<runId>.json
```

Group directories never hold `reviews_all.json`. `review-pi export --taskId`
reads `run.json.groups[]`; older repo tasks without a task-level `run.json`
fall back to `job.json` plus the group `run.json`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Review completed, including `truncated: true`; `smoke` passed; `config`/`export` succeeded |
| `1` | Usage error, config error, missing key/model, input read failure, network/model failure, artifact write failure, strict rule-skill load failure, smoke probe failure |

MCP reporting is a side channel: its failures never change the exit code.

## What the CLI does not do

- It does not apply the diff to `--repo`; the snapshot must already be on the
  side you want tool reads to see.
- It does not edit the repository, apply fixes, commit, or push.
- It does not auto-discover rule packs.
- It does not translate Chinese findings to another language.
