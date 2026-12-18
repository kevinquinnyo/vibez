/** The editor for agent types: what can be invited, how it's recognized, and its laptop logo. */
import {
  AGENT_ICON_PATH,
  type AgentType,
  BUILTIN_ICONS,
  type BuiltinIcon,
  type ClientCommand,
  ICON_COLORS,
  type IconSpec,
  deriveMatch,
} from '../src/shared/protocol.ts';

interface Options {
  send(cmd: ClientCommand): void;
  agentTypes(): AgentType[];
  toast(message: string): void;
}

const dialog = document.querySelector<HTMLDialogElement>('#agent-types')!;
const listView = dialog.querySelector<HTMLDivElement>('.types-view')!;
const list = dialog.querySelector<HTMLUListElement>('.types-list')!;
const form = dialog.querySelector<HTMLFormElement>('.type-form')!;
const grid = form.querySelector<HTMLDivElement>('.icon-grid')!;
const colors = form.querySelector<HTMLDivElement>('.icon-colors')!;
const upload = form.querySelector<HTMLInputElement>('.icon-upload input')!;
const deleteButton = form.querySelector<HTMLButtonElement>('.type-delete')!;
const field = <T extends Element>(name: string) => form.elements.namedItem(name) as unknown as T;

let options: Options;
/** The type being edited; null while creating one. */
let editing: AgentType | null = null;
let icon: IconSpec | null = null;
let color: string = ICON_COLORS[0];

const builtinUrl = (name: BuiltinIcon, c: string) => `${AGENT_ICON_PATH}/builtin/${name}.svg?c=${encodeURIComponent(c)}`;

/** Same resolution as roomd's, for previews. */
function previewUrl(spec: IconSpec | null, integration: string): string {
  if (!spec) return integration === 'claude' ? '/tools/claude.svg' : builtinUrl('terminal', '#7ec8ff');
  if (typeof spec === 'string') return /^(https?:)?\//.test(spec) ? spec : `/tools/${spec}`;
  if ('builtin' in spec) return builtinUrl(spec.builtin, spec.color);
  return previewUrl(spec.idle, integration);
}

export function initAgentTypes(opts: Options): void {
  options = opts;
  document.querySelector('.manage-types')!.addEventListener('click', () => openList());
  dialog.querySelector('.types-done')!.addEventListener('click', () => dialog.close());
  dialog.querySelector('.types-new')!.addEventListener('click', () => openForm(null));
  form.querySelector('.type-back')!.addEventListener('click', showList);
  deleteButton.addEventListener('click', () => {
    if (!editing) return;
    const verb = editing.builtIn ? 'Reset' : 'Delete';
    if (!confirm(`${verb} “${editing.name}”?${editing.builtIn ? ' It goes back to how vibez ships it.' : ''}`)) return;
    options.send({ type: 'agentType.delete', id: editing.id });
    showList();
  });
  field<HTMLInputElement>('command').addEventListener('input', showDerived);
  field<HTMLSelectElement>('integration').addEventListener('change', renderIconPicker);
  upload.addEventListener('change', () => void uploadIcon());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save();
  });
}

/** After an edit lands, from this page or another. */
export function refreshAgentTypes(): void {
  if (dialog.open && !listView.hidden) renderList();
}

function openList(): void {
  showList();
  if (!dialog.open) dialog.showModal();
}

function showList(): void {
  listView.hidden = false;
  form.hidden = true;
  renderList();
}

function renderList(): void {
  list.replaceChildren(
    ...options.agentTypes().map((type) => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.src = previewUrl(type.icon, type.integration);
      img.alt = '';
      const text = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = type.name;
      const command = document.createElement('code');
      command.textContent = type.command || 'recognized only, never invited';
      text.append(name, command);
      const badges = document.createElement('span');
      badges.className = 'type-badges';
      badges.textContent = [type.integration === 'claude' ? 'hooks' : '', type.dj ? 'DJ' : '', type.remote ? 'remote' : '', type.builtIn && !type.configured ? 'built in' : '']
        .filter(Boolean)
        .join(' · ');
      li.append(img, text, badges);
      li.addEventListener('click', () => openForm(type));
      return li;
    }),
  );
}

