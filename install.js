(() => {
  const banner = document.getElementById('pwa-install-banner');
  if (!banner || !/Android/i.test(navigator.userAgent)) return;

  const installButton = document.getElementById('pwa-install-button');
  const dismissButton = document.getElementById('pwa-install-dismiss');
  const message = document.getElementById('pwa-install-message');
  const dismissedUntilKey = 'pcspk-install-dismissed-until';
  const isInstalled = () =>
    window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isDismissed = () =>
    Number(localStorage.getItem(dismissedUntilKey) || 0) > Date.now();
  let installPrompt = null;

  if (isInstalled()) return;

  window.addEventListener('beforeinstallprompt', event => {
    if (isInstalled()) return;
    event.preventDefault();
    if (isDismissed()) return;
    installPrompt = event;
    installButton.hidden = false;
    installButton.disabled = false;
    installButton.textContent = 'Install';
    message.textContent = 'Add it to your home screen for one-tap listening.';
    banner.hidden = false;
  });

  installButton.addEventListener('click', async () => {
    if (!installPrompt) return;

    const prompt = installPrompt;
    installPrompt = null;
    installButton.disabled = true;
    banner.setAttribute('aria-busy', 'true');

    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      if (outcome === 'dismissed') {
        localStorage.setItem(dismissedUntilKey, String(Date.now() + 7 * 24 * 60 * 60 * 1000));
      }
      banner.hidden = true;
    } catch (error) {
      console.error('Could not open the PWA install prompt:', error);
      message.textContent = 'Could not open the install prompt. Try your browser menu.';
      installButton.hidden = true;
    } finally {
      banner.removeAttribute('aria-busy');
    }
  });

  dismissButton.addEventListener('click', () => {
    localStorage.setItem(dismissedUntilKey, String(Date.now() + 7 * 24 * 60 * 60 * 1000));
    banner.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    localStorage.removeItem(dismissedUntilKey);
    banner.hidden = true;
  });
})();
