/** Typing and menus keep their keys. Sliders keep only the arrows, so Space still plays or pauses after a tap on the seek bar. */
function keepsKey(target: HTMLElement | null, name: string): boolean {
  if (target?.closest('textarea, select, [contenteditable="true"], details > summary, input:not([type="range"])')) return true;
  return name !== 'Space' && !!target?.closest('input, [role="slider"]');
}

/** Keyboard shortcuts for a page. Returns the function that removes them. */
export function onKeys(handlers: Record<string, () => void>): () => void {
  const handle = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const name = event.code === 'Space' ? 'Space' : event.key;
    if (keepsKey(target, name)) return;
    const run = handlers[name];
    if (!run) return;
    event.preventDefault();
    run();
  };
  // a button would otherwise also "click" when Space is released
  const quiet = (event: KeyboardEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.code === 'Space' && handlers.Space && !keepsKey(target, 'Space')) event.preventDefault();
  };
  window.addEventListener('keydown', handle);
  window.addEventListener('keyup', quiet);
  return () => {
    window.removeEventListener('keydown', handle);
    window.removeEventListener('keyup', quiet);
  };
}
