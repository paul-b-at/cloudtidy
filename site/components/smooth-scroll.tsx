'use client';

import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useEffect } from 'react';

/** Soft scrolling with the wheel, and to the parts of the page. Not when the Mac is set to less motion. */
export function SmoothScroll() {
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const lenis = new Lenis({ duration: 1, autoRaf: true, anchors: true });
    return () => lenis.destroy();
  }, []);
  return null;
}
