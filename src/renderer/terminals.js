/* global window, document, Terminal, FitAddon, ResizeObserver */
(function () {
  // "Terminal Mono" is SF Mono, loaded from its file in styles.css: macOS doesn't expose it by family name.
  let fontFamily = '"Terminal Mono", Menlo, monospace';
  let fontSize = 13;
  let baseFontSize = 13; // from Terminal.app or settings; ⌥⌘0 returns to it
  const MIN_FONT = 8;
  const MAX_FONT = 32;
  const panes = new Set(); // every open terminal, so a size change reaches all of them
  const THEME = {
    background: '#171717',
    foreground: '#ffffff',
    cursor: '#ffffff',
    cursorAccent: '#171717',
    selectionBackground: '#4a4a4a',
    black: '#000000',
    red: '#c23621',
    green: '#25bc24',
    yellow: '#adad27',
    blue: '#492ee1',
    magenta: '#d338d3',
    cyan: '#33bbc8',
    white: '#cbcccd',
    brightBlack: '#818383',
    brightRed: '#fc391f',
    brightGreen: '#31e722',
    brightYellow: '#eaec23',
    brightBlue: '#5833ff',
    brightMagenta: '#f935f8',
    brightCyan: '#14f0f0',
    brightWhite: '#e9ebeb',
  };

  // Backslash every character a shell would treat specially, the way Terminal.app inserts dropped paths
  function shellEscape(path) {
    return path.replace(/[^\p{L}\p{N}_\-.,:/@%+=]/gu, (character) => `\\${character}`);
  }

  const RESIZE_SETTLE_MS = 150;

  // Every pane re-measures its characters when the window lands on a display with another pixel
  // density; the media query only matches the density it was made for, so it is renewed each time.
  const displayWatchers = new Set();
  (function watchDensity() {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', () => {
      for (const remeasure of displayWatchers) remeasure();
      watchDensity();
    }, { once: true });
  })();

  function createPane(kind, host, { label, onExit, onTitle } = {}) {
    const terminal = new Terminal({
      fontFamily,
      fontSize,
      cursorBlink: true,
      allowProposedApi: true,
      macOptionIsMeta: true,
      theme: THEME,
    });
    const fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);

    let ptyId = null;
    let exited = false;

    // Dropping files or folders pastes their paths, escaped and followed by a space, like Terminal.app
    host.addEventListener('dragover', (event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    host.addEventListener('drop', (event) => {
      event.preventDefault();
      const paths = [...event.dataTransfer.files].map((file) => window.office.pathForFile(file)).filter(Boolean);
      if (!paths.length || !ptyId) return;
      terminal.paste(`${paths.map(shellEscape).join(' ')} `);
      terminal.focus();
    });

    // The terminal follows its pane at once, but the program in it (Herdr, the shell) only hears of
    // the new size once it has held for a moment: dragging the window or a divider would otherwise
    // make Herdr redraw dozens of times a second, and it garbled while being dragged across displays.
    let resizeTimer = null;
    let sentSize = '';
    function refit() {
      if (!host.offsetWidth || !host.offsetHeight) return;
      fit.fit();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const size = `${terminal.cols}x${terminal.rows}`;
        if (!ptyId || size === sentSize) return;
        sentSize = size;
        window.office.resizeTerminal(ptyId, terminal.cols, terminal.rows);
      }, RESIZE_SETTLE_MS);
    }

    // On another display the characters can have another width (Retina or not) while the pane keeps
    // its size: measure them again by setting the font size anew, then fit.
    function remeasure() {
      const size = terminal.options.fontSize;
      terminal.options.fontSize = size + 1;
      terminal.options.fontSize = size;
      refit();
    }

    async function start() {
      exited = false;
      if (host.offsetWidth && host.offsetHeight) fit.fit();
      ptyId = await window.office.openTerminal(kind, terminal.cols, terminal.rows);
      sentSize = `${terminal.cols}x${terminal.rows}`;
    }

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && event.key === 'Escape' && event.metaKey) {
        terminal.blur();
        return false;
      }
      return true;
    });
    terminal.onData((data) => {
      if (exited) {
        terminal.reset();
        start();
        return;
      }
      if (ptyId) window.office.writeTerminal(ptyId, data);
    });
    if (onTitle) terminal.onTitleChange(onTitle);
    const unsubscribeData = window.office.onTerminalData(({ id, data }) => {
      if (id === ptyId) terminal.write(data);
    });
    const unsubscribeExit = window.office.onTerminalExit(({ id }) => {
      if (id !== ptyId) return;
      ptyId = null;
      exited = true;
      if (onExit) onExit();
      else terminal.write(`\r\n\x1b[90m${window.I18n.t('terminalExited', { label })}\x1b[0m\r\n`);
    });
    const observer = new ResizeObserver(refit);
    observer.observe(host);
    displayWatchers.add(remeasure);

    start();
    const handle = {
      focus: () => terminal.focus(),
      hasFocus: () => document.activeElement === terminal.textarea,
      refit,
      setFontSize(size) {
        terminal.options.fontSize = size;
        refit();
      },
      dispose() {
        panes.delete(handle);
        observer.disconnect();
        displayWatchers.delete(remeasure);
        clearTimeout(resizeTimer);
        unsubscribeData();
        unsubscribeExit();
        if (ptyId) window.office.closeTerminal(ptyId);
        terminal.dispose();
      },
    };
    panes.add(handle);
    return handle;
  }

  function createShellTabs(container) {
    const bar = container.querySelector('.tabbar');
    const body = container.querySelector('.tabbody');
    const addButton = bar.querySelector('.tab-add');
    addButton.title = window.I18n.t('newTabHint');
    const tabs = [];
    let active = null;
    let counter = 0;

    function render() {
      for (const tab of tabs) {
        tab.button.classList.toggle('active', tab === active);
        tab.host.classList.toggle('hidden', tab !== active);
      }
    }

    function activate(tab, focus = true) {
      active = tab;
      render();
      requestAnimationFrame(() => {
        tab.pane.refit();
        if (focus) tab.pane.focus();
      });
    }

    function add(focus = true) {
      counter += 1;
      const host = document.createElement('div');
      host.className = 'term';
      body.appendChild(host);
      const button = document.createElement('div');
      button.className = 'tab';
      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = `Shell ${counter}`;
      const close = document.createElement('span');
      close.className = 'tab-close';
      close.textContent = '×';
      button.append(title, close);
      bar.insertBefore(button, addButton);
      const tab = { host, button };
      tab.pane = createPane('shell', host, {
        onExit: () => remove(tab),
        onTitle: (text) => {
          title.textContent = text || `Shell ${counter}`;
          button.title = text;
        },
      });
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
        if (event.target === close) remove(tab);
        else activate(tab);
      });
      tabs.push(tab);
      activate(tab, focus);
      return tab;
    }

    function remove(tab) {
      const index = tabs.indexOf(tab);
      if (index < 0) return;
      tabs.splice(index, 1);
      tab.pane.dispose();
      tab.host.remove();
      tab.button.remove();
      if (!tabs.length) {
        add(false);
        return;
      }
      if (active === tab) activate(tabs[Math.min(index, tabs.length - 1)]);
    }

    function cycle(step) {
      if (!active || tabs.length < 2) return;
      const index = (tabs.indexOf(active) + step + tabs.length) % tabs.length;
      activate(tabs[index]);
    }

    addButton.addEventListener('mousedown', (event) => {
      event.preventDefault();
      add();
    });
    add(false);

    return {
      add: () => add(),
      closeActive: () => active && remove(active),
      next: () => cycle(1),
      previous: () => cycle(-1),
      hasFocus: () => tabs.some((tab) => tab.pane.hasFocus()),
    };
  }

  let herdr = { focus() {}, hasFocus: () => false };
  let shell = { add() {}, closeActive() {}, next() {}, previous() {}, hasFocus: () => false };
  async function loadFont() {
    const font = await window.office.getTerminalFont().catch(() => null);
    if (font?.family && !/^SF Mono$/i.test(font.family)) fontFamily = `"${font.family}", Menlo, monospace`;
    if (font?.size > 0) fontSize = font.size;
    baseFontSize = fontSize;
    const chosen = await window.office.getTerminalFontSize().catch(() => null);
    if (chosen >= MIN_FONT && chosen <= MAX_FONT) fontSize = chosen;
    await document.fonts.load(`${fontSize}px ${fontFamily}`);
  }

  // View > Bigger / Smaller Text / Actual Size: Herdr and the shell tabs share one size
  window.office.onTerminalFont((command) => {
    const next = command === 'reset' ? baseFontSize : Math.min(MAX_FONT, Math.max(MIN_FONT, fontSize + (command === 'bigger' ? 1 : -1)));
    if (next === fontSize) return;
    fontSize = next;
    window.office.saveTerminalFontSize(command === 'reset' ? null : fontSize);
    for (const pane of panes) pane.setFontSize(fontSize);
  });

  loadFont().catch(() => {}).finally(() => {
    herdr = createPane('herdr', document.getElementById('herdr-terminal'), { label: 'Herdr' });
    shell = createShellTabs(document.getElementById('shell-pane'));
  });

  window.office.onShellCommand((command) => {
    if (command === 'new') {
      window.Layout.reveal('shell');
      shell.add();
    }
    else if (command === 'close') shell.closeActive();
    else if (command === 'next') shell.next();
    else if (command === 'previous') shell.previous();
  });

  const REFOCUS_GRACE_MS = 1500;
  let lastRequest = { paneId: null, at: 0 };

  window.Terminals = {
    showAgent(agent) {
      if (!agent || !agent.paneId || agent.focused) return;
      const now = performance.now();
      if (lastRequest.paneId === agent.paneId && now - lastRequest.at < REFOCUS_GRACE_MS) return;
      lastRequest = { paneId: agent.paneId, at: now };
      window.office.focusAgent(agent.paneId);
    },
    focusHerdr: () => {
      window.Layout.reveal('herdr');
      herdr.focus();
    },
    hasFocus: () => herdr.hasFocus() || shell.hasFocus(),
  };
})();
