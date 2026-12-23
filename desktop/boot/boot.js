// The desktop boot page (desktop-shell-macos D2, 9.1). It asks the shell for the server's
// one-time session URL and replaces itself with the HUD, or shows why the server didn't start.
// Only this bundled page can call the shell (capabilities/boot.json); the HUD cannot.
'use strict';

(() => {
  const invoke = (cmd, args) => {
    const ipc = (window.__TAURI__ && window.__TAURI__.core) || window.__TAURI_INTERNALS__;
    if (!ipc || typeof ipc.invoke !== 'function') return Promise.reject(new Error('The app shell is unavailable.'));
    return ipc.invoke(cmd, args);
  };
  const $ = (id) => document.getElementById(id);
  const starting = $('starting');
  const failed = $('failed');
  let slowTimer = 0;

  function showStarting() {
    failed.hidden = true;
    starting.hidden = false;
    starting.setAttribute('aria-busy', 'true');
    $('slow').hidden = true;
    clearTimeout(slowTimer);
    slowTimer = setTimeout(() => { $('slow').hidden = false; }, 8000);
    $('starting-title').focus();
  }

  function showFailed(reason) {
    clearTimeout(slowTimer);
    starting.hidden = true;
    starting.setAttribute('aria-busy', 'false');
    failed.hidden = false;
    $('reason').textContent = String(reason || 'Unknown error.');
    $('retry').disabled = false;
    $('failed-title').focus();
  }

  async function boot(command) {
    showStarting();
    try {
      const url = await invoke(command);
      // replace(): Back never returns to the boot page.
      window.location.replace(url);
    } catch (e) {
      showFailed(e && e.message ? e.message : e);
    }
  }

  $('retry').addEventListener('click', () => {
    $('retry').disabled = true;
    boot('retry_start');
  });
  $('logs').addEventListener('click', async () => {
    try {
      const where = await invoke('open_logs');
      $('logs-note').textContent = `Opened ${where}`;
    } catch (e) {
      $('logs-note').textContent = String(e && e.message ? e.message : e);
    }
  });

  boot('get_server_url');
})();
