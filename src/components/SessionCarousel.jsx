import React, { useEffect, useRef, useState } from 'react';
import { capitalize } from '../../shared/constants.js';
import PokemonSprite from './PokemonSprite.jsx';

const STATUS_COLORS = {
  idle: '#9E9E9E',
  active: '#4A90D9',
  working: '#4CAF50',
  waiting: '#F5C542',
  completed: '#2ECC71',
  exited: '#E53935',
};

const STATUS_LABELS = {
  idle: 'IDLE',
  active: 'ACTIVE',
  working: 'WORKING',
  waiting: 'WAITING',
  completed: 'DONE',
  exited: 'EXITED',
};

function starterColor(name) {
  const palette = [
    '#E53935', '#4A90D9', '#4CAF50', '#F5C542',
    '#AB47BC', '#FF7043', '#26A69A', '#EC407A',
  ];
  let hash = 0;
  for (let i = 0; i < (name || '').length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return palette[Math.abs(hash) % palette.length];
}

export default function SessionCarousel({
  project,
  sessions,
  summaries,
  onSelectSession,
  onCreateSession,
  onCustomCreateSession,
  onRenameSession,
  onDeleteSession,
  onForkSession,
  onShowOptions,
  onClose,
  onConfirm,
}) {
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');

  const onCreateSessionRef = useRef(onCreateSession);
  onCreateSessionRef.current = onCreateSession;
  const onSelectSessionRef = useRef(onSelectSession);
  onSelectSessionRef.current = onSelectSession;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const editingRef = useRef(editingId);
  editingRef.current = editingId;

  useEffect(() => {
    const handleKey = (e) => {
      if (editingRef.current) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        onCreateSessionRef.current?.();
        return;
      }
      if (e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < sessionsRef.current.length) {
          e.preventDefault();
          onSelectSessionRef.current?.(sessionsRef.current[idx].id);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  const commitRename = (sessionId) => {
    const trimmed = editDraft.trim();
    if (trimmed) {
      onRenameSession?.(sessionId, trimmed);
    }
    setEditingId(null);
    setEditDraft('');
  };

  return (
    <div style={styles.overlay}>
      {/* Header */}
      <div style={styles.header}>
        <div style={styles.headerInfo}>
          <div style={styles.projectName}>{project?.name || 'Project'}</div>
          <div style={styles.regionTag}>
            {project?.region ? `${project.region} REGION` : ''}
            {project?.path ? ` · ${project.path.replace(/^\/Users\/[^/]+/, '~')}` : ''}
          </div>
        </div>
        <button style={styles.optionsBtn} onClick={() => onShowOptions?.()} title="Table options">&#x22EF;</button>
        <button style={styles.closeBtn} onClick={() => onClose?.()} title="Back to main view (Esc)">&#x2190; BACK</button>
      </div>

      {/* Session list */}
      <div style={styles.listContainer}>
        {sessions.length === 0 && (
          <div style={styles.emptyState}>
            No Pokemon at this table yet. Press <kbd style={styles.kbd}>N</kbd> to spawn a Codex Pokemon.
          </div>
        )}

        {sessions.map((session, idx) => {
          const summary = summaries?.[session.id] || '';
          const status = session.status || 'idle';
          const color = STATUS_COLORS[status] || STATUS_COLORS.idle;
          const bg = starterColor(session.starter);
          const isWaiting = status === 'waiting';
          const isEditing = editingId === session.id;
          const speciesLabel = capitalize(session.starter || 'pokemon');

          return (
            <div
              key={session.id}
              style={{
                ...styles.row,
                ...(isWaiting ? { borderLeftColor: '#F5C542' } : {}),
              }}
              onClick={() => {
                if (!isEditing) onSelectSession?.(session.id);
              }}
            >
              {/* Number key */}
              <div style={styles.rowNum}>
                {idx < 9 ? (
                  <kbd style={styles.kbd}>{idx + 1}</kbd>
                ) : (
                  <span style={styles.rowNumBlank} />
                )}
              </div>

              {/* Starter sprite */}
              <div style={{ ...styles.starterDot, background: 'rgba(248, 248, 240, 0.12)', border: `2px solid ${bg}` }} title={speciesLabel}>
                <PokemonSprite starter={session.starter} scale={2} title={speciesLabel} />
              </div>

              {/* Info */}
              <div style={styles.rowInfo}>
                {isEditing ? (
                  <input
                    style={styles.renameInput}
                    value={editDraft}
                    autoFocus
                    onClick={e => e.stopPropagation()}
                    onChange={e => setEditDraft(e.target.value)}
                    onBlur={() => commitRename(session.id)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        commitRename(session.id);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingId(null);
                        setEditDraft('');
                      }
                    }}
                  />
                ) : (
                  <div style={styles.rowTitleLine}>
                    <span style={styles.rowName}>{session.name || speciesLabel}</span>
                    <span style={styles.speciesChip}>{speciesLabel}</span>
                    <span style={styles.cmdChip}>{session.baseCommand || session.command || 'codex'}</span>
                  </div>
                )}
                <div style={styles.rowSummary}>{summary || '\u2014'}</div>
              </div>

              {/* Status badge */}
              <div
                style={{
                  ...styles.statusBadge,
                  background: color,
                  animation: isWaiting ? 'session-pulse 1.5s ease-in-out infinite' : 'none',
                }}
              >
                {STATUS_LABELS[status] || status.toUpperCase()}
              </div>

              {/* Rename button */}
              <button
                style={styles.actionBtn}
                title="Rename Pokemon title"
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingId(session.id);
                  setEditDraft(session.name || speciesLabel);
                }}
              >
                ✎
              </button>

              {/* Fork button */}
              {onForkSession && (
                <button
                  style={styles.actionBtn}
                  title="Fork session into a new Pokemon"
                  onClick={(e) => {
                    e.stopPropagation();
                    onForkSession(session.id);
                  }}
                >
                  ⑂
                </button>
              )}

              {/* Dismiss button */}
              <button
                style={styles.dismissBtn}
                title={`Release ${session.name || speciesLabel}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const msg = `Release ${session.name || speciesLabel}? This can't be undone!`;
                  if (onConfirm) {
                    onConfirm(msg, () => onDeleteSession?.(session.id));
                  } else {
                    onDeleteSession?.(session.id);
                  }
                }}
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>

      {/* Footer with Quick Spawn + Custom Named Session */}
      <div style={styles.footer}>
        <button style={styles.newBtn} onClick={() => onCreateSession?.()}>
          <kbd style={styles.kbd}>N</kbd> QUICK SPAWN (CODEX)
        </button>
        {onCustomCreateSession && (
          <button style={styles.customBtn} onClick={() => onCustomCreateSession()}>
            + CUSTOM TITLE / CMD
          </button>
        )}
      </div>
    </div>
  );
}

const font = "'Press Start 2P', monospace";

const styles = {
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 900,
    background: 'rgba(24, 24, 32, 0.92)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: font,
    color: '#F8F8F0',
    userSelect: 'none',
    WebkitUserSelect: 'none',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 16px 10px',
    background: '#383838',
    borderBottom: '4px solid #282828',
    flexShrink: 0,
  },
  headerInfo: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    flex: 1,
    minWidth: 0,
  },
  projectName: {
    fontSize: '13px',
    fontFamily: font,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  regionTag: {
    fontSize: '8px',
    fontFamily: font,
    opacity: 0.65,
    letterSpacing: '1px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  optionsBtn: {
    background: 'none',
    border: '2px solid #F8F8F0',
    color: '#F8F8F0',
    fontFamily: font,
    fontSize: '14px',
    padding: '4px 10px',
    cursor: 'pointer',
    flexShrink: 0,
    marginLeft: '8px',
    lineHeight: 1,
  },
  closeBtn: {
    background: '#F8F8F0',
    border: '2px solid #F8F8F0',
    color: '#383838',
    fontFamily: font,
    fontSize: '11px',
    fontWeight: 'bold',
    padding: '8px 14px',
    cursor: 'pointer',
    flexShrink: 0,
    marginLeft: '12px',
    letterSpacing: '1px',
  },
  listContainer: {
    flex: 1,
    overflowY: 'auto',
    padding: '12px 16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  emptyState: {
    textAlign: 'center',
    fontSize: '10px',
    fontFamily: font,
    color: '#888',
    padding: '40px 20px',
    lineHeight: 2,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    padding: '10px 12px',
    background: 'rgba(248, 248, 240, 0.06)',
    border: '2px solid rgba(248, 248, 240, 0.12)',
    borderLeft: '4px solid rgba(248, 248, 240, 0.12)',
    borderRadius: '4px',
    cursor: 'pointer',
    transition: 'background 0.1s',
  },
  rowNum: {
    flexShrink: 0,
    width: '24px',
    textAlign: 'center',
  },
  rowNumBlank: {
    display: 'inline-block',
    width: '24px',
  },
  kbd: {
    fontFamily: font,
    fontSize: '8px',
    padding: '2px 5px',
    background: 'rgba(248, 248, 240, 0.15)',
    border: '1px solid rgba(248, 248, 240, 0.3)',
    borderRadius: '2px',
    color: '#F8F8F0',
  },
  starterDot: {
    flexShrink: 0,
    width: '32px',
    height: '32px',
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '7px',
    fontFamily: font,
    color: '#F8F8F0',
    textShadow: '1px 1px 0 rgba(0,0,0,0.35)',
    textTransform: 'capitalize',
  },
  rowInfo: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  rowTitleLine: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    minWidth: 0,
  },
  rowName: {
    fontSize: '10px',
    fontFamily: font,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  speciesChip: {
    fontSize: '7px',
    color: '#C0B8A0',
    border: '1px solid rgba(248, 248, 240, 0.22)',
    padding: '2px 5px',
    borderRadius: '2px',
    flexShrink: 0,
  },
  cmdChip: {
    fontSize: '6px',
    color: '#78C8F0',
    border: '1px solid rgba(120, 200, 240, 0.35)',
    padding: '2px 5px',
    borderRadius: '2px',
    flexShrink: 0,
    textTransform: 'uppercase',
  },
  renameInput: {
    fontFamily: font,
    fontSize: '9px',
    padding: '5px 8px',
    background: '#F8F8F0',
    color: '#282828',
    border: '2px solid #F5C542',
    outline: 'none',
    width: '100%',
    maxWidth: '340px',
  },
  rowSummary: {
    fontSize: '8px',
    fontFamily: font,
    color: '#999',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    lineHeight: 1.4,
  },
  statusBadge: {
    flexShrink: 0,
    fontSize: '7px',
    fontFamily: font,
    color: '#F8F8F0',
    padding: '3px 8px',
    borderRadius: '4px',
    letterSpacing: '0.5px',
  },
  actionBtn: {
    flexShrink: 0,
    background: 'none',
    border: '2px solid rgba(248, 248, 240, 0.3)',
    color: '#F8F8F0',
    fontFamily: font,
    fontSize: '11px',
    width: '26px',
    height: '26px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    borderRadius: '4px',
    padding: 0,
    opacity: 0.75,
  },
  dismissBtn: {
    flexShrink: 0,
    background: 'none',
    border: '2px solid rgba(229, 57, 53, 0.4)',
    color: '#E53935',
    fontFamily: font,
    fontSize: '9px',
    width: '26px',
    height: '26px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    borderRadius: '4px',
    padding: 0,
    opacity: 0.75,
  },
  footer: {
    padding: '12px 16px',
    borderTop: '4px solid #282828',
    background: '#383838',
    flexShrink: 0,
    display: 'flex',
    gap: '10px',
    justifyContent: 'center',
  },
  newBtn: {
    background: 'none',
    border: '2px dashed rgba(248, 248, 240, 0.5)',
    color: '#F8F8F0',
    fontFamily: font,
    fontSize: '9px',
    padding: '10px 18px',
    cursor: 'pointer',
    borderRadius: '4px',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flex: 1,
    justifyContent: 'center',
  },
  customBtn: {
    background: 'rgba(248, 248, 240, 0.1)',
    border: '2px solid rgba(248, 248, 240, 0.35)',
    color: '#F8F8F0',
    fontFamily: font,
    fontSize: '8px',
    padding: '10px 14px',
    cursor: 'pointer',
    borderRadius: '4px',
    flexShrink: 0,
  },
};
