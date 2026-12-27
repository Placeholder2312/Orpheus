/** Keyboard shortcuts for a page. Returns the function that removes them. */
export function onKeys(handlers: Record<string, () => void>): () => void {
  const handle = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // typing, sliders and menus keep their own keys; a focused button or link keeps Space for itself
    if (target?.closest('input, textarea, select, [contenteditable="true"], details > summary')) return;
    const name = event.code === 'Space' ? 'Space' : event.key;
    if (name === 'Space' && target?.closest('button, a')) return;
    const run = handlers[name];
    if (!run) return;
    event.preventDefault();
    run();
  };
  window.addEventListener('keydown', handle);
  return () => window.removeEventListener('keydown', handle);
}
