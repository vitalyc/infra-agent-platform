const assert = require("node:assert/strict");
const path = require("node:path");
const {
  normalizeJobProgress,
  assessJobStale,
  describeApprovalWait,
  JOB_NO_BYTES_STALE_MS,
  JOB_NO_LOG_STALE_MS,
} = require(path.join(__dirname, "..", "src", "jobProgress"));

const NOW = Date.parse("2026-07-28T18:00:00.000Z");
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

// --- normalizeJobProgress -------------------------------------------------

{
  const p = normalizeJobProgress(
    {
      phase: "downloading",
      step_id: "step-1",
      step_index: 0,
      steps_total: 3,
      files_done: 2,
      files_total: 17,
      bytes_done: 500,
      bytes_total: 2000,
      current_file: "InjectoSetup.exe",
      rate_bytes_per_sec: 1024,
      eta_seconds: 42,
    },
    iso(0),
  );
  assert.equal(p.percent, 25, "percent derived from bytes");
  assert.equal(p.files_total, 17);
  assert.equal(p.step_index, 0, "step_index 0 must survive (not be treated as absent)");
  assert.equal(p.done, false);
  assert.equal(p.current_file, "InjectoSetup.exe");
}

{
  // Percent is derived server-side, never taken from the agent.
  const p = normalizeJobProgress({ bytes_done: 10, bytes_total: 20, percent: 99 }, iso(0));
  assert.equal(p.percent, 50, "agent-supplied percent must be ignored");
}

{
  const p = normalizeJobProgress({ bytes_done: 5, bytes_total: 0 }, iso(0));
  assert.equal(p.percent, null, "no division by zero");
}

{
  const p = normalizeJobProgress({ bytes_done: 3000, bytes_total: 1000 }, iso(0));
  assert.equal(p.percent, 100, "percent clamped at 100");
}

{
  const p = normalizeJobProgress({ bytes_done: -5, bytes_total: "abc", files_done: NaN }, iso(0));
  assert.equal(p.bytes_done, null, "negative rejected");
  assert.equal(p.bytes_total, null, "non-numeric rejected");
  assert.equal(p.files_done, null, "NaN rejected");
  assert.equal(p.phase, "downloading", "phase defaults");
}

{
  const p = normalizeJobProgress({ current_file: "x".repeat(500) }, iso(0));
  assert.equal(p.current_file.length, 200, "strings are bounded");
}

{
  const p = normalizeJobProgress(null, iso(0));
  assert.equal(p.bytes_done, null);
  assert.equal(p.done, false, "null payload does not crash");
}

// --- pid: surfaced in UI, and used to self-heal an orphaned job -----------

{
  const p = normalizeJobProgress({ phase: "running", pid: 4821 }, iso(0));
  assert.equal(p.pid, 4821);
}

{
  const p = normalizeJobProgress({ pid: -1 }, iso(0));
  assert.equal(p.pid, null, "negative pid rejected");
}

{
  const p = normalizeJobProgress({ pid: "not-a-pid" }, iso(0));
  assert.equal(p.pid, null, "non-numeric pid rejected");
}

{
  const p = normalizeJobProgress({}, iso(0));
  assert.equal(p.pid, null, "pid absent by default");
}

// --- assessJobStale: terminal and timeout --------------------------------

{
  const job = { status: "succeeded", created_at: iso(10 * 3600 * 1000) };
  assert.equal(assessJobStale(job, NOW).stale, false, "terminal jobs are never stale");
}

{
  const job = { status: "running", created_at: iso(3 * 3600 * 1000), timeout_seconds: 7200 };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, true);
  assert.equal(r.stale_reason, "exceeded_timeout");
}

// --- assessJobStale: byte-based detection --------------------------------

{
  // The regression that started all this: a big download is silent in the log but moving bytes.
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    last_log_at: iso(20 * 60 * 1000),
    timeout_seconds: 7200,
    progress: { at: iso(2000), bytes_done: 5_000_000_000, bytes_total: 9_000_000_000 },
  };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, false, "healthy slow transfer must NOT be flagged stale");
  assert.equal(r.stale_reason, null);
}

