import React, { useState } from 'react';
import { capitalize } from '../../shared/constants.js';

export default function HUD({
  projects, sessions, connected, aiStatus, orchestratorQueue,
  activeProjectId, onSelectProject, onFocusProject,
  showGrid, onOpenGallery, onCreateProject, onSpawnSession,
}) {
  const activeCount = sessions.filter(s => s.status === 'active' || s.status === 'working').length;
  const waitingSessions = sessions.filter(s => s.status === 'waiting');
  const waitingCount = waitingSessions.length;
  const waitingNames = waitingSessions.map(s => s.name || capitalize(s.starter || 'unknown'));
  const urgentCount = (orchestratorQueue || []).filter(q => q.priority >= 3).length;
  const protectedSessions = sessions.filter(s => s.sessionType === 'protected_agent').length;
  const defaultCmd = (aiStatus?.defaultSessionCommand || 'codex').toUpperCase();
  const [showKeys, setShowKeys] = useState(false);

  return (
    <div className="pkmn-hud">
      <div className="pkmn-hud-left">
        <div className="pkmn-hud-title-row">
          <div className="pkmn-hud-title">CODEX GYM</div>
          <span className="pkmn-engine-badge">{defaultCmd}</span>
          {aiStatus?.safeMode && (
            <div className="pkmn-safe-banner">
              SAFE MODE
              {protectedSessions > 0 ? ` · ${protectedSessions} protected` : ''}
            </div>
          )}
        </div>
        <div className="pkmn-hud-stats">
          <span>{projects.length} Tables</span>
          <span className="pkmn-hud-sep">&bull;</span>
          <span>{sessions.length} Pokemon</span>
          {activeCount > 0 && (
            <>
              <span className="pkmn-hud-sep">&bull;</span>
              <span className="stat-active">{activeCount} Active</span>
            </>
          )}
          {waitingCount > 0 && (
            <>
              <span className="pkmn-hud-sep">&bull;</span>
              <span className="stat-waiting">{waitingNames.slice(0, 3).join(', ')} Waiting!</span>
            </>
          )}
          {urgentCount > 0 && (
            <>
              <span className="pkmn-hud-sep">&bull;</span>
              <span className="stat-waiting">{urgentCount} urgent</span>
            </>
          )}
        </div>
        {projects.length > 0 && (
          <div className="pkmn-hud-projects">
            {projects.map(p => {
              const count = sessions.filter(s => s.projectId === p.id).length;
              return (
                <button
                  key={p.id}
                  className={`pkmn-hud-project ${p.id === activeProjectId ? 'active' : ''}`}
                  onClick={() => {
                    onSelectProject?.(p.id);
                    onFocusProject?.(p.id);
                  }}
                  title={`${p.name} (${count} Pokemon) — click to select`}
                >
                  {p.name}
                  <span className="pkmn-hud-project-count">{count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="pkmn-hud-right">
        <span className={`pkmn-hud-status ${connected ? 'online' : 'offline'}`}>
          {connected ? 'ONLINE' : 'OFFLINE'}
        </span>
        <div className="pkmn-hud-btns">
          {projects.length > 0 && (
            <button className="pkmn-hud-btn" onClick={onSpawnSession} title="Spawn a new Codex Pokemon on active table">
              + POKEMON <kbd className="hud-kbd">S</kbd>
            </button>
          )}
          <button className="pkmn-hud-btn" onClick={onOpenGallery}>
            {showGrid ? 'MAP' : 'GALLERY'}
          </button>
          <button className="pkmn-hud-btn" onClick={onCreateProject}>
            + TABLE <kbd className="hud-kbd">N</kbd>
          </button>
          <button
            className="pkmn-hud-btn key-hint-btn"
            onClick={() => setShowKeys(v => !v)}
            title="Keyboard shortcuts"
          >
            ?
          </button>
        </div>
        {showKeys && (
          <div className="key-hints">
            <div className="key-hint"><kbd>WASD</kbd> Walk around gym</div>
            <div className="key-hint"><kbd>ENTER</kbd> Open Pokemon / Table</div>
            <div className="key-hint"><kbd>SPACE</kbd> Open nearby Table</div>
            <div className="key-hint"><kbd>C / S</kbd> Spawn Pokemon</div>
            <div className="key-hint"><kbd>X</kbd> Release / Delete</div>
            <div className="key-hint"><kbd>N</kbd> New Table (Project)</div>
            <div className="key-hint"><kbd>1-9</kbd> Jump to urgent queue</div>
            <div className="key-hint"><kbd>ESC</kbd> Close / Back</div>
          </div>
        )}
      </div>
    </div>
  );
}
