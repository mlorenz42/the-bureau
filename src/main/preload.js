const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('office', {
  // the path of a file dropped onto the window (pages cannot read it themselves since Electron 32)
  pathForFile: (file) => webUtils.getPathForFile(file),
  lang: ipcRenderer.sendSync('i18n:lang'),
  getAgents: () => ipcRenderer.invoke('agents:get'),
  moveSpace: (moved, target, side) => ipcRenderer.invoke('space:move', { moved, target, side }),
  moveTab: (moved, target, side) => ipcRenderer.invoke('tab:move', { moved, target, side }),
  moveTabToSpace: (moved, space, target, side) => ipcRenderer.invoke('tab:move-to-space', { moved, space, target, side }),
  getTerminalFont: () => ipcRenderer.invoke('terminal:font'),
  getFollowFocus: () => ipcRenderer.invoke('follow-focus:get'),
  onFollowFocus: (callback) => subscribe('follow-focus', callback),
  getAnimations: () => ipcRenderer.invoke('animations:get'),
  getShowTimes: () => ipcRenderer.invoke('show-times:get'),
  onShowTimes: (callback) => subscribe('show-times', callback),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onTheme: (callback) => subscribe('theme', callback),
  getTerminalFontSize: () => ipcRenderer.invoke('terminal-font-size:get'),
  saveTerminalFontSize: (size) => ipcRenderer.send('terminal-font-size:set', size),
  onTerminalFont: (callback) => subscribe('terminal-font', callback),
  onAnimations: (callback) => subscribe('animations', callback),
  onAgents: (callback) => subscribe('agents', callback),
  onBubble: (callback) => subscribe('bubble', callback),
  onError: (callback) => subscribe('herdr-error', callback),
  openTerminal: (kind, cols, rows) => ipcRenderer.invoke('pty:open', { kind, cols, rows }),
  focusAgent: (paneId) => ipcRenderer.send('herdr:focus', { paneId }),
  writeTerminal: (id, data) => ipcRenderer.send('pty:input', { id, data }),
  resizeTerminal: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
  closeTerminal: (id) => ipcRenderer.send('pty:close', { id }),
  onTerminalData: (callback) => subscribe('pty:data', callback),
  onTerminalExit: (callback) => subscribe('pty:exit', callback),
  onShellCommand: (callback) => subscribe('shell:command', callback),
  onLayoutCommand: (callback) => subscribe('layout:command', callback),
  reportLayout: (state) => ipcRenderer.send('layout:state', state),
});
