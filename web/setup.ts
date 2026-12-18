/**
 * First run: shows how to install an agent program when none is found, and offers the
 * welcome tour (a DJ plus a tour guide agent) once, on a fresh install.
 */
import type { ClientCommand, SetupState } from '../src/shared/protocol.ts';

const needsCli = document.querySelector<HTMLDialogElement>('#setup-cli')!;
const welcome = document.querySelector<HTMLDialogElement>('#setup-welcome')!;
let send: (cmd: ClientCommand) => void = () => {};
/** Closed by hand this page load: don't pop it open again on the next update. */
let cliDismissed = false;
/** Started the tour from this page: open the guide's terminal when it arrives. */
let awaitingGuide = false;

export const TOUR_GUIDE_TAG = 'tour guide';

/** True once, for the tour guide this page started. */
export function isAwaitedGuide(agent: { tags: string[] }): boolean {
  if (!awaitingGuide || !agent.tags.includes(TOUR_GUIDE_TAG)) return false;
  awaitingGuide = false;
  return true;
}

export function initSetup(sender: (cmd: ClientCommand) => void): void {
  send = sender;
  needsCli.querySelector('.setup-recheck')!.addEventListener('click', () => send({ type: 'setup.recheck' }));
  needsCli.querySelector('.setup-later')!.addEventListener('click', () => {
    cliDismissed = true;
    needsCli.close();
  });
  welcome.querySelector('.setup-start')!.addEventListener('click', () => {
    send({ type: 'setup.start' });
    awaitingGuide = true;
    welcome.close();
  });
  welcome.querySelector('.setup-skip')!.addEventListener('click', () => {
    send({ type: 'setup.skip' });
    welcome.close();
  });
  // Escape means "not now", not "never": the welcome comes back on the next visit
  welcome.addEventListener('cancel', () => welcome.close());
}

export function setSetup(setup: SetupState | undefined): void {
  if (!setup) return;
  if (setup.needsAgentCli) {
    renderInstallable(setup);
    if (!needsCli.open && !cliDismissed) needsCli.showModal();
  } else if (needsCli.open) needsCli.close();

  if (setup.welcome && !setup.needsAgentCli) {
    welcome.querySelector('.setup-tool')!.textContent = setup.tourWith ?? 'your agent program';
    if (!welcome.open) welcome.showModal();
  } else if (welcome.open) welcome.close();
}

function renderInstallable(setup: SetupState): void {
  const list = needsCli.querySelector('.setup-clis')!;
  list.replaceChildren(
    ...setup.installable.map((cli) => {
      const li = document.createElement('li');
      const name = document.createElement('a');
      name.href = cli.url;
      name.target = '_blank';
      name.rel = 'noopener';
      name.textContent = cli.name;
      const command = document.createElement('code');
      command.textContent = cli.install;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'setup-copy';
      copy.textContent = 'copy';
      copy.title = 'Copy the install command';
      copy.addEventListener('click', () => {
        void navigator.clipboard?.writeText(cli.install).then(() => {
          copy.textContent = 'copied';
          setTimeout(() => (copy.textContent = 'copy'), 1500);
        });
      });
      li.append(name, command, copy);
      if (cli.apiKey) {
        const key = document.createElement('small');
        key.textContent = `Signs in with an account, or reads an API key from ${cli.apiKey}.`;
        li.append(key);
      }
      return li;
    }),
  );
}
