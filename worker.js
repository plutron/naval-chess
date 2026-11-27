// ============================================================================
// NAVAL CHESS: FOG OF WAR — Cloudflare Worker + Durable Objects Backend
// ============================================================================

const UNIT_DEFS = {
  K: { name: 'Command Ship', maxHp: 1000, layer: 'sea', aa: false, torpDmg: 0 },
  B: { name: 'Battleship', maxHp: 800, layer: 'sea', aa: true, torpDmg: 300 },
  L: { name: 'Lighthouse Vessel', maxHp: 500, layer: 'sea', aa: true, torpDmg: 0 },
  S: { name: 'Submarine', maxHp: 400, layer: 'sea', aa: false, torpDmg: 250 },
  F: { name: 'Propeller Fighter', maxHp: 300, layer: 'air', aa: false, torpDmg: 0 },
  M: { name: 'Sea Mine', maxHp: 300, layer: 'sea', aa: false, torpDmg: 0 }
};

const AA_DAMAGE = 150;
const FIGHTER_DAMAGE = 200;
const MINE_DAMAGE = 300;
const DIRS_8 = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1]
];
const DIRS_ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIRS_DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KNIGHT_OFFSETS = [
  [1, 2], [2, 1], [2, -1], [1, -2],
  [-1, -2], [-2, -1], [-2, 1], [-1, 2]
];

function inBounds(x, y) {
  return x >= 0 && x < 8 && y >= 0 && y < 8;
}

function coordLabel(x, y) {
  return 'ABCDEFGH'[x] + (8 - y);
}

function enemyOf(side) {
  return side === 'blue' ? 'red' : 'blue';
}

function createInitialUnits() {
  const backRow = ['L', 'F', 'S', 'B', 'K', 'S', 'F', 'L'];
  const units = [];
  let seq = 1;
  const add = (owner, type, x, y) => {
    const def = UNIT_DEFS[type];
    units.push({
      id: `${owner[0]}${type}${seq++}`,
      owner,
      type,
      layer: def.layer,
      x,
      y,
      hp: def.maxHp,
      maxHp: def.maxHp,
      moved: false
    });
  };
  for (let x = 0; x < 8; x++) {
    add('red', backRow[x], x, 0);
    add('red', 'M', x, 1);
    add('blue', 'M', x, 6);
    add('blue', backRow[x], x, 7);
  }
  return units;
}

function aliveUnits(state) {
  return state.units.filter(u => u.hp > 0);
}

function seaAt(state, x, y) {
  return state.units.find(u => u.hp > 0 && u.layer === 'sea' && u.x === x && u.y === y) || null;
}

function unitsAt(state, x, y) {
  return state.units.filter(u => u.hp > 0 && u.x === x && u.y === y);
}

function computeVisibility(state, side) {
  const vis = new Set();
  const mark = (x, y) => {
    if (inBounds(x, y)) vis.add(`${x},${y}`);
  };
  const mineFriendly = (u) => u.owner === side;
  const isVisibleBlocker = (u) => u && !(u.owner !== side && u.type === 'M');

  for (const u of aliveUnits(state)) {
    if (!mineFriendly(u)) continue;
    mark(u.x, u.y);

    if (u.type === 'L') {
      for (let i = 0; i < 8; i++) {
        mark(i, u.y);
        mark(u.x, i);
      }
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) mark(u.x + dx, u.y + dy);
      }
    } else if (u.type === 'B') {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) mark(u.x + dx, u.y + dy);
      }
      for (const [dx, dy] of DIRS_8) {
        let cx = u.x + dx, cy = u.y + dy;
        while (inBounds(cx, cy)) {
          mark(cx, cy);
          const occ = seaAt(state, cx, cy);
          if (isVisibleBlocker(occ)) break;
          cx += dx;
          cy += dy;
        }
      }
    } else if (u.type === 'S') {
      for (const [dx, dy] of DIRS_DIAG) {
        let cx = u.x + dx, cy = u.y + dy;
        while (inBounds(cx, cy)) {
          mark(cx, cy);
          const occ = seaAt(state, cx, cy);
          if (isVisibleBlocker(occ)) break;
          cx += dx;
          cy += dy;
        }
      }
    } else if (u.type === 'F') {
      for (const [dx, dy] of KNIGHT_OFFSETS) {
        mark(u.x + dx, u.y + dy);
      }
    }
  }
  return vis;
}

