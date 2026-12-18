/** Agents worth inviting again: a program, a role, a folder and the prompt that sets them up. */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MAX_AGENT_NAME_LENGTH, MAX_PROMPT_LENGTH, type SavedAgent } from '../shared/protocol.ts';

export type SavedAgentInput = Omit<SavedAgent, 'id' | 'createdAt'>;

export class SavedAgents {
  private agents: SavedAgent[];

  constructor(private readonly savePath: string) {
    const saved = existsSync(savePath) ? (JSON.parse(readFileSync(savePath, 'utf8')) as SavedAgent[]) : [];
    this.agents = saved.map((a) => ({ ...a, run: a.run ?? '' }));
  }

  list(): SavedAgent[] {
    return this.agents;
  }

  /** Saving under a name that exists replaces it, so re-saving refines an agent instead of duplicating it. */
  save(input: SavedAgentInput): SavedAgent {
    const name = input.name.replace(/[\u0000-\u001f]/g, '').trim();
    if (!name) throw new Error('Give the saved agent a name');
    if (name.length > MAX_AGENT_NAME_LENGTH) throw new Error(`Name must be ${MAX_AGENT_NAME_LENGTH} characters or fewer`);
    if (input.prompt.length > MAX_PROMPT_LENGTH) throw new Error(`The prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`);
    const existing = this.agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    const saved: SavedAgent = {
      id: existing?.id ?? randomBytes(4).toString('hex'),
      createdAt: existing?.createdAt ?? Date.now(),
      name,
      profile: input.profile,
      role: input.role.trim(),
      cwd: input.cwd.trim(),
      run: input.run.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(),
      prompt: input.prompt.trim(),
    };
    this.write([...this.agents.filter((a) => a.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
    return saved;
  }

  remove(id: string): void {
    this.write(this.agents.filter((a) => a.id !== id));
  }

  private write(agents: SavedAgent[]): void {
    this.agents = agents;
    mkdirSync(dirname(this.savePath), { recursive: true });
    writeFileSync(this.savePath, `${JSON.stringify(agents, null, 2)}\n`);
  }
}
