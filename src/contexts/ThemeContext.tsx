import React, { createContext, useContext, useEffect } from 'react';
import { MapSingleton } from '../lib/mapInstance';

// Tema único: a app é black + liquid glass. O antigo modo claro (zenith-light.css)
// foi removido, por isso o contexto mantém-se fino para não quebrar os imports
// existentes de `useTheme`.
type Theme = 'dark';

interface ThemeContextValue {
  theme: Theme;
  /** Mantido por compatibilidade — é no-op com tema único. */
  toggle: () => void;
  isTransitioning: boolean;
  _registerPourHandler: (handler: (() => void) | null) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'dark',
  toggle: () => {},
  isTransitioning: false,
  _registerPourHandler: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

const VALUE: ThemeContextValue = {
  theme: 'dark',
  toggle: () => {},
  isTransitioning: false,
  _registerPourHandler: () => {},
};

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute('data-theme', 'dark');
    html.style.colorScheme = 'dark';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#000000');
    try {
      localStorage.removeItem('zr-theme');
    } catch {
      /* localStorage indisponível — nada a limpar */
    }
    MapSingleton.applyTheme('dark');
  }, []);

  return (
    <ThemeContext.Provider value={VALUE}>
      {children}
    </ThemeContext.Provider>
  );
}