function getLegalMoves(state, unit) {
  const moves = [];
  if (!unit || unit.hp <= 0) return moves;
  const side = unit.owner;
  const isKnownSeaBlocker = (occ) => occ && !(occ.owner !== side && occ.type === 'M');

  if (unit.type === 'K') {
    for (const [dx, dy] of DIRS_8) {
      const nx = unit.x + dx, ny = unit.y + dy;
      if (!inBounds(nx, ny)) continue;
      const occ = seaAt(state, nx, ny);
      if (!isKnownSeaBlocker(occ)) moves.push({ x: nx, y: ny });
    }
  } else if (unit.type === 'B') {
    for (const [dx, dy] of DIRS_8) {
      for (let step = 1; step <= 2; step++) {
        const nx = unit.x + dx * step, ny = unit.y + dy * step;
        if (!inBounds(nx, ny)) break;
        const occ = seaAt(state, nx, ny);
        if (isKnownSeaBlocker(occ)) break;
        moves.push({ x: nx, y: ny });
      }
    }
  } else if (unit.type === 'L') {
    for (const [dx, dy] of DIRS_ORTHO) {
      let nx = unit.x + dx, ny = unit.y + dy;
      while (inBounds(nx, ny)) {
        const occ = seaAt(state, nx, ny);
        if (isKnownSeaBlocker(occ)) break;
        moves.push({ x: nx, y: ny });
        nx += dx;
        ny += dy;
      }
    }
  } else if (unit.type === 'S') {
    for (const [dx, dy] of DIRS_DIAG) {
      let nx = unit.x + dx, ny = unit.y + dy;
      while (inBounds(nx, ny)) {
        const occ = seaAt(state, nx, ny);
        if (isKnownSeaBlocker(occ)) break;
        moves.push({ x: nx, y: ny });
        nx += dx;
        ny += dy;
      }
    }
  } else if (unit.type === 'F') {
    for (const [dx, dy] of KNIGHT_OFFSETS) {
      const nx = unit.x + dx, ny = unit.y + dy;
      if (!inBounds(nx, ny)) continue;
      const friendlyAir = unitsAt(state, nx, ny).find(u => u.owner === side && u.layer === 'air');
      if (!friendlyAir) moves.push({ x: nx, y: ny });
    }
  } else if (unit.type === 'M') {
    const dir = side === 'blue' ? -1 : 1;
    const ny1 = unit.y + dir;
    if (inBounds(unit.x, ny1)) {
      const occ1 = seaAt(state, unit.x, ny1);
      if (!isKnownSeaBlocker(occ1)) {
        moves.push({ x: unit.x, y: ny1 });
        const startRow = side === 'blue' ? 6 : 1;
        const ny2 = unit.y + dir * 2;
        if (unit.y === startRow && inBounds(unit.x, ny2)) {
          const occ2 = seaAt(state, unit.x, ny2);
          if (!isKnownSeaBlocker(occ2)) moves.push({ x: unit.x, y: ny2 });
        }
      }
    }
  }
  return moves;
}

function pushEvent(state, card) {
  state.eventSeq = (state.eventSeq || 0) + 1;
  state.events.push({
    id: state.eventSeq,
    turn: state.turnNumber,
    ...card
  });
  if (state.events.length > 120) {
    state.events = state.events.slice(-120);
  }
}

function applyDamage(state, target, amount, fxList, label) {
  if (!target || target.hp <= 0) return { actual: 0, killed: false };
  const dmg = Math.max(0, Math.round(amount));
  target.hp = Math.max(0, target.hp - dmg);
  const killed = target.hp <= 0;
  fxList.push({
    kind: 'damage',
    x: target.x,
    y: target.y,
    amount: dmg,
    label: label || `-${dmg}`,
    victimOwner: target.owner
  });
  if (killed) {
    fxList.push({
      kind: 'explosion',
      x: target.x,
      y: target.y,
      big: target.type === 'K' || target.type === 'B',
      victimOwner: target.owner
    });
    state.stats.destroyed[target.owner] = (state.stats.destroyed[target.owner] || 0) + 1;
    if (target.type === 'K') {
      state.winner = enemyOf(target.owner);
      state.winReason = 'COMMAND_SHIP_DESTROYED';
    }
  }
  return { actual: dmg, killed };
}

function triggerAAForFighter(state, fighter, fxList, sourceNote) {
  if (!fighter || fighter.hp <= 0) return;
  const aaSources = aliveUnits(state).filter(u =>
    u.owner !== fighter.owner &&
    UNIT_DEFS[u.type].aa &&
    Math.abs(u.x - fighter.x) <= 1 &&
    Math.abs(u.y - fighter.y) <= 1
  );
  for (const src of aaSources) {
    if (fighter.hp <= 0) break;
    fxList.push({
      kind: 'aa',
      fromX: src.x,
      fromY: src.y,
      toX: fighter.x,
      toY: fighter.y,
      actorSide: src.owner,
      victimOwner: fighter.owner
    });
    const res = applyDamage(state, fighter, AA_DAMAGE, fxList, `-${AA_DAMAGE} AA`);
    pushEvent(state, {
      actorSide: src.owner,
      kind: 'AA_FLAK',
      title: 'AA Flak Volley',
      icon: '💥',
      accent: 'amber',
      unitType: src.type,
      coords: { x: fighter.x, y: fighter.y },
      originCoords: { x: src.x, y: src.y },
      damage: AA_DAMAGE,
      summary: `${UNIT_DEFS[src.type].name} at ${coordLabel(src.x, src.y)} fired AA flak (${AA_DAMAGE} DMG) at enemy Fighter at ${coordLabel(fighter.x, fighter.y)}${res.killed ? ' — SHOT DOWN!' : ''}.`,
      maskedSummaryForEnemy: `AA flak from ${coordLabel(src.x, src.y)} struck Fighter at ${coordLabel(fighter.x, fighter.y)} for ${AA_DAMAGE} DMG${res.killed ? ' — SHOT DOWN!' : ''}.`,
      visibleToBlue: true,
      visibleToRed: true
    });
  }
}

