/**
 * Saves several songs' changes one after another. When one fails, says which were saved and which were not, so a
 * half-saved Mashup is never reported as a plain failure.
 */
export async function saveEach<T>(changes: readonly T[], title: (change: T) => string, save: (change: T) => Promise<void>): Promise<void> {
  for (const [i, change] of changes.entries()) {
    try {
      await save(change);
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : 'Could not save.';
      if (changes.length === 1) throw caught;
      const done = changes.slice(0, i).map(title);
      const left = changes.slice(i).map(title);
      throw new Error(`${done.length ? `Saved ${done.join(', ')}. ` : ''}Not saved: ${left.join(', ')}. ${reason} Press Save to try again.`);
    }
  }
}
