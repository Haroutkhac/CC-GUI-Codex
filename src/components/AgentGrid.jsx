import { useMemo, useState } from "react";
import { capitalize } from "../../shared/constants.js";
import PokemonSprite from "./PokemonSprite.jsx";

const PRIORITY_COLORS = {
  4: "#C04040",
  3: "#C08800",
  2: "#3060A0",
  1: "#40A048",
  0: "#808080",
};

const STATUS_COLORS = {
  idle: "#808080",
  active: "#3060A0",
  working: "#40A048",
  waiting: "#C08800",
  completed: "#2ECC71",
  exited: "#C04040",
};

const GRANULAR_LABELS = {
  thinking: "thinking",
  tool_running: "running tool",
  responding: "responding",
  compacting: "compacting",
  api_retry: "retrying",
  working: "working",
  error: "error",
  waiting: "waiting for input",
  idle: "idle",
  active: "active",
  completed: "done",
  exited: "exited",
};

function getGranularLabel(session) {
  const gs = session.granularState;
  const detail = session.stateDetail;
  if (!gs) return session.status;
  if (gs === "tool_running" && detail?.toolName) return detail.toolName;
  if (gs === "api_retry" && detail?.retryAttempt) return `retry ${detail.retryAttempt}/${detail.retryMax || "?"}`;
  if (gs === "error" && detail?.errorType) return detail.errorType.replace(/_/g, " ");
  return GRANULAR_LABELS[gs] || session.status;
}

const STATE_RANK = { waiting: 0, error: 0, completed: 1, working: 2, active: 2, idle: 3, exited: 4 };