function resolveStartOfTurnEffects(state, activeSide, fxList) {
  if (state.winner) return;
  // 1. Ongoing Fighter strikes on shared tiles
  const fighters = aliveUnits(state).filter(u => u.owner === activeSide && u.type === 'F');
  for (const f of fighters) {
    if (state.winner) break;
    const enemiesHere = unitsAt(state, f.x, f.y).filter(u => u.owner !== activeSide);
    for (const enemy of enemiesHere) {
      if (enemy.hp <= 0) continue;
      fxList.push({
        kind: 'explosion',
        x: f.x,
        y: f.y,
        big: false,
        victimOwner: enemy.owner
      });
      const res = applyDamage(state, enemy, FIGHTER_DAMAGE, fxList, `-${FIGHTER_DAMAGE} AIR`);
      pushEvent(state, {
        actorSide: activeSide,
        kind: 'FIGHTER_ONGOING',
        title: 'Ongoing Air Strike',
        icon: '✈️',
        accent: 'orange',
        unitType: 'F',
        coords: { x: f.x, y: f.y },
        damage: FIGHTER_DAMAGE,
        summary: `Propeller Fighter strafed ${UNIT_DEFS[enemy.type].name} at ${coordLabel(f.x, f.y)} for ${FIGHTER_DAMAGE} DMG${res.killed ? ' — SUNK!' : ''}.`,
        visibleToBlue: true,
        visibleToRed: true
      });
      if (state.winner) break;
    }
  }
  if (state.winner) return;

  // 2. AA fire from activeSide's Battleships/Lighthouses against enemy Fighters still in 3x3 range
  const enemyFighters = aliveUnits(state).filter(u => u.owner !== activeSide && u.type === 'F');
  for (const ef of enemyFighters) {
    triggerAAForFighter(state, ef, fxList, 'turn_start');
  }
}

