import {
  drawPlayer, drawPokemonWithStatus, drawTable, drawFloorTile, drawWallTile,
  drawBookshelf, drawPlant, drawRug, drawLabel, drawPokemonName, measurePokemonName,
  drawDoormat, drawSign,
} from './sprites.js';

const TILE = 16;
const STEP_DURATION = 150; // ms to move one tile

const FLOOR = 0;
const WALL_TOP = 1;
const WALL_BOT = 2;
const TABLE = 3;
const BOOKSHELF = 4;
const PLANT = 5;
const RUG = 6;
const DOORMAT = 7;
const SIGN = 8;

// Simple string hash for deterministic random placement
function _hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

// Persist player position across engine recreation (HMR, StrictMode remount)
let _savedPlayerPos = null;

export class GameEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 3;
    this.tileSize = TILE * this.scale;

    // Player - grid-snapped; restore saved position if available
    const startX = _savedPlayerPos?.tileX ?? 8;
    const startY = _savedPlayerPos?.tileY ?? 10;
    const startDir = _savedPlayerPos?.direction ?? 'down';
    this.player = {
      tileX: startX, tileY: startY,
      pixelX: startX, pixelY: startY,
      targetX: startX, targetY: startY,
      direction: startDir,
      frame: 0,
      moving: false,
      moveStart: 0,
    };

    this.keys = {};
    this.keyBuffer = null; // buffered direction for responsive controls

    // World
    this.projects = [];
    this.sessions = [];
    this.tablePositions = [];
    this.npcPositions = [];

    // Map
    this.mapWidth = 20;
    this.mapHeight = 18;
    this.map = this.generateBaseMap();

    // Camera
    this.camera = { x: 0, y: 0 };

    // Interaction
    this.nearbyNPC = null;
    this.nearbyTable = null;
    this.hoveredNPCId = null;
    this.npcLabelBoxes = [];
    this.onInteract = null;
    this.onTableInteract = null;
    this.onDeleteTable = null;
    this.onDismissNPC = null;
    this.onCreateAtTable = null;

    // Pause input when overlays are open
    this.inputPaused = false;

    // Animation
    this.lastTime = performance.now();
    this.running = true;
    this.loop = this.loop.bind(this);

    this.setupInput();
  }

  generateBaseMap() {
    const w = this.mapWidth;
    const h = this.mapHeight;
    const map = [];

    for (let y = 0; y < h; y++) {
      const row = [];
      for (let x = 0; x < w; x++) {
        if (y <= 1) {
          row.push(WALL_TOP);
        } else if (y === 2) {
          row.push(WALL_BOT);
        } else if (x === 0 || x === w - 1) {
          row.push(WALL_BOT);
        } else if (y === h - 1) {
          if (x === Math.floor(w / 2) - 1 || x === Math.floor(w / 2)) {
            row.push(DOORMAT);
          } else {
            row.push(WALL_BOT);
          }
        } else {
          row.push(FLOOR);
        }
      }
      map.push(row);
    }

    // Decorations
    map[2][2] = BOOKSHELF;
    map[2][3] = BOOKSHELF;
    map[2][w - 3] = BOOKSHELF;
    map[2][w - 4] = BOOKSHELF;
    map[2][Math.floor(w / 2)] = SIGN;

    map[3][1] = PLANT;
    map[3][w - 2] = PLANT;
    map[h - 2][1] = PLANT;
    map[h - 2][w - 2] = PLANT;

    return map;
  }

  updateWorld(projects, sessions) {
    this.projects = projects || [];
    this.sessions = sessions || [];
    this.tablePositions = [];
    this.npcPositions = [];
    this._labelWidths = {};

    // Reset map
    this.map = this.generateBaseMap();

    const tablesPerRow = 3;
    const tableSpacingX = 7;
    const tableSpacingY = 7;
    const startX = 3;
    const startY = 5;

    const numProjects = this.projects.length;
    const rowsNeeded = Math.ceil(numProjects / tablesPerRow);
    const neededHeight = startY + rowsNeeded * tableSpacingY + 4;
    const neededWidth = startX + tablesPerRow * tableSpacingX + 3;

    if (neededHeight > this.mapHeight || neededWidth > this.mapWidth) {
      this.mapWidth = Math.max(this.mapWidth, neededWidth);
      this.mapHeight = Math.max(this.mapHeight, neededHeight);
      this.map = this.generateBaseMap();
    }

    this.projects.forEach((project, idx) => {
      const col = idx % tablesPerRow;
      const row = Math.floor(idx / tablesPerRow);
      const tx = startX + col * tableSpacingX;
      const ty = startY + row * tableSpacingY;

      if (ty < this.mapHeight - 1 && tx < this.mapWidth - 1) {
        this.map[ty][tx] = TABLE;
        this.tablePositions.push({
          projectId: project.id,
          x: tx, y: ty,
          name: project.name,
          region: project.region || 'Kanto',
          pathMissing: !!project.pathMissing,
        });

        // Rug around table
        const rugTiles = [];
        for (let dy = -1; dy <= 2; dy++) {
          for (let dx = -1; dx <= 2; dx++) {
            const ry = ty + dy;
            const rx = tx + dx;
            if (ry >= 3 && ry < this.mapHeight - 1 && rx >= 1 && rx < this.mapWidth - 1) {
              if (this.map[ry][rx] === FLOOR) {
                this.map[ry][rx] = RUG;
              }
              // Collect rug tiles that aren't the table itself
              if (!(rx === tx && ry === ty)) {
                rugTiles.push({ x: rx, y: ry });
              }
            }
          }
        }

        // Only use perimeter rug tiles (reachable from outside the rug)
        const rugSet = new Set(rugTiles.map(t => `${t.x},${t.y}`));
        rugSet.add(`${tx},${ty}`); // include table so interior detection works
        const perimeterTiles = rugTiles.filter(t => {
          for (const [ox, oy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
            const nx = t.x + ox, ny = t.y + oy;
            if (!rugSet.has(`${nx},${ny}`)) return true;
          }
          return false;
        });

        // Place project's Pokemon randomly on perimeter rug tiles
        const projectSessions = this.sessions.filter(s => s.projectId === project.id);
        const taken = new Set();
        // Reserve the player's current tile so NPCs never land on it
        const p = this.player;
        taken.add(`${p.tileX},${p.tileY}`);
        for (const session of projectSessions) {
          if (perimeterTiles.length === 0) break;
          const h = _hash(session.id);
          let i = h % perimeterTiles.length;
          let attempts = 0;
          while (taken.has(`${perimeterTiles[i].x},${perimeterTiles[i].y}`) && attempts < perimeterTiles.length) {
            i = (i + 1) % perimeterTiles.length;
            attempts++;
          }
          if (attempts < perimeterTiles.length) {
            const pos = perimeterTiles[i];
            taken.add(`${pos.x},${pos.y}`);
            const labelSide = pos.y >= ty ? 'below' : 'above';
            this.npcPositions.push({
              sessionId: session.id,
              x: pos.x, y: pos.y,
              starter: session.starter || 'bulbasaur',
              status: session.status || 'idle',
              name: session.name,
              labelSide,
            });
          }
        }
      }
    });

    // Nudge player out if they ended up inside a table or NPC after world update
    if (!this.isWalkable(this.player.tileX, this.player.tileY)) {
      const p = this.player;
      // Try adjacent tiles, then fall back to default spawn
      const nudges = [{dx:0,dy:1},{dx:1,dy:0},{dx:0,dy:-1},{dx:-1,dy:0}];
      let found = false;
      for (const {dx, dy} of nudges) {
        if (this.isWalkable(p.tileX + dx, p.tileY + dy)) {
          p.tileX += dx; p.tileY += dy;
          p.pixelX = p.tileX; p.pixelY = p.tileY;
          p.targetX = p.tileX; p.targetY = p.tileY;
          found = true;
          break;
        }
      }
      if (!found) {
        p.tileX = 8; p.tileY = 10;
        p.pixelX = 8; p.pixelY = 10;
        p.targetX = 8; p.targetY = 10;
      }
      p.moving = false;
    }
  }

  setupInput() {
    const isTyping = () => {
      const el = document.activeElement;
      return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    };

    const handleKeyDown = (e) => {
      // Don't capture keys when typing in form inputs or when overlays are open
      if (isTyping() || this.inputPaused) return;

      if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','w','a','s','d','W','A','S','D'].includes(e.key)) {
        e.preventDefault();
      }
      this.keys[e.key] = true;

      // Interaction keys
      // Enter/Z: NPC priority, fallback to table
      if (e.key === 'Enter' || e.key === 'z') {
        e.preventDefault();
        if (this.nearbyNPC) {
          this.onInteract?.(this.nearbyNPC.sessionId);
        } else if (this.nearbyTable) {
          this.onTableInteract?.(this.nearbyTable.projectId);
        }
      }
      // Space: table priority (so you can open the table even when surrounded by NPCs)
      if (e.key === ' ') {
        e.preventDefault();
        if (this.nearbyTable) {
          this.onTableInteract?.(this.nearbyTable.projectId);
        } else if (this.nearbyNPC) {
          this.onInteract?.(this.nearbyNPC.sessionId);
        }
      }

      // Dismiss key
      if (e.key === 'x' || e.key === 'X') {
        if (this.nearbyNPC) {
          e.preventDefault();
          this.onDismissNPC?.(this.nearbyNPC.sessionId, this.nearbyNPC.name);
        } else if (this.nearbyTable) {
          e.preventDefault();
          this.onDeleteTable?.(this.nearbyTable.projectId, this.nearbyTable.name);
        }
      }

      // Create Pokemon at nearby table
      if (e.key === 'c' || e.key === 'C') {
        if (this.nearbyTable) {
          e.preventDefault();
          this.onCreateAtTable?.(this.nearbyTable.projectId);
        }
      }
    };

    const handleKeyUp = (e) => {
      if (isTyping()) return;
      this.keys[e.key] = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    const hitTestNPC = (worldPxX, worldPxY, worldTileX, worldTileY) => {
      // Check rendered title nameplate bounding boxes first (easy click target)
      for (let i = this.npcLabelBoxes.length - 1; i >= 0; i--) {
        const b = this.npcLabelBoxes[i];
        if (worldPxX >= b.x && worldPxX <= b.x + b.w && worldPxY >= b.y && worldPxY <= b.y + b.h) {
          return this.npcPositions.find(n => n.sessionId === b.sessionId) || null;
        }
      }
      // Check sprite tile bounds (tight 0.68 radius around tile center so neighboring sprites never steal clicks)
      let closest = null;
      let bestDist = Infinity;
      for (const npc of this.npcPositions) {
        const dx = worldTileX - (npc.x + 0.5);
        const dy = worldTileY - (npc.y + 0.5);
        if (Math.abs(dx) <= 0.68 && Math.abs(dy) <= 0.68) {
          const d = dx * dx + dy * dy;
          if (d < bestDist) {
            bestDist = d;
            closest = npc;
          }
        }
      }
      return closest;
    };

    // Click/tap interactions
    const handlePointer = (e) => {
      if (this.inputPaused) return;
      const rect = this.canvas.getBoundingClientRect();
      const px = (e.clientX ?? e.touches?.[0]?.clientX) - rect.left;
      const py = (e.clientY ?? e.touches?.[0]?.clientY) - rect.top;
      if (px === undefined || Number.isNaN(px)) return;

      const worldPxX = px + this.camera.x;
      const worldPxY = py + this.camera.y;
      const worldX = worldPxX / this.tileSize;
      const worldY = worldPxY / this.tileSize;

      // Check NPC / title nameplate click
      const clickedNPC = hitTestNPC(worldPxX, worldPxY, worldX, worldY);
      if (clickedNPC) {
        this.onInteract?.(clickedNPC.sessionId);
        return;
      }

      // Check table click (including its center nameplate)
      for (const table of this.tablePositions) {
        if (Math.abs(worldX - (table.x + 0.5)) <= 0.85 && Math.abs(worldY - (table.y + 0.5)) <= 0.85) {
          this.onTableInteract?.(table.projectId);
          return;
        }
      }

      // Click-to-move: walk toward clicked tile
      this._clickTarget = { x: Math.floor(worldX), y: Math.floor(worldY) };
    };

    const handleMouseMove = (e) => {
      if (this.inputPaused) {
        this.hoveredNPCId = null;
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const worldPxX = px + this.camera.x;
      const worldPxY = py + this.camera.y;
      const worldX = worldPxX / this.tileSize;
      const worldY = worldPxY / this.tileSize;
      const hovered = hitTestNPC(worldPxX, worldPxY, worldX, worldY);
      this.hoveredNPCId = hovered ? hovered.sessionId : null;
    };

    const handleMouseLeave = () => {
      this.hoveredNPCId = null;
    };

    this.canvas.addEventListener('click', handlePointer);
    this.canvas.addEventListener('mousemove', handleMouseMove);
    this.canvas.addEventListener('mouseleave', handleMouseLeave);
    const handleTouch = (e) => { e.preventDefault(); handlePointer(e); };
    this.canvas.addEventListener('touchstart', handleTouch, { passive: false });

    this._cleanup = () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      this.canvas.removeEventListener('click', handlePointer);
      this.canvas.removeEventListener('mousemove', handleMouseMove);
      this.canvas.removeEventListener('mouseleave', handleMouseLeave);
      this.canvas.removeEventListener('touchstart', handleTouch);
    };
  }

  getDirection() {
    if (this.keys['ArrowUp'] || this.keys['w'] || this.keys['W']) return 'up';
    if (this.keys['ArrowDown'] || this.keys['s'] || this.keys['S']) return 'down';
    if (this.keys['ArrowLeft'] || this.keys['a'] || this.keys['A']) return 'left';
    if (this.keys['ArrowRight'] || this.keys['d'] || this.keys['D']) return 'right';
    return null;
  }

  isWalkable(x, y) {
    if (x < 1 || x >= this.mapWidth - 1 || y < 3 || y >= this.mapHeight - 1) return false;
    const tile = this.map[y]?.[x];
    if (tile === WALL_TOP || tile === WALL_BOT || tile === TABLE || tile === BOOKSHELF || tile === PLANT) return false;
    for (const npc of this.npcPositions) {
      if (npc.x === x && npc.y === y) return false;
    }
    return true;
  }

  update(now) {
    const p = this.player;

    if (p.moving) {
      // Animate movement
      const elapsed = now - p.moveStart;
      const t = Math.min(1, elapsed / STEP_DURATION);

      p.pixelX = p.tileX + (p.targetX - p.tileX) * t;
      p.pixelY = p.tileY + (p.targetY - p.tileY) * t;

      if (t >= 1) {
        // Arrived
        p.tileX = p.targetX;
        p.tileY = p.targetY;
        p.pixelX = p.tileX;
        p.pixelY = p.tileY;
        p.moving = false;
        p.frame = 0;
      } else {
        // Walk animation
        p.frame = Math.floor(t * 4) % 2 === 0 ? 1 : 2;
      }
    }

    if (!p.moving) {
      let dir = this.getDirection();

      // Arrow key input cancels click-to-move
      if (dir && this._clickTarget) this._clickTarget = null;

      // Click-to-move
      if (!dir && this._clickTarget) {
        const dx = this._clickTarget.x - p.tileX;
        const dy = this._clickTarget.y - p.tileY;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
          this._clickTarget = null;
        } else if (Math.abs(dx) >= Math.abs(dy)) {
          dir = dx > 0 ? 'right' : 'left';
        } else {
          dir = dy > 0 ? 'down' : 'up';
        }
      }

      if (dir) {
        p.direction = dir;
        let nx = p.tileX, ny = p.tileY;
        if (dir === 'up') ny--;
        else if (dir === 'down') ny++;
        else if (dir === 'left') nx--;
        else if (dir === 'right') nx++;

        if (this.isWalkable(nx, ny)) {
          p.targetX = nx;
          p.targetY = ny;
          p.moving = true;
          p.moveStart = now;
          p.frame = 1;
        } else {
          // Can't walk - clear click target if hitting wall
          if (this._clickTarget) this._clickTarget = null;
        }
      }
    }

    // Detect nearby entities
    this.nearbyNPC = null;
    this.nearbyTable = null;

    const facingX = p.tileX + (p.direction === 'left' ? -1 : p.direction === 'right' ? 1 : 0);
    const facingY = p.tileY + (p.direction === 'up' ? -1 : p.direction === 'down' ? 1 : 0);

    // Facing NPC takes priority; fallback to first adjacent NPC
    for (const npc of this.npcPositions) {
      if (npc.x === facingX && npc.y === facingY) {
        this.nearbyNPC = npc;
        break;
      }
      // First adjacent NPC found is the fallback (don't overwrite)
      if (!this.nearbyNPC && Math.abs(npc.x - p.tileX) + Math.abs(npc.y - p.tileY) <= 1) {
        this.nearbyNPC = npc;
      }
    }

    for (const table of this.tablePositions) {
      if (table.x === facingX && table.y === facingY) {
        this.nearbyTable = table;
        break;
      }
      // Detect tables within the rug area (4x4: dx -1..+2, dy -1..+2)
      // so the tooltip shows everywhere on the rug, not just close tiles
      if (!this.nearbyTable && Math.abs(table.x - p.tileX) <= 2 && Math.abs(table.y - p.tileY) <= 2) {
        this.nearbyTable = table;
      }
    }

    // Camera - snap to player, smooth follow (center in visible map area left of sidebar)
    const sidebarReserve = this.canvas.width > 900 ? 320 : 0;
    const viewW = Math.max(320, this.canvas.width - sidebarReserve);
    const viewH = this.canvas.height;
    const targetCamX = p.pixelX * this.tileSize - viewW / 2 + this.tileSize / 2;
    const targetCamY = p.pixelY * this.tileSize - viewH / 2 + this.tileSize / 2;

    this.camera.x += (targetCamX - this.camera.x) * 0.15;
    this.camera.y += (targetCamY - this.camera.y) * 0.15;

    const worldW = this.mapWidth * this.tileSize;
    const worldH = this.mapHeight * this.tileSize;
    this.camera.x = worldW > viewW
      ? Math.max(0, Math.min(worldW - viewW, this.camera.x))
      : Math.round((worldW - viewW) / 2);
    this.camera.y = worldH > viewH
      ? Math.max(0, Math.min(worldH - viewH, this.camera.y))
      : Math.round((worldH - viewH) / 2);
  }

  render() {
    const { ctx, canvas, camera, tileSize } = this;
    const s = this.scale;

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#1a1a2e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(-Math.round(camera.x), -Math.round(camera.y));

    // Visible tile range
    const startCol = Math.max(0, Math.floor(camera.x / tileSize) - 1);
    const endCol = Math.min(this.mapWidth, Math.ceil((camera.x + canvas.width) / tileSize) + 1);
    const startRow = Math.max(0, Math.floor(camera.y / tileSize) - 1);
    const endRow = Math.min(this.mapHeight, Math.ceil((camera.y + canvas.height) / tileSize) + 1);

    // Draw tiles
    for (let y = startRow; y < endRow; y++) {
      for (let x = startCol; x < endCol; x++) {
        const tile = this.map[y]?.[x];
        const px = x * tileSize;
        const py = y * tileSize;

        switch (tile) {
          case FLOOR: drawFloorTile(ctx, px, py, s, (x + y) % 2); break;
          case WALL_TOP: drawWallTile(ctx, px, py, s, true); break;
          case WALL_BOT: drawWallTile(ctx, px, py, s, false); break;
          case TABLE:
            drawFloorTile(ctx, px, py, s, 0);
            drawTable(ctx, px, py, s);
            break;
          case BOOKSHELF:
            drawWallTile(ctx, px, py, s, false);
            drawBookshelf(ctx, px, py, s);
            break;
          case PLANT: drawPlant(ctx, px, py, s); break;
          case RUG: drawRug(ctx, px, py, s); break;
          case DOORMAT: drawDoormat(ctx, px, py, s); break;
          case SIGN:
            drawWallTile(ctx, px, py, s, false);
            drawSign(ctx, px, py, s);
            break;
        }
      }
    }

    // Collect all entities for Y-sort rendering
    const entities = [];

    // NPCs
    for (const npc of this.npcPositions) {
      entities.push({ type: 'npc', y: npc.y, data: npc });
    }

    // Player
    entities.push({
      type: 'player',
      y: this.player.pixelY,
      data: this.player,
    });

    // Sort by Y for proper overlap
    entities.sort((a, b) => a.y - b.y);

    for (const entity of entities) {
      if (entity.type === 'npc') {
        const npc = entity.data;
        const px = npc.x * tileSize;
        const py = npc.y * tileSize;
        drawPokemonWithStatus(ctx, px, py, npc.starter, npc.status, s, npc.sessionId);
      } else if (entity.type === 'player') {
        const p = entity.data;
        drawPlayer(ctx, p.pixelX * tileSize, p.pixelY * tileSize, p.direction, p.frame, s);
      }
    }

    // Project name labels on tables
    const tableBoxes = [];
    if (this.tablePositions.length > 0) {
      const fontSize = 3 * s;
      const pad = 2 * s;
      const lh = fontSize + pad * 2;
      ctx.save();
      ctx.font = `${fontSize}px "Press Start 2P", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const table of this.tablePositions) {
        const label = table.name || 'Project';
        if (!this._labelWidths) this._labelWidths = {};
        if (this._labelWidths[label] === undefined) {
          this._labelWidths[label] = ctx.measureText(label).width;
        }
        const lw = this._labelWidths[label] + pad * 2;
        const px = table.x * tileSize;
        const py = table.y * tileSize;
        const cx = px + tileSize / 2;
        const cy = py + tileSize / 2;
        const rx = Math.round(cx - lw / 2);
        const ry = Math.round(cy - lh / 2);
        tableBoxes.push({ x: rx, y: ry, w: Math.round(lw), h: Math.round(lh) });
        ctx.fillStyle = table.pathMissing ? 'rgba(192, 64, 64, 0.92)' : 'rgba(40, 40, 48, 0.9)';
        ctx.fillRect(rx, ry, Math.round(lw), Math.round(lh));
        ctx.strokeStyle = '#F8F8F0';
        ctx.lineWidth = 1;
        ctx.strokeRect(rx + 0.5, ry + 0.5, Math.round(lw) - 1, Math.round(lh) - 1);
        ctx.fillStyle = '#F8F8F0';
        ctx.fillText(label, cx, cy + 0.5);
      }
      ctx.restore();

      // Pulsing "!" badge for tables whose project path is missing
      const badgeTables = this.tablePositions.filter(t => t.pathMissing);
      if (badgeTables.length > 0) {
        const pulse = 0.6 + 0.4 * Math.abs(Math.sin(Date.now() / 300));
        ctx.save();
        for (const table of badgeTables) {
          const px = table.x * tileSize;
          const py = table.y * tileSize;
          const bx = px + tileSize * 0.85;
          const by = py - tileSize * 0.3;
          const r = tileSize * 0.45;
          ctx.fillStyle = `rgba(192, 64, 64, ${pulse})`;
          ctx.beginPath();
          ctx.arc(bx, by, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#383838';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = '#F8F8F0';
          ctx.font = `bold ${Math.round(tileSize * 0.55)}px "Press Start 2P", monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('!', bx, by + 1);
        }
        ctx.restore();
      }
    }

    // Pokémon title nameplates on every Pokémon (drawn last in world space with exact 2D overlap avoidance)
    this.npcLabelBoxes = [];
    if (this.npcPositions.length > 0) {
      const spriteObstacles = this.npcPositions.map((n) => ({
        sessionId: n.sessionId,
        x: n.x * tileSize + 2 * s,
        y: n.y * tileSize + 2 * s,
        w: tileSize - 4 * s,
        h: tileSize - 2 * s,
      }));
      const placedBoxes = [...tableBoxes];

      const intersectArea = (a, b, pad = 3) => {
        const ox = Math.min(a.x + a.w + pad, b.x + b.w + pad) - Math.max(a.x - pad, b.x - pad);
        const oy = Math.min(a.y + a.h + pad, b.y + b.h + pad) - Math.max(a.y - pad, b.y - pad);
        return ox > 0 && oy > 0 ? ox * oy : 0;
      };

      // Render non-highlighted first, then hovered/nearby last so the focused Pokémon nameplate sits cleanly on top
      const orderedNPCs = [...this.npcPositions].sort((a, b) => {
        const aFocus = (a.sessionId === this.hoveredNPCId || a.sessionId === this.nearbyNPC?.sessionId) ? 1 : 0;
        const bFocus = (b.sessionId === this.hoveredNPCId || b.sessionId === this.nearbyNPC?.sessionId) ? 1 : 0;
        if (aFocus !== bFocus) return aFocus - bFocus;
        if (a.y !== b.y) return a.y - b.y;
        return a.x - b.x;
      });

      for (const npc of orderedNPCs) {
        const cx = npc.x * tileSize + tileSize / 2;
        const highlighted = npc.sessionId === this.hoveredNPCId || npc.sessionId === this.nearbyNPC?.sessionId;
        const { w, h } = measurePokemonName(ctx, npc.name, npc.starter, s, { highlighted });

        const aboveY = npc.y * tileSize - h - Math.round(2 * s);
        const belowY = (npc.y + 1) * tileSize + Math.round(1.5 * s);
        const primaryY = npc.labelSide === "above" ? aboveY : belowY;
        const secondaryY = npc.labelSide === "above" ? belowY : aboveY;
        const stepY = h + Math.round(2 * s);
        const shiftX = Math.round(w * 0.48);

        const candidates = [
          { cx, y: primaryY, penalty: 0 },
          { cx: cx - shiftX, y: primaryY, penalty: 18 },
          { cx: cx + shiftX, y: primaryY, penalty: 18 },
          { cx, y: secondaryY, penalty: 30 },
          { cx, y: npc.labelSide === "above" ? primaryY - stepY : primaryY + stepY, penalty: 38 },
          { cx: cx - shiftX, y: npc.labelSide === "above" ? primaryY - stepY : primaryY + stepY, penalty: 50 },
          { cx: cx + shiftX, y: npc.labelSide === "above" ? primaryY - stepY : primaryY + stepY, penalty: 50 },
          { cx: cx - shiftX, y: secondaryY, penalty: 55 },
          { cx: cx + shiftX, y: secondaryY, penalty: 55 },
        ];

        let best = candidates[0];
        let bestScore = Infinity;
        const worldMaxX = this.mapWidth * tileSize - 4;
        const worldMaxY = this.mapHeight * tileSize - 4;

        for (const cand of candidates) {
          const clampedCx = Math.max(w / 2 + 4, Math.min(worldMaxX - w / 2, cand.cx));
          const clampedY = Math.max(4, Math.min(worldMaxY - h, cand.y));
          const rect = { x: Math.round(clampedCx - w / 2), y: Math.round(clampedY), w, h };

          let overlapPenalty = 0;
          for (const b of placedBoxes) {
            overlapPenalty += intersectArea(rect, b, 3) * 10;
          }
          for (const sp of spriteObstacles) {
            if (sp.sessionId === npc.sessionId) continue;
            overlapPenalty += intersectArea(rect, sp, 1) * 4;
          }

          const score = overlapPenalty + cand.penalty;
          if (score < bestScore) {
            bestScore = score;
            best = { cx: clampedCx, y: clampedY };
            if (score === 0) break;
          }
        }

        const anchorY = best.y < npc.y * tileSize + tileSize / 2
          ? npc.y * tileSize + 2 * s
          : (npc.y + 1) * tileSize - 2 * s;

        const box = drawPokemonName(
          ctx,
          best.cx,
          best.y,
          npc.name,
          npc.starter,
          npc.status,
          s,
          { highlighted, anchorX: cx, anchorY },
        );
        placedBoxes.push(box);
        this.npcLabelBoxes.push({ ...box, sessionId: npc.sessionId });
      }
    }

    ctx.restore();

    // Interaction prompt (Pokemon-style bottom bar)
    if (this.nearbyNPC && this.nearbyTable) {
      this.drawPromptBox(`ENTER talk (${this.nearbyNPC.name || this.nearbyNPC.starter})  |  SPACE table  |  C spawn  |  X release`);
    } else if (this.nearbyNPC) {
      this.drawPromptBox(`ENTER talk  |  X release  —  ${this.nearbyNPC.name || this.nearbyNPC.starter}`);
    } else if (this.nearbyTable) {
      this.drawPromptBox(`ENTER / SPACE open  |  C spawn  —  ${this.nearbyTable.name}`);
    }
  }

  drawPromptBox(text) {
    const { ctx, canvas } = this;
    ctx.imageSmoothingEnabled = true;

    const sidebarReserve = canvas.width > 900 ? 320 : 0;
    const availW = Math.max(280, canvas.width - sidebarReserve);
    const padding = 12;
    const fontSize = availW < 520 ? 8 : 10;
    const boxH = fontSize + padding * 2;
    const boxW = availW - 32;
    const x = 16;
    const y = canvas.height - boxH - 16;

    // Pokemon-style white box with dark border
    ctx.fillStyle = '#F8F8F0';
    ctx.fillRect(x, y, boxW, boxH);

    // Dark border (3px)
    ctx.strokeStyle = '#383838';
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, boxW, boxH);

    // Inner highlight
    ctx.strokeStyle = '#E0D8C8';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 4, y + 4, boxW - 8, boxH - 8);

    // Text
    ctx.fillStyle = '#383838';
    ctx.font = `${fontSize}px "Press Start 2P", monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + padding, y + boxH / 2);

    // Blinking arrow
    if (Math.floor(Date.now() / 500) % 2 === 0) {
      ctx.fillText('\u25BC', x + boxW - padding - 10, y + boxH / 2);
    }

    ctx.imageSmoothingEnabled = false;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = rect.width || window.innerWidth;
    this.canvas.height = rect.height || window.innerHeight;

    if (rect.width < 600) {
      this.scale = 2;
    } else {
      this.scale = 3;
    }
    this.tileSize = TILE * this.scale;
  }

  loop(time) {
    if (!this.running) return;
    this.update(time);
    this.render();
    requestAnimationFrame(this.loop);
  }

  start() {
    this.running = true;
    // Keep retrying resize until the canvas has real dimensions
    // (on cold first visit, CSS/fonts may not be ready for several frames)
    const tryStart = () => {
      this.resize();
      if (this.canvas.width > 0 && this.canvas.height > 0) {
        requestAnimationFrame(this.loop);
      } else {
        requestAnimationFrame(tryStart);
      }
    };
    requestAnimationFrame(tryStart);
  }

  walkToProject(projectId) {
    const table = this.tablePositions.find(t => t.projectId === projectId);
    if (!table) return;
    // Pick nearest walkable tile around the table (prefer directly below table)
    const candidates = [
      { x: table.x, y: table.y + 1 },
      { x: table.x + 1, y: table.y + 1 },
      { x: table.x - 1, y: table.y + 1 },
      { x: table.x, y: table.y - 1 },
      { x: table.x + 1, y: table.y },
      { x: table.x - 1, y: table.y },
      { x: table.x, y: table.y + 2 },
    ];
    for (const c of candidates) {
      if (this.isWalkable(c.x, c.y)) {
        this.player.tileX = c.x;
        this.player.tileY = c.y;
        this.player.pixelX = c.x;
        this.player.pixelY = c.y;
        this.player.targetX = c.x;
        this.player.targetY = c.y;
        this.player.moving = false;
        this.player.direction = c.y > table.y ? 'up' : c.y < table.y ? 'down' : c.x > table.x ? 'left' : 'right';
        this._clickTarget = null;
        return;
      }
    }
  }

  stop() { this.running = false; }

  destroy() {
    // Save player position so it survives engine recreation
    _savedPlayerPos = {
      tileX: this.player.tileX,
      tileY: this.player.tileY,
      direction: this.player.direction,
    };
    this.running = false;
    this._clickTarget = null;
    this.keys = {};
    this._cleanup?.();
  }
}
