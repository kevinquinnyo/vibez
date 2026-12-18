/**
 * Find an agent: names and roles match instantly here; roomd adds what's on their screens and,
 * for Claude, what you asked them and how Claude summarized the work.
 */
import { type Agent, SEARCH_PATH, type SearchHit, type SearchResult } from '../src/shared/protocol.ts';

interface SearchOptions {
  agents(): Agent[];
  /** The agent's figures in the room: its desk, or its spot in the booth. */
  figuresOf(agentId: string): HTMLElement[];
  open(agent: Agent): void;
  /** True while something else (the terminal, a dialog) has the keyboard. */
  busy(): boolean;
}

const DEBOUNCE_MS = 180;
const SOURCE_LABELS: Record<SearchHit['source'] | 'room', string> = {
  room: 'in the room',
  title: 'Claude’s title',
  summary: 'summary',
  asked: 'you asked',
  screen: 'on screen',
};

interface Row {
  agent: Agent;
  title: string | null;
  hits: Array<{ source: SearchHit['source'] | 'room'; text: string }>;
}

export function initSearch(options: SearchOptions): void {
  const panel = document.createElement('div');
  panel.id = 'search';
  panel.hidden = true;
  panel.innerHTML = `
    <input type="search" placeholder="Search agents: name, role, folder, what you asked, what's on screen…" autocomplete="off" spellcheck="false" />
    <ol class="search-results"></ol>
    <div class="search-hint">↑↓ to pick · enter to open · esc to close</div>`;
  document.body.append(panel);
  const input = panel.querySelector('input')!;
  const list = panel.querySelector<HTMLOListElement>('.search-results')!;

  const button = document.createElement('button');
  button.id = 'search-button';
  button.type = 'button';
  button.title = 'Search agents (/ or ⌘K)';
  button.innerHTML = '🔍 <kbd>/</kbd>';
  document.body.append(button);

  let rows: Row[] = [];
  let selected = 0;
  let timer = 0;
  let inflight: AbortController | null = null;

  const words = () => input.value.toLowerCase().split(/\s+/).filter(Boolean);

  /** Matches on what the room already knows, so typing feels instant. */
  const localRows = (): Row[] => {
    const query = words();
    if (query.length === 0) return [];
    return options.agents().flatMap((agent) => {
      const fields = [agent.handle, agent.name, ...(agent.tags ?? []), agent.cwd, agent.tool ?? '', agent.vibe ?? '', agent.lastAction ?? '', agent.dj ? 'dj' : ''];
      const all = fields.join(' ').toLowerCase();
      if (!query.every((w) => all.includes(w))) return [];
      const shown = fields.find((f) => query.some((w) => f.toLowerCase().includes(w))) ?? agent.name;
      return [{ agent, title: null, hits: [{ source: 'room' as const, text: shown }] }];
    });
  };

  const merge = (local: Row[], remote: SearchResult[]): Row[] => {
    const byId = new Map(local.map((r) => [r.agent.id, r]));
    for (const result of remote) {
      const agent = options.agents().find((a) => a.id === result.agentId);
      if (!agent) continue;
      const row = byId.get(agent.id) ?? { agent, title: null, hits: [] };
      row.title = result.title;
      row.hits.push(...result.hits);
      byId.set(agent.id, row);
    }
    // agents matched on their name or role first: that's usually who you mean
    return [...byId.values()].sort((a, b) => Number(b.hits[0]?.source === 'room') - Number(a.hits[0]?.source === 'room'));
  };

  const render = () => {
    selected = Math.min(selected, Math.max(0, rows.length - 1));
    list.replaceChildren(
      ...rows.map((row, i) => {
        const li = document.createElement('li');
        li.classList.toggle('selected', i === selected);
        const head = document.createElement('div');
        head.className = 'search-agent';
        const handle = document.createElement('strong');
        handle.textContent = row.agent.handle;
        const role = document.createElement('span');
        role.textContent = ` · ${row.agent.name}${row.title ? ` · ${row.title}` : ''}`;
        head.append(handle, role);
        li.append(head);
        for (const hit of row.hits.slice(0, 3)) {
          const line = document.createElement('div');
          line.className = 'search-hit-line';
          const label = document.createElement('em');
          label.textContent = SOURCE_LABELS[hit.source];
          line.append(label, ' ', ...highlight(hit.text, words()));
          li.append(line);
        }
        li.addEventListener('mouseenter', () => {
          selected = i;
          for (const [j, el] of [...list.children].entries()) el.classList.toggle('selected', j === i);
        });
        li.addEventListener('click', () => choose(row.agent));
        return li;
      }),
    );
    if (input.value.trim() && rows.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'search-empty';
      empty.textContent = 'No agent matches yet…';
      list.append(empty);
    }
    // dim everyone who doesn't match, so the matches stand out in the room too
    const matched = new Set(rows.map((r) => r.agent.id));
    const active = Boolean(input.value.trim());
    document.body.classList.toggle('searching', active);
    for (const agent of options.agents()) {
      for (const el of options.figuresOf(agent.id)) el.classList.toggle('search-match', active && matched.has(agent.id));
    }
  };

  const update = () => {
    rows = localRows();
    render();
    clearTimeout(timer);
    inflight?.abort();
    const query = input.value.trim();
    if (!query) return;
    timer = window.setTimeout(async () => {
      const controller = new AbortController();
      inflight = controller;
      try {
        const res = await fetch(`${SEARCH_PATH}?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        const remote = (await res.json()) as SearchResult[];
        if (input.value.trim() !== query) return;
        rows = merge(localRows(), remote);
        render();
      } catch {
        // aborted by the next keystroke, or roomd is restarting: the local matches stand
      }
    }, DEBOUNCE_MS);
  };

  const show = () => {
    panel.hidden = false;
    input.focus();
    input.select();
    if (input.value) update();
  };
  const hide = () => {
    panel.hidden = true;
    input.value = '';
    rows = [];
    render();
  };
  const choose = (agent: Agent) => {
    hide();
    options.open(agent);
  };

  button.addEventListener('click', () => (panel.hidden ? show() : hide()));
  input.addEventListener('input', () => {
    selected = 0;
    update();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(1, rows.length);
      render();
    } else if (e.key === 'Enter' && rows[selected]) choose(rows[selected]!.agent);
  });
  // clicking back into the room closes it, like the terminal
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target as Node) && e.target !== button && !button.contains(e.target as Node)) hide();
  });
  window.addEventListener('keydown', (e) => {
    const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
    const shortcut = (e.key === '/' && !typing) || (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey));
    if (!shortcut || options.busy() || !panel.hidden) return;
    e.preventDefault();
    show();
  });
}

function highlight(text: string, words: string[]): Node[] {
  if (words.length === 0) return [document.createTextNode(text)];
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(pattern).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const mark = document.createElement('mark');
    mark.textContent = part;
    return mark;
  });
}