function resolveAction(state, side, action) {
  if (state.winner) return { ok: false, error: 'Match has already ended.' };
  if (state.turn !== side) return { ok: false, error: 'Not your turn.' };

  const preVisBlue = computeVisibility(state, 'blue');
  const preVisRed = computeVisibility(state, 'red');
  const fxList = [];

  if (action.type === 'PASS_TURN') {
    pushEvent(state, {
      actorSide: side,
      kind: 'TURN_PASS',
      title: action.timeout ? 'Turn Timed Out' : 'Turn Passed',
      icon: '⏱️',
      accent: 'slate',
      summary: action.timeout
        ? `${side.toUpperCase()} fleet ran out of time — turn passed.`
        : `${side.toUpperCase()} fleet held position and passed.`,
      visibleToBlue: true,
      visibleToRed: true
    });
  } else if (action.type === 'MOVE') {
    const unit = state.units.find(u => u.id === action.unitId && u.hp > 0 && u.owner === side);
    if (!unit) return { ok: false, error: 'Invalid unit.' };
    const legal = getLegalMoves(state, unit);
    if (!legal.some(m => m.x === action.toX && m.y === action.toY)) {
      return { ok: false, error: 'Illegal destination.' };
    }

    const fromX = unit.x, fromY = unit.y;
    const toX = action.toX, toY = action.toY;
    const visibleToOpponent = (side === 'blue' ? preVisRed : preVisBlue).has(`${fromX},${fromY}`);

    if (unit.layer === 'air') {
      unit.x = toX;
      unit.y = toY;
      unit.moved = true;
      fxList.push({ kind: 'move', unitId: unit.id, unitType: 'F', fromX, fromY, toX, toY, actorSide: side });

      const enemiesHere = unitsAt(state, toX, toY).filter(u => u.owner !== side);
      if (enemiesHere.length > 0) {
        for (const enemy of enemiesHere) {
          fxList.push({ kind: 'explosion', x: toX, y: toY, big: false, victimOwner: enemy.owner });
          const res = applyDamage(state, enemy, FIGHTER_DAMAGE, fxList, `-${FIGHTER_DAMAGE} DIVE`);
          pushEvent(state, {
            actorSide: side,
            kind: 'FIGHTER_STRIKE',
            title: 'Fighter Dive Strike',
            icon: '✈️',
            accent: 'orange',
            unitType: 'F',
            coords: { x: toX, y: toY },
            damage: FIGHTER_DAMAGE,
            summary: `Propeller Fighter dove onto ${coordLabel(toX, toY)} and hit ${UNIT_DEFS[enemy.type].name} for ${FIGHTER_DAMAGE} DMG${res.killed ? ' — DESTROYED!' : ''}.`,
            visibleToBlue: true,
            visibleToRed: true
          });
        }
      } else {
        const postVisOpp = computeVisibility(state, enemyOf(side));
        const seenEnd = postVisOpp.has(`${toX},${toY}`);
        pushEvent(state, {
          actorSide: side,
          kind: 'UNIT_MOVE',
          title: 'Air Sortie',
          icon: '✈️',
          accent: 'cyan',
          unitType: 'F',
          coords: { x: toX, y: toY },
          summary: `Propeller Fighter flew ${coordLabel(fromX, fromY)} → ${coordLabel(toX, toY)}.`,
          maskedSummaryForEnemy: seenEnd
            ? `Enemy Propeller Fighter spotted landing at ${coordLabel(toX, toY)}.`
            : `Unidentified enemy maneuver detected in fog.`,
          visibleToBlue: side === 'blue' || visibleToOpponent || seenEnd,
          visibleToRed: side === 'red' || visibleToOpponent || seenEnd,
          hideCoordsFromEnemy: !(visibleToOpponent || seenEnd)
        });
      }
      if (!state.winner) {
        triggerAAForFighter(state, unit, fxList, 'entry');
      }
    } else {
      // Sea unit step-by-step path check for hidden enemy Sea Mines
      const dx = Math.sign(toX - fromX);
      const dy = Math.sign(toY - fromY);
      const steps = Math.max(Math.abs(toX - fromX), Math.abs(toY - fromY));
      let curX = fromX, curY = fromY;
      let hitMine = null;

      for (let s = 1; s <= steps; s++) {
        const nx = fromX + dx * s;
        const ny = fromY + dy * s;
        const occ = seaAt(state, nx, ny);
        if (occ && occ.owner !== side && occ.type === 'M') {
          curX = nx;
          curY = ny;
          hitMine = occ;
          break;
        }
        curX = nx;
        curY = ny;
      }

      unit.x = curX;
      unit.y = curY;
      unit.moved = true;
      fxList.push({ kind: 'move', unitId: unit.id, unitType: unit.type, fromX, fromY, toX: curX, toY: curY, actorSide: side });

      if (hitMine) {
        // Mine detonates: mine destroyed, moving unit takes 300 dmg (if moving unit is also a mine, both detonate)
        hitMine.hp = 0;
        state.stats.destroyed[hitMine.owner] = (state.stats.destroyed[hitMine.owner] || 0) + 1;
        fxList.push({ kind: 'explosion', x: curX, y: curY, big: true, victimOwner: unit.owner });
        const res = applyDamage(state, unit, MINE_DAMAGE, fxList, `-${MINE_DAMAGE} MINE!`);
        pushEvent(state, {
          actorSide: hitMine.owner,
          kind: 'MINE_DETONATION',
          title: 'Sea Mine Detonation',
          icon: '💣',
          accent: 'red',
          unitType: 'M',
          coords: { x: curX, y: curY },
          damage: MINE_DAMAGE,
          summary: `${UNIT_DEFS[unit.type].name} struck a hidden Sea Mine at ${coordLabel(curX, curY)} taking ${MINE_DAMAGE} DMG${res.killed ? ' — SUNK!' : ''}!`,
          visibleToBlue: true,
          visibleToRed: true
        });
      } else {
        const postVisOpp = computeVisibility(state, enemyOf(side));
        const seenEnd = postVisOpp.has(`${curX},${curY}`) && unit.type !== 'M';
        const isLighthouse = unit.type === 'L';
        pushEvent(state, {
          actorSide: side,
          kind: isLighthouse ? 'LIGHTHOUSE_SWEEP' : 'UNIT_MOVE',
          title: isLighthouse ? 'Lighthouse Sweep' : 'Fleet Maneuver',
          icon: isLighthouse ? '🗼' : '⚓',
          accent: isLighthouse ? 'gold' : 'cyan',
          unitType: unit.type,
          coords: { x: curX, y: curY },
          summary: isLighthouse
            ? `Lighthouse Vessel moved to ${coordLabel(curX, curY)} — illuminating row ${8 - curY} & col ${'ABCDEFGH'[curX]}.`
            : `${UNIT_DEFS[unit.type].name} moved ${coordLabel(fromX, fromY)} → ${coordLabel(curX, curY)}.`,
          maskedSummaryForEnemy: seenEnd
            ? `Enemy ${UNIT_DEFS[unit.type].name} spotted at ${coordLabel(curX, curY)}.`
            : `Unidentified enemy fleet movement detected on passive sonar.`,
          visibleToBlue: side === 'blue' || seenEnd,
          visibleToRed: side === 'red' || seenEnd,
          hideCoordsFromEnemy: !seenEnd
        });
      }
    }
  } else if (action.type === 'FIRE_TORPEDO') {
    const unit = state.units.find(u => u.id === action.unitId && u.hp > 0 && u.owner === side);
    if (!unit || (unit.type !== 'B' && unit.type !== 'S')) {
      return { ok: false, error: 'Selected unit cannot fire torpedoes.' };
    }
    const dx = Math.sign(action.dx);
    const dy = Math.sign(action.dy);
    const validDirs = unit.type === 'B' ? DIRS_8 : DIRS_DIAG;
    if (!validDirs.some(([vx, vy]) => vx === dx && vy === dy)) {
      return { ok: false, error: 'Invalid torpedo firing vector.' };
    }

    const dmg = UNIT_DEFS[unit.type].torpDmg;
    let cx = unit.x + dx;
    let cy = unit.y + dy;
    let lastX = unit.x;
    let lastY = unit.y;
    let hitUnit = null;

    while (inBounds(cx, cy)) {
      lastX = cx;
      lastY = cy;
      const occ = seaAt(state, cx, cy);
      if (occ) {
        if (occ.owner === side) {
          // Blocked by friendly ship
          lastX = cx - dx;
          lastY = cy - dy;
          break;
        }
        hitUnit = occ;
        break;
      }
      cx += dx;
      cy += dy;
    }

    fxList.push({
      kind: 'torpedo',
      fromX: unit.x,
      fromY: unit.y,
      toX: lastX,
      toY: lastY,
      actorSide: side,
      hit: !!hitUnit
    });

    if (hitUnit) {
      if (hitUnit.type === 'M') {
        hitUnit.hp = 0;
        state.stats.destroyed[hitUnit.owner] = (state.stats.destroyed[hitUnit.owner] || 0) + 1;
        fxList.push({ kind: 'explosion', x: hitUnit.x, y: hitUnit.y, big: true, victimOwner: hitUnit.owner });
        pushEvent(state, {
          actorSide: side,
          kind: 'MINE_DETONATION',
          title: 'Torpedo Hit Sea Mine',
          icon: '💣',
          accent: 'red',
          unitType: unit.type,
          coords: { x: hitUnit.x, y: hitUnit.y },
          damage: MINE_DAMAGE,
          summary: `Torpedo intercepted and detonated an enemy Sea Mine at ${coordLabel(hitUnit.x, hitUnit.y)}!`,
          visibleToBlue: true,
          visibleToRed: true
        });
      } else {
        fxList.push({ kind: 'explosion', x: hitUnit.x, y: hitUnit.y, big: true, victimOwner: hitUnit.owner });
        const res = applyDamage(state, hitUnit, dmg, fxList, `-${dmg} TORP`);
        pushEvent(state, {
          actorSide: side,
          kind: 'TORPEDO_HIT',
          title: 'Torpedo Impact',
          icon: '🚀',
          accent: 'red',
          unitType: unit.type,
          coords: { x: hitUnit.x, y: hitUnit.y },
          damage: dmg,
          summary: `${UNIT_DEFS[unit.type].name} torpedo struck ${UNIT_DEFS[hitUnit.type].name} at ${coordLabel(hitUnit.x, hitUnit.y)} for ${dmg} DMG${res.killed ? ' — SUNK!' : ''}.`,
          maskedSummaryForEnemy: `Incoming torpedo struck your ${UNIT_DEFS[hitUnit.type].name} at ${coordLabel(hitUnit.x, hitUnit.y)} for ${dmg} DMG${res.killed ? ' — SUNK!' : ''}!`,
          visibleToBlue: true,
          visibleToRed: true
        });
      }
    } else {
      const oppVis = side === 'blue' ? preVisRed : preVisBlue;
      const seenOrigin = oppVis.has(`${unit.x},${unit.y}`);
      pushEvent(state, {
        actorSide: side,
        kind: 'TORPEDO_MISS',
        title: 'Torpedo Salvo Missed',
        icon: '🌊',
        accent: 'slate',
        unitType: unit.type,
        coords: { x: lastX, y: lastY },
        summary: `${UNIT_DEFS[unit.type].name} fired torpedo from ${coordLabel(unit.x, unit.y)} toward ${coordLabel(lastX, lastY)} — open water.`,
        maskedSummaryForEnemy: seenOrigin
          ? `Enemy ${UNIT_DEFS[unit.type].name} fired a torpedo from ${coordLabel(unit.x, unit.y)} into open water.`
          : `Distant torpedo launch acoustics detected in open ocean.`,
        visibleToBlue: side === 'blue' || seenOrigin,
        visibleToRed: side === 'red' || seenOrigin,
        hideCoordsFromEnemy: !seenOrigin
      });
    }
  } else {
    return { ok: false, error: 'Unknown action type.' };
  }

  // Check victory
  if (state.winner) {
    pushEvent(state, {
      actorSide: state.winner,
      kind: 'VICTORY',
      title: `${state.winner.toUpperCase()} FLEET VICTORY`,
      icon: '👑',
      accent: 'gold',
      summary: `Enemy Command Ship eliminated! ${state.winner.toUpperCase()} wins the naval engagement.`,
      visibleToBlue: true,
      visibleToRed: true
    });
    return { ok: true, fxList };
  }

  // Advance turn
  state.turn = enemyOf(side);
  state.turnNumber += 1;
  resolveStartOfTurnEffects(state, state.turn, fxList);

  if (state.winner) {
    pushEvent(state, {
      actorSide: state.winner,
      kind: 'VICTORY',
      title: `${state.winner.toUpperCase()} FLEET VICTORY`,
      icon: '👑',
      accent: 'gold',
      summary: `Enemy Command Ship eliminated! ${state.winner.toUpperCase()} wins the naval engagement.`,
      visibleToBlue: true,
      visibleToRed: true
    });
  }

  return { ok: true, fxList };
}

