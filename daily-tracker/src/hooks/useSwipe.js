// Waagrechtes Wischen, ohne das senkrechte Scrollen zu stoeren
import { useRef } from "react";

export function useSwipe(onSwipe) {
  const start = useRef(null);
  return {
    onTouchStart: (e) => { start.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; },
    onTouchEnd: (e) => {
      if (!start.current) return;
      const dx = e.changedTouches[0].clientX - start.current.x;
      const dy = e.changedTouches[0].clientY - start.current.y;
      start.current = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 2) onSwipe(dx < 0 ? 1 : -1);
    },
  };
}
