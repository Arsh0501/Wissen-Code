import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';

// Track the existing selected control. No copy of navigation or filter state.
export function useIndicator<T extends HTMLElement>() {
  const cleanup = useRef<() => void>();
  return useCallback((rail: T | null) => {
    cleanup.current?.();
    cleanup.current = undefined;
    if (!rail) return;
    function measure() {
      const item = rail?.querySelector<HTMLElement>(
        ':scope > :is([aria-current="page"],[aria-current="step"],[aria-pressed="true"],[aria-selected="true"],[data-active="true"])',
      );
      if (!rail) return;
      rail.toggleAttribute('data-current', !!item);
      if (!item) return;
      rail.style.setProperty('--indicator-x', item.offsetLeft + 'px');
      rail.style.setProperty('--indicator-y', item.offsetTop + 'px');
      rail.style.setProperty('--indicator-width', String(item.offsetWidth));
      rail.style.setProperty('--indicator-height', item.offsetHeight + 'px');
    }
    measure();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    resize?.observe(rail);
    for (const child of rail.children) resize?.observe(child);
    const changes = new MutationObserver(measure);
    changes.observe(rail, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-current', 'aria-pressed', 'aria-selected', 'data-active'],
    });
    cleanup.current = () => {
      resize?.disconnect();
      changes.disconnect();
    };
  }, []);
}

// Animate just the initial rows, even when filtering unmounts the table.
export function useFirstRows() {
  const seen = useRef(false);
  return (node: HTMLElement | null) => {
    if (!node || seen.current || !node.childElementCount || !node.animate) return;
    seen.current = true;
    const css = getComputedStyle(node);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    Array.from(node.children)
      .slice(0, 10)
      .forEach((child, i) => {
        child.animate(
          [
            { opacity: 0, transform: reduced ? 'none' : 'translateY(4px)' },
            { opacity: 1, transform: 'none' },
          ],
          {
            duration: parseFloat(css.getPropertyValue('--motion-standard')) || 250,
            delay: i * 32,
            easing: css.getPropertyValue('--motion-ease').trim() || 'ease-out',
            fill: 'backwards',
          },
        );
      });
  };
}

export function Figure({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const initial = useRef(children);
  useLayoutEffect(() => {
    const el = ref.current;
    const value = String(children);
    if (
      !el ||
      children !== initial.current ||
      !/^\d+(\.\d+)?%?$/.test(value) ||
      !parseFloat(value) ||
      !window.matchMedia ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !window.requestAnimationFrame
    )
      return;
    const total = parseFloat(value),
      digits = value.replace('%', '').split('.')[1]?.length ?? 0;
    const duration = parseFloat(getComputedStyle(el).getPropertyValue('--motion-enter')) || 450;
    const start = performance.now();
    let frame: number;
    function tick(now: number) {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      if (t === 1) {
        el?.removeAttribute('data-frame');
        return;
      }
      el?.setAttribute(
        'data-frame',
        (total * (1 - (1 - t) ** 3)).toFixed(digits) + (value.endsWith('%') ? '%' : ''),
      );
      frame = requestAnimationFrame(tick);
    }
    tick(start);
    return () => {
      cancelAnimationFrame(frame);
      el.removeAttribute('data-frame');
    };
  }, [children]);
  return (
    <span className="figure" ref={ref}>
      {children}
    </span>
  );
}
