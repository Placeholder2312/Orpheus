// A scratchpad for guitar tabs on the song page. Everything typed is kept on this device at once and sent to the server a moment later.

const MAX = 20000;
const STAFF = ['e|-----------------------------|', 'B|-----------------------------|', 'G|-----------------------------|', 'D|-----------------------------|', 'A|-----------------------------|', 'E|-----------------------------|'].join('\n');

interface Draft {
  text: string;
  dirty: boolean;
}

const draftKey = (id: string): string => `orpheus.tabs.${id}`;

function readDraft(id: string): Draft | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(draftKey(id)) ?? 'null') as Draft | null;
    return parsed && typeof parsed.text === 'string' ? { text: parsed.text, dirty: parsed.dirty === true } : null;
  } catch {
    return null;
  }
}

function writeDraft(id: string, draft: Draft): void {
  try {
    localStorage.setItem(draftKey(id), JSON.stringify(draft));
  } catch {
    // Without storage the server copy is all there is.
  }
}

const ROW = /^\s*([A-Ga-g][#b]?)\s*\|(.*)$/;
const esc = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Draws typed tabs: strings as thin lines, fret numbers as small coloured chips, everything else as plain notes. */
export function tabsViewHtml(text: string): string {
  const out: string[] = [];
  let staff: string[] = [];
  const flush = (): void => {
    if (staff.length) out.push(`<div class="tab-staff">${staff.join('')}</div>`);
    staff = [];
  };
  for (const line of text.split('\n')) {
    const row = ROW.exec(line);
    if (!row) {
      flush();
      out.push(line.trim() ? `<div class="tab-note">${esc(line)}</div>` : '<div class="tab-gap"></div>');
      continue;
    }
    const body = [...row[2]]
      .map((char) => (char === '-' ? '<i></i>' : /[0-9]/.test(char) ? `<b>${char}</b>` : char === '|' ? '<u>|</u>' : `<s>${esc(char)}</s>`))
      .join('');
    staff.push(`<div class="tab-row"><span class="tab-name">${esc(row[1])}</span>${body}</div>`);
  }
  flush();
  return out.join('');
}

export function tabsCardHtml(): string {
  return `<details class="fold tabs-fold" id="tabs-fold">
    <summary>Tabs</summary>
    <div class="tabs-view" id="tabs-view" hidden></div>
    <textarea id="tabs-text" class="tabs-text" maxlength="${MAX}" wrap="off" rows="10" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" aria-label="Tabs" placeholder="Type or paste tabs here"></textarea>
    <div class="tabs-bar">
      <button type="button" class="btn" id="tabs-edit">Edit</button>
      <button type="button" class="btn" id="tabs-staff" hidden>Add 6 lines</button>
      <span class="muted small" id="tabs-status" role="status"></span>
    </div>
  </details>`;
}

export function mountTabs(songId: string): void {
  const fold = document.getElementById('tabs-fold') as HTMLDetailsElement | null;
  const area = document.getElementById('tabs-text') as HTMLTextAreaElement | null;
  const status = document.getElementById('tabs-status');
  const staff = document.getElementById('tabs-staff');
  const view = document.getElementById('tabs-view');
  const edit = document.getElementById('tabs-edit');
  if (!fold || !area || !status || !staff || !view || !edit) return;

  // Tabs that exist are drawn; an empty page opens straight into typing.
  const show = (editing: boolean): void => {
    const drawn = !editing && area.value.trim() !== '';
    view.hidden = !drawn;
    area.hidden = drawn;
    staff.hidden = drawn;
    edit.textContent = drawn ? 'Edit' : 'Done';
    edit.hidden = !drawn && area.value.trim() === '';
    if (drawn) view.innerHTML = tabsViewHtml(area.value);
    else if (editing) area.focus();
  };
  edit.addEventListener('click', () => {
    if (edit.textContent === 'Edit') show(true);
    else {
      void push();
      show(false);
    }
  });

  let saved = '';
  let timer = 0;
  let busy = false;
  let loaded = false;
  const say = (text: string): void => {
    status.textContent = text;
  };

  const push = async (keepalive = false): Promise<void> => {
    window.clearTimeout(timer);
    const text = area.value;
    if (text === saved && !readDraft(songId)?.dirty) return;
    if (busy && !keepalive) {
      timer = window.setTimeout(() => void push(), 1500);
      return;
    }
    if (!navigator.onLine) {
      say('Kept on this phone. Will save when online');
      return;
    }
    busy = true;
    say('Saving...');
    try {
      const response = await fetch('/api/tabs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: songId, text }),
        keepalive: keepalive && text.length < 30000,
        signal: keepalive ? undefined : AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(String(response.status));
      saved = text;
      // Still typing? Then it stays unsaved until the next push.
      writeDraft(songId, { text: area.value, dirty: area.value !== text });
      say(area.value === text ? 'Saved' : 'Saving...');
      if (area.value !== text) timer = window.setTimeout(() => void push(), 1500);
    } catch {
      say('Kept on this phone. Will retry');
      timer = window.setTimeout(() => void push(), 20000);
    } finally {
      busy = false;
    }
  };

  const load = async (): Promise<void> => {
    if (loaded) return;
    loaded = true;
    const draft = readDraft(songId);
    if (draft) {
      area.value = draft.text;
      saved = draft.dirty ? '' : draft.text;
    }
    if (draft?.dirty) {
      void push();
      return;
    }
    if (!navigator.onLine) return;
    say('Loading...');
    try {
      const response = await fetch('/api/tabs?id=' + encodeURIComponent(songId), { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { text?: unknown };
      const text = typeof body.text === 'string' ? body.text : '';
      // Something typed while loading wins over what was fetched.
      if (area.value === (draft?.text ?? '')) {
        area.value = text;
        saved = text;
        writeDraft(songId, { text, dirty: false });
      }
      say('');
    } catch {
      say(draft ? '' : 'Could not load the saved tabs');
      loaded = false;
    }
  };

  fold.addEventListener('toggle', () => {
    if (!fold.open) return;
    void load().then(() => show(false));
    show(false);
  });
  // Tabs kept on this device show at once, and an unsent draft is sent without opening the box.
  const early = readDraft(songId);
  if (early?.dirty) void load();
  if (early?.text) fold.classList.add('has-tabs');

  area.addEventListener('input', () => {
    writeDraft(songId, { text: area.value, dirty: true });
    say('Not saved yet');
    edit.hidden = false;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void push(), 1500);
  });
  area.addEventListener('blur', () => void push());

  staff.addEventListener('click', () => {
    const at = area.selectionStart ?? area.value.length;
    const before = area.value.slice(0, at);
    const lead = before && !before.endsWith('\n') ? '\n\n' : before ? '\n' : '';
    area.setRangeText(`${lead}${STAFF}\n`, at, area.selectionEnd ?? at, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
  });

  const leaving = (): void => {
    if (!area.isConnected) {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', leaving);
      return;
    }
    void push(true);
  };
  const onHide = (): void => {
    if (document.visibilityState === 'hidden') leaving();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', leaving);
  window.addEventListener('online', () => {
    if (area.isConnected) void push();
  });
}
