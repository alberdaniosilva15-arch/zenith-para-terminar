// Notificações locais do sistema (PWA/telemóvel) para eventos de corrida.
// Não substitui o relay WhatsApp: é o aviso imediato quando a app está aberta
// ou em segundo plano no browser.

const NOTIF_TITLE = 'Zenith Ride';

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!notificationsSupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showRideNotification(
  tag: string,
  title: string,
  body: string,
  options?: { url?: string; silent?: boolean },
): void {
  if (!notificationsSupported()) return;
  if (Notification.permission !== 'granted') return;
  try {
    // Dedupe por tag: o mesmo evento não dispara duas vezes (realtime + reload).
    if (typeof sessionStorage !== 'undefined') {
      const key = `zr-notif:${tag}`;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, String(Date.now()));
    }
    const n = new Notification(`${NOTIF_TITLE} · ${title}`, {
      body,
      tag,
      icon: '/logo3d.png',
      badge: '/logo3d.png',
      silent: options?.silent ?? false,
    });
    if (options?.url) {
      n.onclick = () => {
        try {
          window.focus();
          window.location.href = options.url!;
        } catch {
          /* ignore */
        }
      };
    }
  } catch (err) {
    console.warn('[localNotifications] Falha ao mostrar notificação:', err);
  }
}

export function vibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    /* ignore */
  }
}
