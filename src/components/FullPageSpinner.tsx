import React, { useEffect, useState } from 'react';

interface FullPageSpinnerProps {
  label?: string;
}

export default function FullPageSpinner({ label = 'A carregar...' }: FullPageSpinnerProps) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center bg-background gap-3">
      <div className="w-10 h-10 rounded-full border-4 border-primary border-t-transparent animate-spin" />
      <p className="text-sm text-muted-foreground">{label}</p>
      {slow && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-2 px-4 py-2 rounded-full border border-white/20 text-xs font-bold uppercase tracking-widest text-white/80"
        >
          Recarregar
        </button>
      )}
    </div>
  );
}