function buildFilteredState(state, viewerSide, fxList) {
  const vis = computeVisibility(state, viewerSide);
  const visibleUnits = aliveUnits(state).filter(u => {
    if (u.owner === viewerSide) return true;
    if (u.type === 'M') return false; // Enemy sea mines are ALWAYS hidden
    return vis.has(`${u.x},${u.y}`);
  });

  const filteredEvents = state.events.map(ev => {
    const isActor = ev.actorSide === viewerSide;
    if (isActor || (!ev.maskedSummaryForEnemy && !ev.hideCoordsFromEnemy)) {
      return {
        id: ev.id,
        turn: ev.turn,
        actorSide: ev.actorSide,
        kind: ev.kind,
        title: ev.title,
        icon: ev.icon,
        accent: ev.accent,
        unitType: ev.unitType || null,
        coords: ev.coords || null,
        damage: ev.damage || 0,
        summary: ev.summary
      };
    }
    return {
      id: ev.id,
      turn: ev.turn,
      actorSide: ev.actorSide,
      kind: ev.kind,
      title: ev.hideCoordsFromEnemy ? 'Sonar Contact' : ev.title,
      icon: ev.hideCoordsFromEnemy ? '📡' : ev.icon,
      accent: ev.accent,
      unitType: ev.hideCoordsFromEnemy ? null : ev.unitType,
      coords: ev.hideCoordsFromEnemy ? null : ev.coords,
      damage: ev.damage || 0,
      summary: ev.maskedSummaryForEnemy || ev.summary
    };
  });

  const filteredFx = (fxList || []).filter(fx => {
    if (fx.actorSide === viewerSide || fx.victimOwner === viewerSide) return true;
    if (fx.x !== undefined && vis.has(`${fx.x},${fx.y}`)) return true;
    if (fx.toX !== undefined && vis.has(`${fx.toX},${fx.toY}`)) return true;
    return false;
  });

  return {
    turn: state.turn,
    turnNumber: state.turnNumber,
    turnSeconds: state.turnSeconds,
    turnDeadline: state.turnDeadline,
    winner: state.winner,
    winReason: state.winReason,
    blueCallsign: state.blueCallsign,
    redCallsign: state.redCallsign,
    yourSide: viewerSide,
    connected: state.connected,
    timeouts: state.timeouts,
    stats: state.stats,
    units: visibleUnits,
    visibleTiles: Array.from(vis),
    eventStack: filteredEvents,
    recentFx: filteredFx
  };
}

