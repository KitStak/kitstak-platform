'use client';
import { useEffect, useState } from 'react';
/**
 * Left edge of the page content (`#main-content`), so toasts sit over the content and never over
 * the sidebar, and stay clear of the task drawer on the right. Follows sidebar collapse and resizes.
 */
export function useContentLeft(): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const measure = () => {
      const main = document.getElementById('main-content');
      setLeft(main ? Math.max(0, Math.round(main.getBoundingClientRect().left)) : 0);
    };
    measure();
    const main = document.getElementById('main-content');
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (main && observer) observer.observe(main);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return left;
}