{
  // Bytes stopped moving: that is a real stall, regardless of log quietness.
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    last_log_at: iso(10 * 1000),
    timeout_seconds: 7200,
    progress: { at: iso(JOB_NO_BYTES_STALE_MS + 5000), bytes_done: 1, bytes_total: 100 },
  };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, true);
  assert.equal(r.stale_reason, "no_transfer_progress");
}

{
  // Progress marked done (job finishing up) must not be reported as stalled.
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    timeout_seconds: 7200,
    progress: { at: iso(30 * 60 * 1000), done: true, bytes_done: 100, bytes_total: 100 },
  };
  assert.equal(assessJobStale(job, NOW).stale, false, "completed transfer is not stale");
}

// --- assessJobStale: log fallback when no progress reported ---------------

{
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    last_log_at: iso(JOB_NO_LOG_STALE_MS + 1000),
    timeout_seconds: 7200,
  };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, true, "old agents without progress still fall back to log heuristic");
  assert.equal(r.stale_reason, "no_log_activity");
}

{
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    last_log_at: iso(5000),
    timeout_seconds: 7200,
  };
  assert.equal(assessJobStale(job, NOW).stale, false);
}

{
  // Malformed progress timestamp must not silently disable staleness detection.
  const job = {
    status: "running",
    created_at: iso(20 * 60 * 1000),
    last_log_at: iso(JOB_NO_LOG_STALE_MS + 1000),
    timeout_seconds: 7200,
    progress: { at: "not-a-date", bytes_done: 1 },
  };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, true, "unparseable progress.at falls back to log heuristic");
  assert.equal(r.stale_reason, "no_log_activity");
}

{
  // agent-ui wait: silent for minutes is normal; do not flag no_log or use the short run timeout.
  const job = {
    status: "awaiting_user",
    created_at: iso(5 * 60 * 1000),
    last_log_at: iso(5 * 60 * 1000),
    timeout_seconds: 300,
    policy: { user_approval_timeout_seconds: 600 },
  };
  assert.equal(assessJobStale(job, NOW).stale, false, "awaiting_user within approval window is not stale");
}

{
  const job = {
    status: "awaiting_user",
    created_at: iso(15 * 60 * 1000),
    timeout_seconds: 300,
    policy: { user_approval_timeout_seconds: 600 },
  };
  const r = assessJobStale(job, NOW);
  assert.equal(r.stale, true, "awaiting_user past approval window + grace is stale");
  assert.equal(r.stale_reason, "exceeded_timeout");
}

{
  const job = {
    status: "awaiting_user",
    created_at: iso(20 * 60 * 1000),
    updated_at: iso(20 * 60 * 1000),
    policy: { user_approval_timeout_seconds: 600, user_approval_auto_accept_on_timeout: true },
    state_events: [{ at: iso(90 * 1000), state: "awaiting_user", detail: { reason: "awaiting_agent_ui" } }],
  };
  const wait = describeApprovalWait(job, NOW);
  assert.ok(wait);
  assert.equal(wait.auto_accept, true);
  assert.equal(wait.timeout_seconds, 600);
  assert.equal(wait.elapsed, false);
  assert.equal(wait.remaining_seconds, 510, "clock starts at awaiting_user, not job create");
  assert.equal(assessJobStale(job, NOW).stale, false, "recent awaiting_user is not stale even if created_at is old");
}

{
  const job = {
    status: "awaiting_user",
    created_at: iso(90 * 1000),
    policy: { user_approval_timeout_seconds: 60, user_approval_auto_accept_on_timeout: false },
  };
  const wait = describeApprovalWait(job, NOW);
  assert.equal(wait.auto_accept, false);
  assert.equal(wait.elapsed, true);
  assert.equal(wait.remaining_seconds, 0);
}

{
  assert.equal(describeApprovalWait({ status: "running" }, NOW), null);
}

console.log("jobProgress.test.js: all assertions passed");
