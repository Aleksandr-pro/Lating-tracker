// Presentation only. Use the screen (not the keyboard-shrunken viewport) to
// identify tablets. Desktop browsers and narrow Android phones keep their UI.
(() => {
  const nativeAndroid = window.Capacitor?.isNativePlatform?.() &&
    window.Capacitor?.getPlatform?.() === 'android';
  const ua = navigator.userAgent || '';
  const mobileTabletPlatform = /Android|iPad/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if ((nativeAndroid || mobileTabletPlatform) &&
      Math.min(screen.width, screen.height) >= 600 && window.innerWidth >= 600) {
    document.documentElement.classList.add('tablet-redesign');
    document.addEventListener('DOMContentLoaded', () => {
      // Preserve the existing refresh-today action on the history screen.
      const history = document.querySelector('#view-history');
      const dates = document.querySelector('.history-days-card');
      if (history && dates && !history.contains(dates)) history.append(dates);
      const refresh = document.querySelector('#refresh-btn');
      const historyHeader = document.querySelector('.history-report-card .section-head');
      if (refresh && historyHeader) {
        refresh.title = 'Обновить сегодняшний отчёт';
        refresh.setAttribute('aria-label', refresh.title);
        historyHeader.append(refresh);
      }
      const header = document.querySelector('.topbar');
      const syncOffset = () => {
        if (header) document.documentElement.style.setProperty(
          '--header-offset', Math.ceil(header.getBoundingClientRect().height) + 'px');
      };
      syncOffset();
      if (header && window.ResizeObserver) new ResizeObserver(syncOffset).observe(header);
      window.addEventListener('resize', syncOffset);
    }, { once: true });
  }
})();