// ============================================================================
// DURABLE OBJECT 1: LobbyDO (Presence, Challenges & Auto-Matchmaking)
// ============================================================================
export class LobbyDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map(); // playerId -> { ws, id, callsign, status, autoQueue, autoSeconds, lastSeen }
    this.challenges = new Map(); // challengeId -> { id, fromId, toId, turnSeconds, createdAt }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const playerId = 'P-' + Math.random().toString(36).slice(2, 10);
    const session = {
      ws: server,
      id: playerId,
      callsign: `Captain-${Math.floor(100 + Math.random() * 900)}`,
      status: 'available',
      autoQueue: false,
      autoSeconds: 45,
      lastSeen: Date.now()
    };
    this.sessions.set(playerId, session);

    server.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        this.handleMessage(session, msg);
      } catch (e) {
        this.send(server, { type: 'ERROR', message: 'Invalid JSON payload.' });
      }
    });

    const cleanup = () => {
      this.sessions.delete(playerId);
      for (const [cid, ch] of this.challenges.entries()) {
        if (ch.fromId === playerId || ch.toId === playerId) {
          this.challenges.delete(cid);
        }
      }
      this.broadcastLobby();
    };
    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    return new Response(null, { status: 101, webSocket: client });
  }

  send(ws, payload) {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify(payload));
    } catch (_) {}
  }

  pruneStale() {
    const now = Date.now();
    for (const [id, s] of this.sessions.entries()) {
      if (now - s.lastSeen > 65000 || s.ws.readyState !== 1) {
        try { s.ws.close(1000, 'Heartbeat timeout'); } catch (_) {}
        this.sessions.delete(id);
      }
    }
  }

  broadcastLobby() {
    this.pruneStale();
    const players = Array.from(this.sessions.values()).map(s => ({
      id: s.id,
      callsign: s.callsign,
      status: s.status,
      autoQueue: s.autoQueue
    }));
    const msg = { type: 'LOBBY_STATE', players };
    for (const s of this.sessions.values()) {
      this.send(s.ws, msg);
    }
  }

  launchMatch(p1, p2, turnSeconds) {
    const secs = [30, 45, 60].includes(Number(turnSeconds)) ? Number(turnSeconds) : 45;
    const matchId = 'M-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    const blueFirst = Math.random() < 0.5;
    const blue = blueFirst ? p1 : p2;
    const red = blueFirst ? p2 : p1;

    blue.status = 'in_match';
    blue.autoQueue = false;
    red.status = 'in_match';
    red.autoQueue = false;

    this.send(blue.ws, {
      type: 'MATCH_START',
      matchId,
      side: 'blue',
      opponent: { id: red.id, callsign: red.callsign },
      blueCallsign: blue.callsign,
      redCallsign: red.callsign,
      turnSeconds: secs
    });
    this.send(red.ws, {
      type: 'MATCH_START',
      matchId,
      side: 'red',
      opponent: { id: blue.id, callsign: blue.callsign },
      blueCallsign: blue.callsign,
      redCallsign: red.callsign,
      turnSeconds: secs
    });
    this.broadcastLobby();
  }

  handleMessage(session, msg) {
    session.lastSeen = Date.now();
    switch (msg.type) {
      case 'PING':
        this.send(session.ws, { type: 'PONG' });
        break;

      case 'REGISTER': {
        const clean = String(msg.callsign || '').replace(/[^\w\-\s]/g, '').trim().slice(0, 20);
        if (clean) session.callsign = clean;
        session.status = 'available';
        session.autoQueue = false;
        this.send(session.ws, { type: 'WELCOME', playerId: session.id, callsign: session.callsign });
        this.broadcastLobby();
        break;
      }

      case 'RETURN_TO_LOBBY': {
        session.status = 'available';
        session.autoQueue = false;
        this.broadcastLobby();
        break;
      }

      case 'CHALLENGE': {
        const target = this.sessions.get(msg.targetId);
        if (!target || target.id === session.id) {
          this.send(session.ws, { type: 'ERROR', message: 'Player is no longer available.' });
          return;
        }
        if (target.status !== 'available' || session.status !== 'available') {
          this.send(session.ws, { type: 'ERROR', message: 'One of the players is already in a match.' });
          return;
        }
        const turnSeconds = [30, 45, 60].includes(Number(msg.turnSeconds)) ? Number(msg.turnSeconds) : 45;
        const challengeId = 'C-' + Math.random().toString(36).slice(2, 9);
        this.challenges.set(challengeId, {
          id: challengeId,
          fromId: session.id,
          toId: target.id,
          turnSeconds,
          createdAt: Date.now()
        });
        this.send(target.ws, {
          type: 'CHALLENGE_RECEIVED',
          challengeId,
          fromId: session.id,
          fromCallsign: session.callsign,
          turnSeconds
        });
        break;
      }

      case 'CHALLENGE_RESPONSE': {
        const ch = this.challenges.get(msg.challengeId);
        if (!ch || ch.toId !== session.id) return;
        this.challenges.delete(msg.challengeId);
        const challenger = this.sessions.get(ch.fromId);
        if (!challenger) return;
        if (!msg.accept) {
          this.send(challenger.ws, { type: 'CHALLENGE_DECLINED', byCallsign: session.callsign });
          return;
        }
        if (challenger.status !== 'available' || session.status !== 'available') {
          this.send(session.ws, { type: 'ERROR', message: 'Challenger is no longer available.' });
          return;
        }
        this.launchMatch(challenger, session, ch.turnSeconds);
        break;
      }

      case 'AUTO_MATCH': {
        if (session.status !== 'available') return;
        session.autoQueue = true;
        session.autoSeconds = [30, 45, 60].includes(Number(msg.turnSeconds)) ? Number(msg.turnSeconds) : 45;
        const partner = Array.from(this.sessions.values()).find(
          s => s.id !== session.id && s.status === 'available' && s.autoQueue
        );
        if (partner) {
          this.launchMatch(partner, session, session.autoSeconds);
        } else {
          this.broadcastLobby();
        }
        break;
      }

      case 'CANCEL_AUTO_MATCH': {
        session.autoQueue = false;
        this.broadcastLobby();
        break;
      }
    }
  }
}

