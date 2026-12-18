import './style.css';
import { agentSvg, djSvg, speciesName } from './avatar.ts';
import { christmas } from './themes/christmas.ts';

const grid = document.querySelector<HTMLElement>('#grid')!;
const working = document.querySelector<HTMLInputElement>('#working')!;
const festive = document.querySelector<HTMLInputElement>('#christmas')!;
festive.checked = location.hash === '#christmas';
const randomSeed = () => crypto.getRandomValues(new Uint32Array(2)).join('-');

function render(): void {
  const costume = festive.checked ? christmas.costume : undefined;
  const cards = Array.from({ length: 47 }, () => {
    const seed = randomSeed();
    const card = document.createElement('figure');
    card.className = `agent gallery-card ${working.checked ? 'state-working' : 'state-idle'}`;
    card.innerHTML = `<div class="figure">${agentSvg(seed, costume)}</div><figcaption>${speciesName(seed)}</figcaption>`;
    return card;
  });
  const dj = document.createElement('figure');
  dj.className = 'gallery-card gallery-dj';
  dj.innerHTML = `<div id="booth" class="live"><div class="dj">${djSvg(randomSeed(), costume)}</div></div><figcaption>dj</figcaption>`;
  grid.replaceChildren(dj, ...cards);
}

document.querySelector('#reroll')!.addEventListener('click', render);
festive.addEventListener('change', render);
working.addEventListener('change', () =>
  grid.querySelectorAll('.agent').forEach((el) => el.classList.toggle('state-working', working.checked)),
);
render();
