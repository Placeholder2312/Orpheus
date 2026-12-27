/** Keyboard shortcuts for a page. Returns the function that removes them. */
export function onKeys(handlers: Record<string, () => void>): () => void {
  const handle = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    // typing, sliders and menus keep their own keys; Space still plays or pauses after a tap on any other button
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="slider"], details > summary')) return;
    const name = event.code === 'Space' ? 'Space' : event.key;
    const run = handlers[name];
    if (!run) return;
    event.preventDefault();
    run();
  };
  // a button would otherwise also "click" when Space is released
  const quiet = (event: KeyboardEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.code === 'Space' && handlers.Space && !target?.closest('input, textarea, select, [contenteditable="true"], [role="slider"], details > summary')) event.preventDefault();
  };
  window.addEventListener('keydown', handle);
  window.addEventListener('keyup', quiet);
  return () => {
    window.removeEventListener('keydown', handle);
    window.removeEventListener('keyup', quiet);
  };
}