export default function AgentGrid({
  project, sessions, orchestratorQueue, aiSummaries, aiBranches, aiDiffs,
  aiConflicts, prStatuses, onSelectSession, onCreateSession, onCustomCreateSession,
  onRenameSession, onForkSession, onDeleteSession, onCreatePR,
}) {
  const cards = useMemo(() => {
    const queueById = new Map((orchestratorQueue || []).map((q) => [q.sessionId, q]));
    const conflictMap = {};
    const overlapMap = {};
    if (project) {
      const c = aiConflicts?.[project.id];
      for (const mc of (c?.mergeConflicts || [])) {
        (conflictMap[mc.sessionA] ||= []).push({ with: mc.sessionB, files: mc.conflicts });
        (conflictMap[mc.sessionB] ||= []).push({ with: mc.sessionA, files: mc.conflicts });
      }
      for (const ov of (c?.overlaps || [])) {
        for (const sid of ov.sessionIds) (overlapMap[sid] ||= []).push(ov.file);
      }
    }
    return sessions.map((s) => {
      const q = queueById.get(s.id);
      return {
        session: s,
        priority: q?.priority ?? 0,
        reason: q?.reason,
        actionHint: q?.actionHint,
        detectedAt: q?.detectedAt,
        summary: aiSummaries?.[s.id],
        branch: aiBranches?.[s.id],
        diff: aiDiffs?.[s.id],
        prStatus: prStatuses?.[s.id],
        conflicts: conflictMap[s.id],
        overlaps: overlapMap[s.id],
      };
    }).sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      const ra = STATE_RANK[a.session.status] ?? 5;
      const rb = STATE_RANK[b.session.status] ?? 5;
      if (ra !== rb) return ra - rb;
      const ta = a.detectedAt || a.session.lastStateChange || 0;
      const tb = b.detectedAt || b.session.lastStateChange || 0;
      if (tb !== ta) return tb - ta;
      return (a.session.name || "").localeCompare(b.session.name || "");
    });
  }, [sessions, orchestratorQueue, aiSummaries, aiBranches, aiDiffs, aiConflicts, prStatuses, project]);

  if (!project) {
    return (
      <div className="agent-grid-empty">
        <div className="agent-grid-empty-title">NO TABLE SELECTED</div>
        <div className="agent-grid-empty-hint">Add or select a project table in the top-left to view its Pokemon.</div>
      </div>
    );
  }

  return (
    <div className="agent-grid-wrap">
      <div className="agent-grid-toolbar">
        <div>
          <span className="agent-grid-project-title">{project.name}</span>
          <span className="agent-grid-project-sub">{project.region} Region &bull; {sessions.length} Pokemon</span>
        </div>
        <div className="agent-grid-toolbar-btns">
          <button className="pkmn-hud-btn" onClick={() => onCreateSession?.(project.id)}>
            + QUICK SPAWN
          </button>
          {onCustomCreateSession && (
            <button className="pkmn-hud-btn" onClick={() => onCustomCreateSession(project)}>
              + NAMED POKEMON
            </button>
          )}
        </div>
      </div>

      {cards.length === 0 ? (
        <div className="agent-grid-empty">
          <div className="agent-grid-empty-title">{project.name?.toUpperCase() || "TABLE"}</div>
          <div className="agent-grid-empty-hint">No Pokemon at this table yet — click + QUICK SPAWN or press S</div>
        </div>
      ) : (
        <div className="agent-grid">
          {cards.map((c) => (
            <AgentCard
              key={c.session.id}
              card={c}
              sessions={sessions}
              onSelect={() => onSelectSession(c.session.id)}
              onRename={onRenameSession ? (nextName) => onRenameSession(c.session.id, nextName) : null}
              onFork={onForkSession ? () => onForkSession(c.session.id) : null}
              onDelete={onDeleteSession ? () => onDeleteSession(c.session.id, c.session.name || capitalize(c.session.starter)) : null}
              onCreatePR={onCreatePR}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AgentCard({ card, sessions, onSelect, onRename, onFork, onDelete, onCreatePR }) {
  const { session, priority, reason, summary, branch, diff, prStatus, conflicts, overlaps } = card;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(session.name || "");

  const statusColor = STATUS_COLORS[session.status] || "#808080";
  const priorityColor = PRIORITY_COLORS[priority];
  const starterName = session.starter ? capitalize(session.starter) : "???";
  const titleText = session.name || starterName;
  const stateLabel = getGranularLabel(session);
  const isWaiting = session.status === "waiting";
  const isHighPriority = priority >= 3;

  const hasBranch = branch && branch.commitCount > 0;
  const hasFiles = diff?.changedFiles?.length > 0;
  const hasConflicts = conflicts && conflicts.length > 0;
  const hasOverlaps = overlaps && overlaps.length > 0;
  const prDone = prStatus?.status === "created";
  const prBusy = prStatus?.status && !["created", "error"].includes(prStatus.status);
  const prError = prStatus?.status === "error";

  const commitRename = () => {
    const trimmed = draft.trim();
    if (trimmed && trimmed !== session.name) {
      onRename?.(trimmed);
    }
    setEditing(false);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`agent-card ${isHighPriority ? "high-priority" : ""} ${isWaiting ? "urgent" : ""} ${hasConflicts ? "conflict" : ""}`}
      onClick={() => { if (!editing) onSelect(); }}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      style={{ borderLeftColor: priorityColor }}
    >
      <div className="agent-card-header">
        <PokemonSprite starter={session.starter} scale={2} title={starterName} />
        <span className={`agent-card-dot ${isHighPriority ? "blink" : ""}`} style={{ background: priorityColor }} />
        {editing ? (
          <input
            className="agent-card-rename-input"
            value={draft}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                commitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
              }
            }}
          />
        ) : (
          <span className="agent-card-name" title={titleText}>{titleText}</span>
        )}
        <span className="agent-card-session">{starterName}</span>
        <span className="agent-card-badge">{(session.baseCommand || session.command || "codex").toUpperCase()}</span>
      </div>

      <div className="agent-card-state" style={{ color: statusColor }}>
        <span className="agent-card-state-dot" style={{ background: statusColor }} />
        {stateLabel}
      </div>

      {reason && (
        <div className="agent-card-reason" style={{ color: priorityColor }}>
          {reason}
        </div>
      )}

      {summary?.summary && (
        <div className="agent-card-summary">{summary.summary}</div>
      )}

      {(hasBranch || hasFiles || hasOverlaps || hasConflicts) && (
        <div className="agent-card-git">
          {hasBranch && <span>{branch.commitCount}c</span>}
          {hasFiles && <span>{diff.changedFiles.length}f</span>}
          {hasOverlaps && !hasConflicts && (
            <span className="agent-card-overlap">overlap</span>
          )}
          {hasConflicts && (
            <span className="agent-card-conflict">
              CONFLICT w/ {conflicts.map((c) => {
                const o = sessions.find((s) => s.id === c.with);
                return o?.name || (o?.starter ? capitalize(o.starter) : "?");
              }).join(", ")}
            </span>
          )}
        </div>
      )}

      <div className="agent-card-actions">
        {(hasBranch || prDone || prBusy || prError) && (
          <div className="agent-card-pr">
            {prDone && (
              <span className="agent-card-pr-done" onClick={(e) => { e.stopPropagation(); window.open(prStatus.prUrl, "_blank"); }}>
                PR ✓
              </span>
            )}
            {prBusy && <span className="agent-card-pr-busy">{prStatus.status.toUpperCase()}</span>}
            {prError && <span className="agent-card-pr-error" title={prStatus.error}>PR FAIL</span>}
            {!prDone && !prBusy && hasBranch && session.branch && (
              <span
                className="agent-card-pr-create"
                onClick={(e) => { e.stopPropagation(); onCreatePR?.(session.id); }}
              >
                CREATE PR
              </span>
            )}
          </div>
        )}
        <div className="agent-card-mini-btns">
          {onRename && (
            <button
              type="button"
              className="agent-card-mini-btn"
              title="Rename Pokemon title"
              onClick={(e) => {
                e.stopPropagation();
                setDraft(titleText);
                setEditing(true);
              }}
            >
              ✎
            </button>
          )}
          {onFork && (
            <button
              type="button"
              className="agent-card-mini-btn"
              title="Fork session"
              onClick={(e) => { e.stopPropagation(); onFork(); }}
            >
              FORK
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              className="agent-card-mini-btn danger"
              title="Release Pokemon"
              onClick={(e) => { e.stopPropagation(); onDelete(); }}
            >
              ✕
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
