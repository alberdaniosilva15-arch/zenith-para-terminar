import React, { useState } from 'react';
import {
  notificationPermission,
  requestNotificationPermission,
} from '../services/localNotifications';

const NotificationBell: React.FC<{ className?: string }> = ({ className }) => {
  const [perm, setPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    notificationPermission(),
  );

  if (perm === 'unsupported') return null;

  if (perm === 'granted') {
    return (
      <span
        title="Notificações activas"
        className={`zr-chip zr-chip--muted ${className ?? ''}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        <span className="material-symbols-outlined" style={{ fontSize: 16 }}>notifications_active</span>
      </span>
    );
  }

  if (perm === 'denied') return null;

  return (
    <button
      type="button"
      onClick={async () => {
        const result = await requestNotificationPermission();
        setPerm(result);
      }}
      className={`zr-chip zr-chip--gold ${className ?? ''}`}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
    >
      <span className="material-symbols-outlined" style={{ fontSize: 16 }}>notifications</span>
      Activar avisos
    </button>
  );
};

export default NotificationBell;
