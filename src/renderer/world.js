/* global window */
(function () {
  const TILE = 32;
  const MIN_COLS = 52;
  const MAX_COLS = 140;
  // The rooms along the top grow with the open space so they stay about 30 % of the office height
  // (10 or 14 rows; taller, my office and the meeting room only stood empty). The open space starts
  // below their wall and the two-row hall.
  const ROOM_HEIGHTS = [10, 14];
  const ROOMS_SHARE = 0.3; // the rooms (with their wall) take about this share of the office height

  // the room height that brings the rooms closest to ROOMS_SHARE of the office for an open space this tall
  function roomHeightFor(openSpaceRows) {
    const ideal = (ROOMS_SHARE * (3 + openSpaceRows) - 1) / (1 - ROOMS_SHARE);
    return ROOM_HEIGHTS.reduce((best, height) => (Math.abs(height - ideal) < Math.abs(best - ideal) ? height : best));
  }
  const openSpaceTop = (roomHeight) => roomHeight + 3;
  const GOLDEN = 1.618; // the lounge is this much wider than the office and the meeting room
  const OPEN_SPACE_LEFT = 3; // a free column along both side walls, for plants and the way along them
  const SLOT_W = 5;
  const SLOT_H = 5;
  const BLOCK_GAP = 1;
  const BAND_GAP = 1;
  const SIGN_ROWS = 1;

  const FLOOR = 0;
  const WALL = 1;
  const DESK = 2;
  const TABLE = 3;
  const DECOR = 4;
  const GLASS = 5;

  const MIN_ROOM_WIDTH = 14;
  const MAX_ROOM_WIDTH = 20;

  const SPACE_COLORS = 8; // as many as SIGN_COLORS in sprites.js
  const RESERVED_DESKS = 1; // a team always has a free desk for its next tab
  // All teams are at most maxRows desks deep (2, 3 or 4, whatever fits the window best), so the
  // teams of a band end at about the same line; a bigger team gets wider instead of deeper.
  const MAX_ROWS_CHOICES = [2, 3, 4];
  const columnsFor = (desks, maxRows) => Math.max(2, Math.ceil(desks / maxRows));

  function planSpaces(agents, memory = {}, cols = MIN_COLS, roomHeight = ROOM_HEIGHTS[0], maxRows = 3) {
    const openSpaceRight = cols - 3; // the same free column along the right wall as along the left
    const sorted = [...agents].sort(
      (a, b) => a.spaceNumber - b.spaceNumber || a.tabNumber - b.tabNumber || a.paneId.localeCompare(b.paneId),
    );
    const groups = new Map();
    for (const agent of sorted) {
      if (!groups.has(agent.workspaceId)) groups.set(agent.workspaceId, { id: agent.workspaceId, label: agent.space, keys: [] });
      groups.get(agent.workspaceId).keys.push(agent.key);
    }

    const blocks = [];
    let x = OPEN_SPACE_LEFT;
    const top = openSpaceTop(roomHeight);
    let y = top;
    let bandHeight = 0;
    // Each space keeps its colour as long as it exists, wherever it moves; a new space gets the
    // colour the fewest spaces have, the first such one (so with more spaces than colours they
    // repeat evenly).
    const colorUses = new Array(SPACE_COLORS).fill(0);
    for (const id of groups.keys()) if (memory[id]?.color !== undefined) colorUses[memory[id].color % SPACE_COLORS] += 1;
    // a colour held by more spaces than its fair share (an earlier version gave every space after
    // the eighth the first colour) gives its later spaces a new one, unless it was chosen by hand
    const fairShare = Math.ceil(groups.size / SPACE_COLORS);
    const seen = new Array(SPACE_COLORS).fill(0);
    for (const id of groups.keys()) {
      const color = memory[id]?.color;
      if (color === undefined || memory[id].colorChosen) continue;
      seen[color % SPACE_COLORS] += 1;
      if (seen[color % SPACE_COLORS] > fairShare) {
        colorUses[color % SPACE_COLORS] -= 1;
        delete memory[id].color;
      }
    }
    [...groups.values()].forEach((group) => {
      const members = assignSeats(group, memory, maxRows);
      const space = memory[group.id];
      if (space.color === undefined) {
        space.color = colorUses.indexOf(Math.min(...colorUses));
        colorUses[space.color] += 1;
      }
      const colorIndex = space.color;
      const cols = columnsFor(members.length, maxRows);
      const rows = Math.ceil(members.length / cols);
      const width = cols * SLOT_W;
      if (x > OPEN_SPACE_LEFT && x + width > openSpaceRight) {
        x = OPEN_SPACE_LEFT;
        y += bandHeight + BAND_GAP;
        bandHeight = 0;
      }
      // one free row above each team for its name plate, so the plate never covers a desk
      blocks.push({ id: group.id, label: group.label, colorIndex, x, y: y + SIGN_ROWS, cols, rows, members });
      x += width + BLOCK_GAP;
      bandHeight = Math.max(bandHeight, SIGN_ROWS + rows * SLOT_H);
    });
    // forget spaces that are gone, but not while no agents are known at all (before Herdr's first
    // answer at startup, or while it can't be reached), or every chosen colour would be lost
    if (agents.length) for (const spaceId of Object.keys(memory)) if (!groups.has(spaceId)) delete memory[spaceId];
    const bottom = Math.max(y + bandHeight, top + 3 * SLOT_H);
    return { cols, blocks, bottom, roomHeight, top, maxRows, signature: JSON.stringify({ cols, roomHeight, blocks }) };
  }

  // free cubicle area below the shorter teams of each band
  function holesIn(plan) {
    const bands = new Map();
    for (const block of plan.blocks) bands.set(block.y, [...(bands.get(block.y) || []), block]);
    let holes = 0;
    for (const blocks of bands.values()) {
      const deepest = Math.max(...blocks.map((block) => block.rows));
      for (const block of blocks) holes += (deepest - block.rows) * block.cols;
    }
    return holes;
  }

  function planForAspect(agents, memory, aspect) {
    // try widths and depths on a copy of the seat memory; only the chosen plan may change it
    let best = null;
    let bestScale = 0;
    for (const maxRows of MAX_ROWS_CHOICES) {
      // the seats a team gets depend on the depth only, not on the width, so one copy per depth will do
      const trial = structuredClone(memory);
      for (let cols = MIN_COLS; cols <= MAX_COLS; cols += 2) {
        const draft = planSpaces(agents, trial, cols, ROOM_HEIGHTS[0], maxRows);
        const roomHeight = roomHeightFor(draft.bottom - draft.top);
        const plan = planSpaces(agents, trial, cols, roomHeight, maxRows);
        // an office with room for fewer than MIN_PODS pods counts as 12 % smaller, so a small team
        // keeps its pods unless leaving them out makes the office clearly bigger on screen; counting
        // pods is the expensive part, so it is skipped for plans that can't win anyway
        const rawScale = Math.min(aspect / cols, 1 / (plan.bottom + 2));
        if (best && rawScale < bestScale * (1 - 1e-6)) continue;
        const podsFit = podSpots(plan, plan.bottom + 2, agents.length).length >= Math.min(MIN_PODS, podsFor(agents.length));
        const fitScale = rawScale * (podsFit ? 1 : 0.88);
        const tie = best && Math.abs(fitScale - bestScale) <= bestScale * 1e-6;
        if (!best || fitScale > bestScale * (1 + 1e-6) || (tie && holesIn(plan) <= holesIn(best))) {
          best = plan;
          bestScale = Math.max(bestScale, fitScale);
        }
      }
    }
    return planSpaces(agents, memory, best.cols, best.roomHeight, best.maxRows);
  }

  function assignSeats(group, memory, maxRows) {
    const space = memory[group.id] || { capacity: 0 };
    memory[group.id] = space;
    delete space.slots; // seats remembered by earlier versions
    // Desks follow Herdr's tab order without gaps, the way Herdr numbers its tabs: a tab moved in
    // Herdr moves its desk, and when tabs close the ones behind them move up. An agent keeps its
    // name, which belongs to its terminal, not to its desk.
    // A team grows and shrinks in whole rows of desks: with at least one free desk, rounded up to a
    // full row. So a new or closed tab only rearranges the office when a row fills up or empties,
    // and each team is a full rectangle.
    const needed = group.keys.length + RESERVED_DESKS;
    const fullRows = (count) => Math.ceil(count / columnsFor(count, maxRows)) * columnsFor(count, maxRows);
    // keep the size while it has room and at most one whole row stands empty (room for new tabs
    // that saves rearranging the office), else take the smallest size that fits
    const keeps =
      space.capacity >= needed &&
      space.capacity === fullRows(space.capacity) &&
      space.capacity - group.keys.length < 2 * columnsFor(space.capacity, maxRows);
    if (!keeps) space.capacity = fullRows(needed);
    const seats = new Array(space.capacity).fill(null);
    group.keys.forEach((key, index) => {
      seats[index] = key;
    });
    return seats;
  }

  function buildWorld(plan = planSpaces([])) {
    const rows = plan.bottom + 2;
    const COLS = plan.cols;
    // my office and the meeting room at most MAX_ROOM_WIDTH wide: their furniture doesn't grow, the
    // lounge does (it fills with tables for the agents)
    const ROOM = Math.min(MAX_ROOM_WIDTH, Math.max(MIN_ROOM_WIDTH, Math.round(COLS / (2 + GOLDEN))));
    const H = plan.roomHeight; // row of the wall below the rooms
    const TOP = plan.top;
    const OFFICE_RIGHT = ROOM - 1;
    const MEETING_LEFT = COLS - ROOM;
    const O = Math.floor((ROOM - 13) / 2);
    const M = MEETING_LEFT + Math.floor((ROOM - 14) / 2) - 32;
    const OFFICE_DOOR = { x: 6 + O, y: H };
    const OY = Math.floor((H - ROOM_HEIGHTS[0]) / 2); // taller rooms: furniture moves to the middle
    // My office: the legend rug lies bottom left, my desk stands in the middle of the part to its
    // right, so a visitor's name tag in front of the desk never covers the legend and the "Me" badge
    // above my chair stays clear of the room name in the middle of the wall.
    const LEGEND_X = 1 + Math.floor(O / 2);
    const BOSS_X = Math.round((LEGEND_X + 7 + OFFICE_RIGHT - 1) / 2);
    const BOSS_CHAIR = { x: BOSS_X, y: 3 + OY };
    const VISITOR_SPOT = { x: BOSS_X, y: 5 + OY };
    const MEETING_DOOR = { x: 38 + M, y: H };
    const grid = Array.from({ length: rows }, () => new Array(COLS).fill(FLOOR));
    const decor = [];

    const set = (x, y, type) => {
      if (y >= 0 && y < rows && x >= 0 && x < COLS) grid[y][x] = type;
    };
    const wallRect = (x0, y0, x1, y1) => {
      for (let x = x0; x <= x1; x++) {
        set(x, y0, WALL);
        set(x, y1, WALL);
      }
      for (let y = y0; y <= y1; y++) {
        set(x0, y, WALL);
        set(x1, y, WALL);
      }
    };
    const place = (kind, x, y, w = 1, h = 1, blocking = true) => {
      decor.push({ kind, x, y, w, h });
      if (blocking) for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) set(x + dx, y + dy, DECOR);
    };
    // three kinds of plant (see PLANT_LEAFY and friends in sprites.js), so they don't read as a pattern
    const plant = (x, y, variant) => {
      place('plant', x, y);
      decor[decor.length - 1].variant = variant;
    };

    wallRect(0, 0, COLS - 1, rows - 1);
    wallRect(0, 0, OFFICE_RIGHT, H);
    wallRect(MEETING_LEFT, 0, COLS - 1, H);
    set(OFFICE_DOOR.x, OFFICE_DOOR.y, FLOOR);
    set(OFFICE_DOOR.x + 1, OFFICE_DOOR.y, FLOOR);
    set(MEETING_DOOR.x, MEETING_DOOR.y, FLOOR);
    set(MEETING_DOOR.x + 1, MEETING_DOOR.y, FLOOR);
    const entrance = { x: COLS / 2, y: rows - 1 };
    set(entrance.x, entrance.y, FLOOR);
    set(entrance.x - 1, entrance.y, FLOOR);

    for (let x = BOSS_X - 2; x <= BOSS_X + 2; x++) set(x, 4 + OY, DESK);
    const bossDesk = { x: BOSS_X - 2, y: 4 + OY, w: 5 };
    place('shelf', 1, 1, 3, 1);
    plant(OFFICE_RIGHT - 1, 1, 0);
    plant(OFFICE_RIGHT - 1, H - 1, 2);
    place('sofa', LEGEND_X, 3 + OY, 2, 2);
    decor[decor.length - 1].back = 'left';
    decor.push({ kind: 'rug', legend: true, x: LEGEND_X, y: 7 + OY, w: 7, h: 3 });

    const meetingTable = { x: 35 + M, y: 4 + OY, w: 8, h: 3 };
    for (let x = meetingTable.x; x < meetingTable.x + meetingTable.w; x++) for (let y = meetingTable.y; y <= meetingTable.y + 2; y++) set(x, y, TABLE);
    const meetingSeats = [];
    for (let x = meetingTable.x; x < meetingTable.x + meetingTable.w; x++) {
      meetingSeats.push({ x, y: 3 + OY, face: 'down', seat: true }, { x, y: 7 + OY, face: 'up', seat: true });
    }
    meetingSeats.push({ x: 34 + M, y: 5 + OY, face: 'right', seat: true }, { x: 43 + M, y: 5 + OY, face: 'left', seat: true });
    place('whiteboard', 36 + M, 1, 6, 1);
    plant(33 + M, H - 1, 2);
    plant(44 + M, H - 1, 2);

    const LL = OFFICE_RIGHT + 1;
    const LR = MEETING_LEFT - 1;
    const C = Math.round(COLS / 2);
    const loungeChairs = [];
    // where agents take a break, spaced so name tags don't overlap; stools, armchairs and beanbags stay walkable
    const loungeSeats = [];
    place('counter', LL + 1, 1, 6, 1);
    place('fridge', LL + 7, 1);
    place('island', LL + 2, 4, 4, 1);
    for (let x = LL + 2; x <= LL + 5; x++) {
      place('stool', x, 5, 1, 1, false);
      if (x === LL + 2) loungeSeats.push({ x, y: 5, face: 'up', seat: true, group: 'bar' });
    }
    for (const tableX of [LL + 2, LL + 6]) {
      place('cafetable', tableX, 8);
      loungeChairs.push({ x: tableX - 1, y: 8, face: 'right' }, { x: tableX + 1, y: 8, face: 'left' });
    }
    decor.push({ kind: 'rug', poster: true, x: C - 4, y: 4, w: 8, h: 3 });

    place('sofa', C - 2, 3, 4, 1);
    place('sofa', C - 2, 7, 4, 1);
    decor[decor.length - 1].back = 'bottom';
    place('armchair', C - 6, 5, 1, 1, false);
    decor[decor.length - 1].back = 'left';
    place('armchair', C + 5, 5, 1, 1, false);
    decor[decor.length - 1].back = 'right';
    loungeSeats.push({ x: C - 6, y: 5, face: 'right', seat: true, group: 'armchair-left' }, { x: C + 5, y: 5, face: 'left', seat: true, group: 'armchair-right' });
    place('cabinet', LR - 6, 1);
    place('cabinet', LR - 5, 1);
    place('cabinet', LR - 4, 1);
    decor.push({ kind: 'corkboard', x: LR - 6, y: 0, w: 3, h: 1 });
    place('watercooler', LR - 1, 1);
    place('beanbag', LR - 4, 7, 1, 1, false);
    place('beanbag', LR - 2, 8, 1, 1, false);
    loungeSeats.push({ x: LR - 4, y: 7, face: 'down', seat: true, group: 'beanbags' }, { x: LR - 2, y: 8, face: 'down', seat: true, group: 'beanbags' });
    // a small table for two in the corner by the cabinets
    place('cafetable', LR - 3, 4);
    loungeChairs.push({ x: LR - 4, y: 4, face: 'right' }, { x: LR - 2, y: 4, face: 'left' });
    plant(LL, 9, 2);
    plant(LR, 9, 2);
    // as many lounge seats as there are agents (at most LOUNGE_MAX_SEATS), so a small office keeps its open lounge
    const agentCount = plan.blocks.reduce((sum, block) => sum + block.members.filter(Boolean).length, 0);
    const extraLoungeChairs = fillLoungeWithTables(LL, LR, C, decor, [...loungeChairs, ...loungeSeats], place, agentCount, H);
    for (let x = LL; x <= LR; x++) if (x !== C - 1 && x !== C) set(x, H, WALL);

    const desks = [];
    const deskByKey = new Map();
    const spaceAreas = [];
    const partitions = [];
    const blockedEdges = new Set();
    const block = (x1, y1, x2, y2) => {
      blockedEdges.add(`${x1},${y1}|${x2},${y2}`);
      blockedEdges.add(`${x2},${y2}|${x1},${y1}`);
    };
    for (const teamBlock of plan.blocks) {
      spaceAreas.push({
        id: teamBlock.id,
        label: teamBlock.label,
        colorIndex: teamBlock.colorIndex,
        x: teamBlock.x,
        y: teamBlock.y,
        w: teamBlock.cols * SLOT_W,
        h: teamBlock.rows * SLOT_H,
      });
      teamBlock.members.forEach((key, index) => {
        const col = index % teamBlock.cols;
        const top = teamBlock.y + Math.floor(index / teamBlock.cols) * SLOT_H;
        const x = teamBlock.x + 1 + col * SLOT_W;
        const y = top + 1;
        set(x, y, DESK);
        set(x + 1, y, DESK);
        const desk = { x, y, ownerKey: key, chair: { x: x + 1, y: y + 1, face: 'up', seat: true } };
        desks.push(desk);
        if (key) deskByKey.set(key, desk);

        for (const column of [x - 1, x, x + 1, x + 2]) block(column, top - 1, column, top);
        partitions.push({ kind: 'back', x: (x - 1) * TILE + 6, y: top * TILE + 6, w: 4 * TILE - 8 });
        const hasRightNeighbour = col < teamBlock.cols - 1 && index < teamBlock.members.length - 1;
        if (hasRightNeighbour) {
          for (const rowY of [top, y]) block(x + 3, rowY, x + 4, rowY);
          partitions.push({ kind: 'divider', x: (x + 4) * TILE - 2, y: top * TILE + 6, h: (y + 1) * TILE - 2 - (top * TILE + 6) });
        }
      });
    }
    const pods = buildMeetingPods(plan, rows, set, agentCount);
    placeHelpRugs(decor, spaceAreas, pods, COLS, rows);
    // plants in the same rhythm along both side walls of the open space (every eighth row, the two
    // kinds alternating, mirrored left and right) and at both ends of the hall, wherever they block
    // neither a team, a meeting pod, a rug nor the way along the wall
    const busy = (x, y) =>
      grid[y][x] !== FLOOR ||
      spaceAreas.some((area) => x >= area.x - 1 && x <= area.x + area.w && y >= area.y - 2 && y <= area.y + area.h) ||
      decor.some((item) => x >= item.x && x < item.x + (item.w || 1) && y >= item.y && y < item.y + (item.h || 1));
    for (let y = TOP + 7, index = 0; y < rows - 2; y += 8, index++) {
      for (const x of [1, COLS - 2]) if (!busy(x, y)) plant(x, y, index % 2);
    }
    for (const x of [1, COLS - 2]) if (!busy(x, H + 2)) plant(x, H + 2, 1);

    // waiting chairs along the hall wall right of my office door, up to the lounge door;
    // when they are all taken, further agents stand in the second lane
    const queueChairs = [];
    for (let x = OFFICE_DOOR.x + 3; x <= C - 3; x += 2) queueChairs.push({ x, y: H + 1, face: 'down', seat: true });
    const queueSpots = [...queueChairs];
    for (let x = OFFICE_DOOR.x + 4; queueSpots.length < 24; x += 2) queueSpots.push({ x, y: H + 2, face: 'left' });

    return {
      cols: COLS,
      roomWidth: ROOM,
      roomHeight: H,
      openTop: TOP,
      rows,
      grid,
      decor,
      desks,
      deskByKey,
      spaceAreas,
      partitions,
      blockedEdges,
      signature: plan.signature,
      bossDesk,
      meetingTable,
      meetingSeats,
      meetingRooms: [
        { id: 'main', shared: true, seats: meetingSeats, center: { x: meetingTable.x + meetingTable.w / 2, y: meetingTable.y + 1 } },
        ...pods,
      ],
      pods,
      signs: [
        { text: window.I18n.t('roomOffice'), x: ROOM / 2, y: 0.5 },
        { text: window.I18n.t('roomMeeting'), x: (MEETING_LEFT + COLS) / 2, y: 0.5 },
        { text: window.I18n.t('roomLounge'), x: COLS / 2, y: 0.5 },
      ],
      queueSpots,
      entrance,
      bossChair: { ...BOSS_CHAIR, face: 'down', seat: true, boss: true },
      chairs: [
        ...desks.map((desk) => desk.chair),
        ...meetingSeats,
        ...pods.flatMap((pod) => pod.seats),
        ...loungeChairs,
        ...extraLoungeChairs,
        ...queueChairs,
        { ...BOSS_CHAIR, face: 'down', seat: true, boss: true },
      ],
      // the chairs come in pairs at small tables; each pair is a group that sits together
      loungeSeats: loungeChairs
        .map((chair, index) => ({ ...chair, seat: true, group: `table-${index >> 1}` }))
        .concat(loungeSeats, extraLoungeChairs)
        .map((seat) => ({ ...seat, compactLabel: true })),
      visitorSpot: { ...VISITOR_SPOT, face: 'up' },
      zoneAt,
    };
  }

  const POD_CELL_W = 7;
  const POD_CELL_H = 6;

  // A big office gets a big lounge: its free floor fills with small round tables for four, side by
  // side in rows of three tiles (rows 2–4, 6–8, … as the room height allows, keeping rows 1, 5, 9, …
  // and the way to the door free), until the lounge seats up to LOUNGE_MAX_SEATS agents.
  const LOUNGE_MAX_SEATS = 60;

  function fillLoungeWithTables(left, right, centre, decor, seats, place, agentCount, wallRow) {
    const wanted = Math.min(LOUNGE_MAX_SEATS, agentCount);
    const taken = new Set();
    for (const item of decor) {
      for (let dy = 0; dy < (item.h || 1); dy++) for (let dx = 0; dx < (item.w || 1); dx++) taken.add(`${item.x + dx},${item.y + dy}`);
    }
    for (const seat of seats) taken.add(`${seat.x},${seat.y}`);
    const isFree = (x, y) => x > left && x < right && !taken.has(`${x},${y}`) && !(x >= centre - 2 && x <= centre + 1 && y >= wallRow - 2);
    let total = seats.length;
    const chairs = [];
    const tableRows = [];
    for (let row = 3; row + 1 <= wallRow - 1; row += 4) tableRows.push(row); // 3, 7, 11, 15 as the room allows
    for (const tableY of tableRows) {
      for (let tableX = left + 2; tableX <= right - 2 && total < wanted && total + 4 <= LOUNGE_MAX_SEATS; tableX += 1) {
        let fits = true;
        for (let x = tableX - 1; x <= tableX + 1 && fits; x++) {
          for (let y = tableY - 1; y <= tableY + 1 && fits; y++) fits = isFree(x, y);
        }
        if (!fits) continue;
        place('cafetable', tableX, tableY);
        const group = `lounge-table-${tableX}-${tableY}`;
        chairs.push(
          { x: tableX - 1, y: tableY, face: 'right', seat: true, group },
          { x: tableX + 1, y: tableY, face: 'left', seat: true, group },
          { x: tableX, y: tableY - 1, face: 'down', seat: true, group },
          { x: tableX, y: tableY + 1, face: 'up', seat: true, group },
        );
        total += 4;
        for (let x = tableX - 1; x <= tableX + 1; x++) for (let y = tableY - 1; y <= tableY + 1; y++) taken.add(`${x},${y}`);
        tableX += 2; // the next table right next to it; chairs are walkable, the rows in between stay free
      }
    }
    return chairs;
  }

  // Shortcut rugs go on the bottom strip wherever no team area or meeting pod is; the ones that
  // don't fit are left out (the shortcuts are also in the Help menu).
  const HELP_RUG_ORDER = ['walk', 'agents', 'view', 'terminals'];
  const HELP_RUG_W = 7;

  function placeHelpRugs(decor, spaceAreas, pods, cols, rows) {
    const top = rows - 4;
    const blocked = [
      ...spaceAreas.map((area) => ({ x0: area.x - 1, x1: area.x + area.w, y0: area.y - 1, y1: area.y + area.h })),
      ...pods.map((pod) => {
        const [x0, y0] = pod.id.split('-').slice(1).map(Number);
        return { x0, x1: x0 + POD_CELL_W - 1, y0, y1: y0 + POD_CELL_H - 1 };
      }),
    ];
    const free = (x) => !blocked.some((area) => x >= area.x0 && x <= area.x1 && top <= area.y1 && top + 2 >= area.y0);
    // first choice: all four as one group centred on the entrance
    const span = HELP_RUG_ORDER.length * (HELP_RUG_W + 1) - 1;
    const start = Math.round(cols / 2 - span / 2);
    if (start >= 1 && start + span - 1 <= cols - 3 && [...Array(span).keys()].every((dx) => free(start + dx))) {
      HELP_RUG_ORDER.forEach((help, index) => decor.push({ kind: 'rug', help, x: start + index * (HELP_RUG_W + 1), y: top, w: HELP_RUG_W, h: 3 }));
      return;
    }
    const rugs = [...HELP_RUG_ORDER];
    let x = 1;
    while (rugs.length && x + HELP_RUG_W - 1 <= cols - 3) {
      const clash = [...Array(HELP_RUG_W).keys()].find((dx) => !free(x + dx));
      if (clash !== undefined) {
        x += clash + 1;
        continue;
      }
      decor.push({ kind: 'rug', help: rugs.shift(), x, y: top, w: HELP_RUG_W, h: 3 });
      x += HELP_RUG_W + 1;
    }
  }

  // one pod per six agents, at least three and at most eight; more stood empty and made the open
  // space look like a pattern
  const MIN_PODS = 3;
  const podsFor = (agentCount) => Math.min(8, Math.max(MIN_PODS, Math.ceil(agentCount / 6)));

  // where the pods of a plan go (no side effects, so planning can count them)
  function podSpots(plan, rows, agentCount) {
    const taken = plan.blocks.map((teamBlock) => ({
      x0: teamBlock.x - 1,
      y0: teamBlock.y - 1,
      x1: teamBlock.x + teamBlock.cols * SLOT_W,
      y1: teamBlock.y + teamBlock.rows * SLOT_H,
    }));
    // Same margins as the teams (OPEN_SPACE_LEFT on the left, mirrored on the right). The places a pod
    // fits lie on one grid of cells, so the pods of a group line up in rows and columns.
    const left = OPEN_SPACE_LEFT;
    const right = plan.cols - 1 - OPEN_SPACE_LEFT; // last column a pod's glass may use
    const bottom = rows - 2;
    const freeTile = (x, y0) => x >= left && x <= right && !taken.some((area) => x >= area.x0 && x <= area.x1 && y0 <= area.y1 && y0 + POD_CELL_H - 1 >= area.y0);
    const fits = (x0, y0) => [...Array(POD_CELL_W - 1).keys()].every((dx) => freeTile(x0 + dx, y0));
    const spots = [];
    for (let y0 = plan.top; y0 + POD_CELL_H <= bottom; y0 += POD_CELL_H) {
      for (let x0 = left; x0 + POD_CELL_W - 2 <= right; x0 += POD_CELL_W) if (fits(x0, y0)) spots.push({ x: x0, y: y0 });
    }
    if (!spots.length) return [];
    // Of all the places a pod would fit, take the wanted number as one group: starting at the place
    // with the most other places close by (ties: the one nearer the entrance), it grows only into
    // neighbouring places, the ones nearest to its start first; with none left it stays smaller.
    const wanted = podsFor(agentCount);
    const near = (a, b) => Math.abs(a.x - b.x) <= 2 * POD_CELL_W && Math.abs(a.y - b.y) <= 2 * POD_CELL_H;
    const toEntrance = (spot) => Math.hypot(spot.x + 3 - plan.cols / 2, spot.y + 3 - rows);
    let anchor = null;
    let best = -1;
    for (const spot of spots) {
      const score = spots.filter((other) => near(spot, other)).length;
      if (score > best || (score === best && toEntrance(spot) < toEntrance(anchor))) {
        anchor = spot;
        best = score;
      }
    }
    const neighbours = (a, b) =>
      (a.y === b.y && Math.abs(a.x - b.x) === POD_CELL_W) || (a.x === b.x && Math.abs(a.y - b.y) === POD_CELL_H);
    const fromAnchor = (spot) => Math.hypot(spot.x - anchor.x, spot.y - anchor.y);
    const chosen = [anchor];
    while (chosen.length < wanted) {
      const next = spots
        .filter((spot) => !chosen.includes(spot) && chosen.some((taken) => neighbours(spot, taken)))
        .sort((a, b) => fromAnchor(a) - fromAnchor(b))[0];
      if (!next) break;
      chosen.push(next);
    }
    // then the whole group moves sideways (as far as every pod still fits) to the middle of the free
    // stretch it stands in, in the row of its anchor
    let stretchLeft = anchor.x;
    while (freeTile(stretchLeft - 1, anchor.y)) stretchLeft--;
    let stretchRight = anchor.x + POD_CELL_W - 2;
    while (freeTile(stretchRight + 1, anchor.y)) stretchRight++;
    const groupLeft = Math.min(...chosen.map((spot) => spot.x));
    const groupRight = Math.max(...chosen.map((spot) => spot.x)) + POD_CELL_W - 2;
    let shift = 0;
    for (let dx = -POD_CELL_W; dx <= POD_CELL_W; dx++) {
      if (!chosen.every((spot) => fits(spot.x + dx, spot.y))) continue;
      const off = (d) => Math.abs(groupLeft + d - stretchLeft - (stretchRight - groupRight - d));
      if (off(dx) < off(shift) || !chosen.every((spot) => fits(spot.x + shift, spot.y))) shift = dx;
    }
    return chosen.map((spot) => ({ x: spot.x + shift, y: spot.y }));
  }

  function buildMeetingPods(plan, rows, set, agentCount) {
    return podSpots(plan, rows, agentCount).map((spot) => buildPod(spot.x, spot.y, set));
  }

  function buildPod(x0, y0, set) {
    const x1 = x0 + 5;
    const y1 = y0 + 4;
    for (let x = x0; x <= x1; x++) {
      set(x, y0, GLASS);
      set(x, y1, GLASS);
    }
    for (let y = y0; y <= y1; y++) {
      set(x0, y, GLASS);
      set(x1, y, GLASS);
    }
    const door = { x: x0 + 2, y: y1 };
    set(door.x, door.y, FLOOR);
    set(x0 + 2, y0 + 2, TABLE);
    set(x0 + 3, y0 + 2, TABLE);
    const seats = [
      { x: x0 + 2, y: y0 + 1, face: 'down', seat: true },
      { x: x0 + 3, y: y0 + 1, face: 'down', seat: true },
      { x: x0 + 1, y: y0 + 2, face: 'right', seat: true },
      { x: x0 + 4, y: y0 + 2, face: 'left', seat: true },
      { x: x0 + 3, y: y0 + 3, face: 'up', seat: true },
      { x: x0 + 1, y: y0 + 3, face: 'up', seat: true },
    ];
    return {
      id: `pod-${x0}-${y0}`,
      shared: false,
      seats,
      center: { x: x0 + 2.5, y: y0 + 2 },
      table: { x: x0 + 2, y: y0 + 2, w: 2, h: 1 },
      area: { x: x0, y: y0, w: 6, h: 5 },
    };
  }

  function zoneAt(x, y) {
    if (x < this.roomWidth && y <= this.roomHeight) return 'office';
    if (x >= this.cols - this.roomWidth && y <= this.roomHeight) return 'meeting';
    if (y <= this.roomHeight) return 'lounge';
    if (y <= this.openTop - 1) return 'hall';
    return 'open';
  }

  function walkable(world, x, y) {
    return y >= 0 && y < world.rows && x >= 0 && x < world.cols && world.grid[y][x] === FLOOR;
  }

  function crossesPartition(world, x1, y1, x2, y2) {
    return world.blockedEdges.has(`${x1},${y1}|${x2},${y2}`);
  }

  function findPath(world, from, to) {
    const start = { x: Math.round(from.x), y: Math.round(from.y) };
    const key = (p) => p.y * world.cols + p.x;
    const goalKey = key(to);
    const previous = new Map([[key(start), null]]);
    const queue = [start];
    while (queue.length) {
      const current = queue.shift();
      if (key(current) === goalKey) {
        const path = [];
        for (let node = current; node; node = previous.get(key(node))) path.unshift(node);
        return path;
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const next = { x: current.x + dx, y: current.y + dy };
        const nextKey = key(next);
        if (previous.has(nextKey)) continue;
        if (nextKey !== goalKey && !walkable(world, next.x, next.y)) continue;
        if (crossesPartition(world, current.x, current.y, next.x, next.y)) continue;
        previous.set(nextKey, current);
        queue.push(next);
      }
    }
    return [start, to];
  }

  window.World = { TILE, FLOOR, WALL, DESK, TABLE, DECOR, GLASS, SPACE_COLORS, planSpaces, planForAspect, buildWorld, walkable, crossesPartition, findPath };
})();
