import { useMemo, useState } from "react";
import { capitalize } from "../../shared/constants.js";
import AlertsSection from "./AlertsSection.jsx";
import PokemonSprite from "./PokemonSprite.jsx";

const PRIORITY_COLORS = {
  4: "#C04040",
  3: "#C08800",
  2: "#3060A0",
  1: "#40A048",
  0: "#808080",
};

const STATUS_DOT_COLORS = {
  idle: "#808080",
  active: "#3060A0",
  working: "#40A048",
  waiting: "#D8A020",
  completed: "#2ECC71",
  exited: "#C04040",
};

const HINT_LABELS = {
  "Y/n": "Y/N",
  approve: "APPROVE",
  input: "INPUT",
  error: "ERROR",
  review: "REVIEW",
  working: "WORKING",
  idle: "IDLE",
};

function timeAgo(ts) {
  if (!ts) return "";
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h`;
}

export default function ActivitySidebar({
  sessions,
  projects,
  notifications,
  orchestratorQueue,
  aiSummaries,
  onSelectSession,
  onSelectProject,
  onDismissNotification,
}) {
  const [collapsedProjects, setCollapsedProjects] = useState({});

  // Actionable queue items (priority >= 2: waiting, errors, completed/review)
  const queueItems = useMemo(() => {
    return (orchestratorQueue || [])
      .filter((item) => item.priority >= 2)
      .map((item) => {
        const session = sessions.find((s) => s.id === item.sessionId);
        if (!session) return null;
        const project = projects.find((p) => p.id === session.projectId);
        return { ...item, session, project };
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return (b.detectedAt || 0) - (a.detectedAt || 0);
      });
  }, [orchestratorQueue, sessions, projects]);

  const toggleProject = (projectId) => {
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  return (
    <div className="activity-sidebar">
      <div className="sidebar-header">
        <span className="sidebar-title">ACTIVITY</span>
      </div>

      <div className="sidebar-scroll">
        <AlertsSection
          notifications={notifications}
          onDismiss={onDismissNotification}
          onJump={onSelectSession}
        />

        <div className="sidebar-section">
          <div className="sidebar-section-title">ATTENTION QUEUE</div>
          {queueItems.length === 0 ? (
            <div className="sidebar-empty">All clear</div>
          ) : (
            queueItems.map((item) => {
              const summary = aiSummaries?.[item.sessionId];
              return (
                <button
                  key={item.sessionId}
                  className="sidebar-queue-item"
                  onClick={() => onSelectSession(item.sessionId)}
                >
                  <div
                    className={`sidebar-dot-sm ${item.priority >= 3 ? "blink" : ""}`}
                    style={{ background: PRIORITY_COLORS[item.priority] }}
                  />
                  <div className="sidebar-queue-info">
                    <div className="sidebar-queue-top">
                      <span className="sidebar-queue-name">
                        {item.session?.name || capitalize(item.session?.starter || "?")}
                      </span>
                      {item.project?.name && (
                        <span className="sidebar-queue-project">/ {item.project.name}</span>
                      )}
                      {item.detectedAt && (
                        <span className="sidebar-queue-time">{timeAgo(item.detectedAt)}</span>
                      )}
                    </div>
                    <div
                      className="sidebar-queue-reason"
                      style={{ color: PRIORITY_COLORS[item.priority] }}
                    >
                      {item.reason}
                    </div>
                    {summary?.summary && (
                      <div className="sidebar-queue-summary">{summary.summary}</div>
                    )}
                    <span
                      className="sidebar-queue-hint"
                      style={{
                        borderColor: PRIORITY_COLORS[item.priority],
                        color: PRIORITY_COLORS[item.priority],
                      }}
                    >
                      {summary?.action && summary.action !== "None"
                        ? summary.action
                        : (HINT_LABELS[item.actionHint] || "")}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="sidebar-divider" />

        <div className="sidebar-section">
          <div className="sidebar-section-title">POKEMON ROSTER ({sessions.length})</div>
          {projects.length === 0 ? (
            <div className="sidebar-empty">No tables yet</div>
          ) : (
            projects.map((project) => {
              const projSessions = sessions.filter((s) => s.projectId === project.id);
              const isCollapsed = !!collapsedProjects[project.id];
              return (
                <div key={project.id} className="sidebar-project">
                  <button
                    type="button"
                    className="sidebar-project-header"
                    onClick={() => {
                      toggleProject(project.id);
                      onSelectProject?.(project.id);
                    }}
                  >
                    <span className="sidebar-chevron">{isCollapsed ? "▸" : "▾"}</span>
                    <span className="sidebar-project-name">{project.name}</span>
                    <span
                      className="sidebar-project-badge"
                      style={{ background: projSessions.length > 0 ? "#3060A0" : "#9E9E9E" }}
                    >
                      {projSessions.length}
                    </span>
                  </button>
                  {!isCollapsed && (
                    <div className="sidebar-project-items">
                      {projSessions.length === 0 ? (
                        <div className="sidebar-empty">No Pokemon</div>
                      ) : (
                        projSessions.map((session) => {
                          const summary = aiSummaries?.[session.id];
                          const species = capitalize(session.starter || "pokemon");
                          const status = session.status || "idle";
                          const dotColor = STATUS_DOT_COLORS[status] || STATUS_DOT_COLORS.idle;
                          return (
                            <button
                              key={session.id}
                              type="button"
                              className="sidebar-queue-item"
                              onClick={() => onSelectSession(session.id)}
                            >
                              <PokemonSprite starter={session.starter} scale={1.5} title={species} />
                              <div
                                className={`sidebar-dot-sm ${status === "waiting" ? "blink" : ""}`}
                                style={{ background: dotColor, marginTop: 8 }}
                              />
                              <div className="sidebar-queue-info">
                                <div className="sidebar-queue-top">
                                  <span className="sidebar-queue-name">
                                    {session.name || species}
                                  </span>
                                  <span className="sidebar-roster-species">{species}</span>
                                </div>
                                {summary?.summary && (
                                  <div className="sidebar-queue-summary">{summary.summary}</div>
                                )}
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
