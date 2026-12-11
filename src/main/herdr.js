const { execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const os = require('os');

// An app started from the Finder gets neither HERDR_BIN nor the shell's PATH, so check the usual places too.
function findHerdr() {
  if (process.env.HERDR_BIN) return process.env.HERDR_BIN;
  const candidates = [
    ...(process.env.PATH || '').split(':').filter(Boolean).map((dir) => path.join(dir, 'herdr')),
    path.join(os.homedir(), '.local', 'bin', 'herdr'),
    '/opt/homebrew/bin/herdr',
    '/usr/local/bin/herdr',
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || 'herdr';
}

const HERDR = findHerdr();

function herdr(...args) {
  return new Promise((resolve, reject) => {
    execFile(HERDR, args, { timeout: 5000, maxBuffer: 10 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(new Error(`herdr ${args.join(' ')}: ${error.message}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout).result);
      } catch (parseError) {
        reject(new Error(`herdr ${args.join(' ')}: ${parseError.message}`));
      }
    });
  });
}

async function pollHerdr() {
  const [agentList, tabList, workspaceList] = await Promise.all([
    herdr('agent', 'list'),
    herdr('tab', 'list'),
    herdr('workspace', 'list'),
  ]);
  const tabs = new Map(tabList.tabs.map((tab) => [tab.tab_id, tab]));
  // a moved tab keeps its number, only its place in the list tells where it is now
  const placeInSpace = new Map();
  const tabPlace = new Map(tabList.tabs.map((tab) => {
    placeInSpace.set(tab.workspace_id, (placeInSpace.get(tab.workspace_id) || 0) + 1);
    return [tab.tab_id, placeInSpace.get(tab.workspace_id)];
  }));
  const spaces = new Map(workspaceList.workspaces.map((workspace) => [workspace.workspace_id, workspace]));
  return agentList.agents
    .map((herdrAgent) => toAgent(herdrAgent, tabs.get(herdrAgent.tab_id), tabPlace.get(herdrAgent.tab_id), spaces.get(herdrAgent.workspace_id)))
    .map(withFakeStatus);
}

const FAKE_STATUS = Object.fromEntries(
  (process.env.OFFICE_FAKE_STATUS || '').split(',').filter(Boolean).map((pair) => pair.split('=')),
);

function withFakeStatus(agent) {
  return FAKE_STATUS[agent.paneId] ? { ...agent, status: FAKE_STATUS[agent.paneId] } : agent;
}

function toAgent(herdrAgent, tab, tabPlace, space) {
  return {
    sessionId: herdrAgent.agent_session?.value || null,
    terminalId: herdrAgent.terminal_id,
    paneId: herdrAgent.pane_id,
    workspaceId: herdrAgent.workspace_id,
    tabId: herdrAgent.tab_id,
    kind: herdrAgent.agent,
    status: herdrAgent.agent_status || 'unknown',
    focused: Boolean(herdrAgent.focused),
    task: tab?.label || herdrAgent.terminal_title_stripped || herdrAgent.cwd,
    tabNumber: tabPlace ?? 0,
    space: space?.label || herdrAgent.workspace_id,
    spaceNumber: space?.number ?? 0,
    cwd: herdrAgent.cwd,
  };
}

const SOCKET = process.env.HERDR_SOCKET || path.join(os.homedir(), '.config', 'herdr', 'herdr.sock');
const STRUCTURE_EVENTS = [
  'workspace.created', 'workspace.renamed', 'workspace.moved', 'workspace.reordered', 'workspace.closed', 'workspace.focused',
  'tab.created', 'tab.closed', 'tab.renamed', 'tab.moved', 'tab.focused',
  'pane.created', 'pane.closed', 'pane.moved', 'pane.exited', 'pane.agent_detected', 'pane.focused',
];
const RECONNECT_MS = 3000;

const REQUEST_TIMEOUT_MS = 3000;

// one connection per request, so a reply never mixes with the events of the watcher's connection
function herdrRequest(method, params) {
  return new Promise((resolve, reject) => {
    const connection = net.createConnection(SOCKET);
    let buffer = '';
    const fail = (error) => {
      connection.destroy();
      reject(error);
    };
    connection.setTimeout(REQUEST_TIMEOUT_MS, () => fail(new Error(`herdr ${method}: no answer`)));
    connection.on('connect', () => connection.write(`${JSON.stringify({ id: 'the-bureau-request', method, params })}\n`));
    connection.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      connection.end();
      try {
        const reply = JSON.parse(buffer.slice(0, newline));
        if (reply.error) reject(new Error(`herdr ${method}: ${reply.error.message}`));
        else resolve(reply.result);
      } catch (error) {
        reject(error);
      }
    });
    connection.on('error', fail);
  });
}

// Herdr's lists also hold spaces and tabs without agents, which the office never shows: "after"
// means directly after the target in Herdr's list, so such an entry keeps its place behind it.
function moveTarget(order, moved, target, side) {
  if (!order.includes(moved) || !order.includes(target) || moved === target) return null;
  const rest = order.filter((id) => id !== moved);
  const insertAt = rest.indexOf(target) + (side === 'after' ? 1 : 0);
  const result = [...rest.slice(0, insertAt), moved, ...rest.slice(insertAt)];
  return { changed: result.join() !== order.join(), before: rest[insertAt] ?? null };
}

async function moveSpace(moved, target, side) {
  const { workspaces } = await herdr('workspace', 'list');
  const order = [...workspaces].sort((a, b) => a.number - b.number).map((workspace) => workspace.workspace_id);
  const move = moveTarget(order, moved, target, side);
  if (!move) throw new Error(`herdr: no space ${order.includes(moved) ? target : moved}`);
  if (!move.changed) return false;
  await herdrRequest('workspace.move_block', { workspace_ids: [moved], before_workspace_id: move.before });
  return true;
}

async function moveTab(moved, target, side) {
  const space = target.split(':')[0];
  const { tabs } = await herdr('tab', 'list', '--workspace', space);
  const order = tabs.map((tab) => tab.tab_id);
  const move = moveTarget(order, moved, target, side);
  if (!move) throw new Error(`herdr: no tab ${order.includes(moved) ? target : moved} in ${space}`);
  if (!move.changed) return false;
  // insert_index counts in the list before the tab is taken out; the length means the end
  await herdrRequest('tab.move', { tab_id: moved, insert_index: move.before ? order.indexOf(move.before) : order.length });
  return true;
}

// Herdr moves tabs only within their space; across spaces it moves the tab's pane, which keeps its
// process and terminal, into a new tab there, and closes the emptied tab.
async function moveTabToSpace(moved, space, target, side) {
  const [{ panes }, { tabs }] = await Promise.all([herdr('pane', 'list'), herdr('tab', 'list')]);
  const tab = tabs.find((candidate) => candidate.tab_id === moved);
  if (!tab) throw new Error(`herdr: no tab ${moved}`);
  const tabPanes = panes.filter((pane) => pane.tab_id === moved);
  if (tabPanes.length !== 1) throw new Error(`herdr: tab "${tab.label}" has ${tabPanes.length} panes, only a tab with one pane moves to another space`);
  const position = tabs.filter((candidate) => candidate.workspace_id === tab.workspace_id).indexOf(tab) + 1;
  // an unnamed tab shows its position, which passed on would become its fixed name
  const label = tab.label === String(position) ? null : tab.label;
  const { move_result: result } = await herdrRequest('pane.move', {
    pane_id: tabPanes[0].pane_id,
    destination: { type: 'new_tab', workspace_id: space, label },
    focus: false,
  });
  if (target) await moveTab(result.pane.tab_id, target, side);
  return true;
}

function watchHerdr(onChange) {
  let socket = null;
  let panes = [];
  let reconnectTimer = null;

  function connect() {
    clearTimeout(reconnectTimer);
    socket?.destroy();
    const subscriptions = [
      ...STRUCTURE_EVENTS.map((type) => ({ type })),
      ...panes.map((paneId) => ({ type: 'pane.agent_status_changed', pane_id: paneId })),
    ];
    const current = net.createConnection(SOCKET);
    socket = current;
    let buffer = '';
    current.on('connect', () => {
      current.write(`${JSON.stringify({ id: 'the-bureau', method: 'events.subscribe', params: { subscriptions } })}\n`);
    });
    current.on('data', (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line && !line.includes('"subscription_started"')) onChange();
      }
    });
    current.on('error', () => {});
    current.on('close', () => {
      if (socket === current) reconnectTimer = setTimeout(connect, RECONNECT_MS);
    });
  }

  connect();
  return {
    watchPanes(paneIds) {
      const next = [...paneIds].sort();
      if (next.join() === panes.join()) return;
      panes = next;
      connect();
    },
  };
}

module.exports = { pollHerdr, watchHerdr, moveSpace, moveTab, moveTabToSpace, moveTarget, HERDR };