// ============================================================================
// DURABLE OBJECT 2: MatchDO (Authoritative Match State, Timer & FoW Relay)
// ============================================================================
export class MatchDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sockets = { blue: null, red: null };
    this.disconnectDeadlines = { blue: null, red: null };
    this.game = null;
  }

  initGame(turnSeconds, blueCallsign, redCallsign) {
    const secs = [30, 45, 60].includes(Number(turnSeconds)) ? Number(turnSeconds) : 45;
    this.game = {
      turn: 'blue',
      turnNumber: 1,
      turnSeconds: secs,
      turnDeadline: Date.now() + secs * 1000,
      winner: null,
      winReason: null,
      blueCallsign: blueCallsign || 'Blue Fleet',
      redCallsign: redCallsign || 'Red Fleet',
      connected: { blue: false, red: false },
      timeouts: { blue: 0, red: 0 },
      stats: { destroyed: { blue: 0, red: 0 } },
      units: createInitialUnits(),
      events: [],
      eventSeq: 0
    };
    pushEvent(this.game, {
      actorSide: 'blue',
      kind: 'MATCH_START',
      title: 'Naval Engagement Begins',
      icon: '⚓',
      accent: 'cyan',
      summary: `Fog of War deployed. Blue Fleet (${this.game.blueCallsign}) moves first.`,
      visibleToBlue: true,
      visibleToRed: true
    });
  }

  async scheduleNextAlarm() {
    if (!this.game || this.game.winner) return;
    const candidates = [];
    if (this.game.turnDeadline) candidates.push(this.game.turnDeadline);
    if (this.disconnectDeadlines.blue) candidates.push(this.disconnectDeadlines.blue);
    if (this.disconnectDeadlines.red) candidates.push(this.disconnectDeadlines.red);
    if (candidates.length > 0) {
      const next = Math.min(...candidates);
      await this.state.storage.setAlarm(Math.max(Date.now() + 250, next));
    }
  }

  async alarm() {
    if (!this.game || this.game.winner) return;
    const now = Date.now();

    // Check 30s disconnect forfeit
    for (const side of ['blue', 'red']) {
      if (this.disconnectDeadlines[side] && now >= this.disconnectDeadlines[side]) {
        this.game.winner = enemyOf(side);
        this.game.winReason = 'OPPONENT_DISCONNECTED';
        pushEvent(this.game, {
          actorSide: this.game.winner,
          kind: 'VICTORY',
          title: 'Victory by Disconnect',
          icon: '📡',
          accent: 'gold',
          summary: `${side.toUpperCase()} fleet lost connection for over 30s and forfeited the match.`,
          visibleToBlue: true,
          visibleToRed: true
        });
        this.broadcastState([]);
        return;
      }
    }

    // Check turn timeout
    if (this.game.turnDeadline && now >= this.game.turnDeadline) {
      const timedOutSide = this.game.turn;
      this.game.timeouts[timedOutSide] = (this.game.timeouts[timedOutSide] || 0) + 1;
      if (this.game.timeouts[timedOutSide] >= 3) {
        this.game.winner = enemyOf(timedOutSide);
        this.game.winReason = 'CONSECUTIVE_TIMEOUTS';
        pushEvent(this.game, {
          actorSide: this.game.winner,
          kind: 'VICTORY',
          title: 'Victory by Forfeit',
          icon: '⏱️',
          accent: 'gold',
          summary: `${timedOutSide.toUpperCase()} timed out 3 consecutive times and forfeited.`,
          visibleToBlue: true,
          visibleToRed: true
        });
        this.broadcastState([]);
        return;
      }
      const res = resolveAction(this.game, timedOutSide, { type: 'PASS_TURN', timeout: true });
      this.game.turnDeadline = Date.now() + this.game.turnSeconds * 1000;
      this.broadcastState(res.fxList || []);
      await this.scheduleNextAlarm();
    }
  }

  send(ws, payload) {
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload));
    } catch (_) {}
  }

  broadcastState(fxList) {
    if (!this.game) return;
    for (const side of ['blue', 'red']) {
      const ws = this.sockets[side];
      if (ws) {
        this.send(ws, {
          type: 'GAME_STATE',
          state: buildFilteredState(this.game, side, fxList)
        });
      }
    }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const url = new URL(request.url);
    const sideParam = url.searchParams.get('side') === 'red' ? 'red' : 'blue';
    const callsign = (url.searchParams.get('callsign') || '').slice(0, 20);
    const turnSeconds = Number(url.searchParams.get('turnSeconds') || 45);
    const blueName = (url.searchParams.get('blueCallsign') || '').slice(0, 20);
    const redName = (url.searchParams.get('redCallsign') || '').slice(0, 20);

    if (!this.game) {
      this.initGame(turnSeconds, blueName || 'Blue Fleet', redName || 'Red Fleet');
    }
    if (sideParam === 'blue' && callsign) this.game.blueCallsign = callsign;
    if (sideParam === 'red' && callsign) this.game.redCallsign = callsign;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    if (this.sockets[sideParam]) {
      try { this.sockets[sideParam].close(1000, 'Reconnected'); } catch (_) {}
    }
    this.sockets[sideParam] = server;
    this.game.connected[sideParam] = true;
    this.disconnectDeadlines[sideParam] = null;

    // Reset turn clock smoothly once both players join on turn 1
    if (this.game.turnNumber === 1 && this.game.connected.blue && this.game.connected.red) {
      this.game.turnDeadline = Date.now() + this.game.turnSeconds * 1000;
    }

    this.broadcastState([]);
    await this.scheduleNextAlarm();

    server.addEventListener('message', async (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        await this.handleMessage(sideParam, msg);
      } catch (_) {
        this.send(server, { type: 'ERROR', message: 'Malformed message.' });
      }
    });

    const onDisconnect = async () => {
      if (this.sockets[sideParam] !== server) return;
      this.sockets[sideParam] = null;
      if (this.game && !this.game.winner) {
        this.game.connected[sideParam] = false;
        this.disconnectDeadlines[sideParam] = Date.now() + 30000;
        const opp = this.sockets[enemyOf(sideParam)];
        this.send(opp, {
          type: 'OPPONENT_STATUS',
          connected: false,
          graceDeadline: this.disconnectDeadlines[sideParam]
        });
        this.broadcastState([]);
        await this.scheduleNextAlarm();
      }
    };
    server.addEventListener('close', onDisconnect);
    server.addEventListener('error', onDisconnect);

    return new Response(null, { status: 101, webSocket: client });
  }

  async handleMessage(side, msg) {
    if (!this.game) return;
    if (msg.type === 'PING') {
      this.send(this.sockets[side], { type: 'PONG' });
      return;
    }
    if (msg.type === 'RESIGN' && !this.game.winner) {
      this.game.winner = enemyOf(side);
      this.game.winReason = 'RESIGNATION';
      pushEvent(this.game, {
        actorSide: this.game.winner,
        kind: 'VICTORY',
        title: 'Opponent Resigned',
        icon: '🏳️',
        accent: 'gold',
        summary: `${side.toUpperCase()} fleet surrendered.`,
        visibleToBlue: true,
        visibleToRed: true
      });
      this.broadcastState([]);
      return;
    }
    if (msg.type === 'MOVE' || msg.type === 'FIRE_TORPEDO' || msg.type === 'PASS_TURN') {
      const res = resolveAction(this.game, side, msg);
      if (!res.ok) {
        this.send(this.sockets[side], { type: 'ERROR', message: res.error });
        return;
      }
      this.game.timeouts[side] = 0;
      this.game.turnDeadline = Date.now() + this.game.turnSeconds * 1000;
      this.broadcastState(res.fxList || []);
      await this.scheduleNextAlarm();
    }
  }
}

// ============================================================================
// WORKER ROUTER
// ============================================================================
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'naval-chess-fog-of-war' }), {
        headers: { ...cors, 'Content-Type': 'application/json' }
      });
    }

    if (url.pathname === '/ws/lobby') {
      const id = env.LOBBY_DO.idFromName('global-lobby');
      return env.LOBBY_DO.get(id).fetch(request);
    }

    const matchRoute = url.pathname.match(/^\/ws\/match\/([A-Za-z0-9_-]+)$/);
    if (matchRoute) {
      const id = env.MATCH_DO.idFromName(matchRoute[1]);
      return env.MATCH_DO.get(id).fetch(request);
    }

    return new Response('NAVAL CHESS: FOG OF WAR — Cloudflare Worker Online', { headers: cors });
  }
};