function openForm(type: AgentType | null): void {
  editing = type;
  listView.hidden = true;
  form.hidden = false;
  form.querySelector('.type-form-title')!.textContent = type ? `Edit ${type.name}` : 'New agent type';
  field<HTMLInputElement>('name').value = type?.name ?? '';
  field<HTMLInputElement>('command').value = type?.command ?? '';
  field<HTMLSelectElement>('integration').value = type?.integration ?? 'generic';
  field<HTMLInputElement>('match').value = type?.match ?? '';
  field<HTMLTextAreaElement>('env').value = Object.entries(type?.env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  field<HTMLInputElement>('dj').checked = type?.dj ?? false;
  field<HTMLInputElement>('remote').checked = type?.remote ?? false;
  form.querySelector('details')!.open = Boolean(type?.match || Object.keys(type?.env ?? {}).length || type?.dj || type?.remote);
  icon = type ? type.icon : { builtin: 'robot', color: ICON_COLORS[0] };
  color = icon && typeof icon === 'object' && 'builtin' in icon ? icon.color : ICON_COLORS[0];
  deleteButton.hidden = !type || (type.builtIn && !type.configured);
  deleteButton.textContent = type?.builtIn ? 'Reset to default' : 'Delete';
  renderIconPicker();
  showDerived();
  field<HTMLInputElement>('name').focus();
}

function showDerived(): void {
  const derived = deriveMatch(field<HTMLInputElement>('command').value);
  form.querySelector('.derived')!.textContent = derived || '(nothing: shells and empty commands aren’t recognized)';
  field<HTMLInputElement>('match').placeholder = derived || 'not recognized';
}

function renderIconPicker(): void {
  const integration = field<HTMLSelectElement>('integration').value;
  const tile = (label: string, src: string, selected: boolean, choose: () => void) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.className = `icon-tile${selected ? ' selected' : ''}`;
    const img = document.createElement('img');
    img.src = src;
    img.alt = label;
    button.append(img);
    button.addEventListener('click', () => {
      choose();
      renderIconPicker();
    });
    return button;
  };
  const isBuiltin = icon !== null && typeof icon === 'object' && 'builtin' in icon;
  const custom = icon !== null && !isBuiltin;
  grid.replaceChildren(
    tile(integration === 'claude' ? 'Default (Claude)' : 'Default', previewUrl(null, integration), icon === null, () => (icon = null)),
    ...BUILTIN_ICONS.map((name) =>
      tile(name, builtinUrl(name, color), isBuiltin && (icon as { builtin: string }).builtin === name, () => (icon = { builtin: name, color })),
    ),
    ...(custom ? [tile('Your logo', previewUrl(icon, integration), true, () => {})] : []),
  );
  colors.replaceChildren(
    ...ICON_COLORS.map((c) => {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = `swatch${c === color ? ' selected' : ''}`;
      swatch.style.background = c;
      swatch.title = c;
      swatch.addEventListener('click', () => {
        color = c;
        if (icon && typeof icon === 'object' && 'builtin' in icon) icon = { builtin: icon.builtin, color };
        renderIconPicker();
      });
      return swatch;
    }),
  );
}

async function uploadIcon(): Promise<void> {
  const file = upload.files?.[0];
  upload.value = '';
  if (!file) return;
  try {
    const res = await fetch(`${AGENT_ICON_PATH}?n=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    const body = (await res.json()) as { url?: string; error?: string };
    if (!res.ok || !body.url) throw new Error(body.error ?? `Upload failed (${res.status})`);
    icon = body.url;
    renderIconPicker();
  } catch (err) {
    options.toast((err as Error).message);
  }
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.indexOf('=');
    if (at < 1) throw new Error(`“${line}” should look like KEY=value`);
    env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return env;
}

function uniqueId(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'agent';
  const taken = new Set(options.agentTypes().map((t) => t.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

function save(): void {
  let env: Record<string, string>;
  try {
    env = parseEnv(field<HTMLTextAreaElement>('env').value);
  } catch (err) {
    options.toast((err as Error).message);
    return;
  }
  const name = field<HTMLInputElement>('name').value.trim();
  options.send({
    type: 'agentType.save',
    agentType: {
      id: editing?.id ?? uniqueId(name),
      name,
      command: field<HTMLInputElement>('command').value.trim(),
      integration: field<HTMLSelectElement>('integration').value === 'claude' ? 'claude' : 'generic',
      match: field<HTMLInputElement>('match').value.trim(),
      icon,
      env,
      dj: field<HTMLInputElement>('dj').checked,
      remote: field<HTMLInputElement>('remote').checked,
    },
  });
  showList();
}
