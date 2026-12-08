import type React from 'react';
import { useCallback } from 'react';

export function useTactilePress() {
  return useCallback((e: React.PointerEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
      const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
      el.style.setProperty('--press-x', `${x}%`);
      el.style.setProperty('--press-y', `${y}%`);
    }
  }, []);
}
