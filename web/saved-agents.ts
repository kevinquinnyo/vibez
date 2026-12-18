/** Saving an agent in the room as one to invite again, with the prompt that sets it up. */
import { type Agent, type ClientCommand, PROMPT_SUGGESTION_PATH, type ProfileInfo } from '../src/shared/protocol.ts';

interface SaveOptions {
  send(cmd: ClientCommand): void;
  profiles(): ProfileInfo[];
  toast(message: string): void;
  /** Shows "Then run" only for shell programs. */
  onProfileChange(form: HTMLFormElement): void;
}

const dialog = document.querySelector<HTMLDialogElement>('#save-agent')!;
const form = dialog.querySelector('form')!;
const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as unknown as T;
const promptField = () => field<HTMLTextAreaElement>('prompt');
const source = dialog.querySelector<HTMLSpanElement>('.save-prompt-source')!;
const askButton = dialog.querySelector<HTMLButtonElement>('.save-ask')!;

/** Drafts that agents wrote while the dialog was closed, so they're there when it opens. */
const drafts = new Map<string, string>();
let agentId: string | null = null;
let options: SaveOptions;

export function initSaveAgent(opts: SaveOptions): void {
  options = opts;
  field<HTMLSelectElement>('profile').addEventListener('change', () => options.onProfileChange(form));
  askButton.addEventListener('click', () => {
    if (!agentId) return;
    options.send({ type: 'agent.draftPrompt', agentId });
    source.textContent = 'Waiting for the agent’s draft… (it answers when it’s free)';
    askButton.disabled = true;
  });
  form.addEventListener('submit', (e) => {
    if ((e.submitter as HTMLButtonElement | null)?.value !== 'save') {
      agentId = null;
      return;
    }
    options.send({
      type: 'savedAgent.save',
      name: field<HTMLInputElement>('name').value,
      profile: field<HTMLSelectElement>('profile').value,
      role: field<HTMLInputElement>('role').value,
      cwd: field<HTMLInputElement>('cwd').value,
      run: form.classList.contains('shell-profile') ? field<HTMLInputElement>('run').value : '',
      prompt: promptField().value,
    });
    if (agentId) drafts.delete(agentId);
    agentId = null;
  });
}

export async function openSaveAgent(agent: Agent): Promise<void> {
  agentId = agent.id;
  for (const el of dialog.querySelectorAll('.save-handle')) el.textContent = agent.handle;
  field<HTMLSelectElement>('profile').replaceChildren(...options.profiles().map((p) => new Option(p.label, p.id)));
  field<HTMLSelectElement>('profile').value = agent.profile;
  field<HTMLInputElement>('name').value = agent.name;
  field<HTMLInputElement>('role').value = agent.name;
  field<HTMLInputElement>('cwd').value = agent.cwd;
  // in a shell, whatever agent CLI is running now is what to start next time (flags not included: roomd never reads them)
  field<HTMLInputElement>('run').value = agent.tool ?? '';
  options.onProfileChange(form);
  askButton.disabled = agent.tool === null;
  askButton.title = agent.tool === null ? 'No agent CLI is running in this session to ask' : '';
  promptField().value = '';
  source.textContent = '';
  dialog.showModal();

  const draft = drafts.get(agent.id);
  if (draft) return fill(draft, `Written by ${agent.handle}. Edit freely.`);
  source.textContent = 'Looking for what you first asked…';
  try {
    const res = await fetch(`${PROMPT_SUGGESTION_PATH}?agent=${encodeURIComponent(agent.id)}`);
    const { prompt } = (await res.json()) as { prompt: string };
    if (agentId !== agent.id || promptField().value) return;
    if (prompt) fill(prompt, 'Suggested from what you first asked. Trim it, or ask the agent for a distilled version.');
    else source.textContent = 'Nothing to suggest from its history. Write one, or ask the agent to.';
  } catch {
    source.textContent = '';
  }
}

/** An agent answered `agent.draftPrompt` with `vz draft`. */
export function receiveDraft(agent: Agent, prompt: string): void {
  if (dialog.open && agentId === agent.id) {
    fill(prompt, `Written by ${agent.handle}. Edit freely.`);
    askButton.disabled = false;
  } else {
    drafts.set(agent.id, prompt);
    options.toast(`${agent.handle} wrote its prompt: open its terminal and press “save as…”`);
  }
}

function fill(prompt: string, note: string): void {
  promptField().value = prompt;
  source.textContent = note;
  promptField().classList.remove('filled');
  void promptField().offsetWidth; // restart the flash
  promptField().classList.add('filled');
}
