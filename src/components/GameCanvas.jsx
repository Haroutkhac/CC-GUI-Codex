import React, { useRef, useEffect } from 'react';
import { GameEngine } from '../game/engine.js';

export default function GameCanvas({
  projects,
  sessions,
  focusRequest,
  onNPCInteract,
  onTableInteract,
  onDeleteTable,
  onDismissNPC,
  onCreateAtTable,
  inputPaused,
}) {
  const canvasRef = useRef(null);
  const engineRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (engineRef.current) {
      engineRef.current.destroy();
      engineRef.current = null;
    }

    const engine = new GameEngine(canvas);
    engineRef.current = engine;

    engine.onInteract = (sessionId) => onNPCInteract?.(sessionId);
    engine.onTableInteract = (projectId) => onTableInteract?.(projectId);
    engine.onDeleteTable = (projectId, name) => onDeleteTable?.(projectId, name);
    engine.onDismissNPC = (sessionId, name) => onDismissNPC?.(sessionId, name);
    engine.onCreateAtTable = (projectId) => onCreateAtTable?.(projectId);

    engine.start();

    const handleResize = () => engine.resize();
    window.addEventListener('resize', handleResize);

    return () => {
      engine.destroy();
      engineRef.current = null;
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.onInteract = (sessionId) => onNPCInteract?.(sessionId);
      engineRef.current.onTableInteract = (projectId) => onTableInteract?.(projectId);
      engineRef.current.onDeleteTable = (projectId, name) => onDeleteTable?.(projectId, name);
      engineRef.current.onDismissNPC = (sessionId, name) => onDismissNPC?.(sessionId, name);
      engineRef.current.onCreateAtTable = (projectId) => onCreateAtTable?.(projectId);
    }
  }, [onNPCInteract, onTableInteract, onDeleteTable, onDismissNPC, onCreateAtTable]);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.updateWorld(projects, sessions);
    }
  }, [projects, sessions]);

  useEffect(() => {
    if (focusRequest?.projectId && engineRef.current) {
      engineRef.current.walkToProject(focusRequest.projectId);
    }
  }, [focusRequest]);

  useEffect(() => {
    if (engineRef.current) {
      engineRef.current.inputPaused = !!inputPaused;
      if (inputPaused) {
        engineRef.current.keys = {};
        engineRef.current._clickTarget = null;
        engineRef.current.hoveredNPCId = null;
      }
    }
  }, [inputPaused]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        imageRendering: 'pixelated',
        cursor: 'pointer',
      }}
    />
  );
}
