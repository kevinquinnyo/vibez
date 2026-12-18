import { randomInt } from 'node:crypto';

/** Hand-picked over generated syllables: generators drift into real names and rude words. */
export const HANDLES = [
  'Jingo', 'Porky', 'Noodle', 'Bumble', 'Waffles', 'Zorp', 'Gizmo', 'Pickles', 'Biscuit', 'Wobble',
  'Sprocket', 'Muffin', 'Gumbo', 'Doodle', 'Fizzle', 'Nugget', 'Tater', 'Bloop', 'Zippy', 'Quibble',
  'Snork', 'Pudding', 'Bonkers', 'Crumpet', 'Dingle', 'Flapjack', 'Goober', 'Hobnob', 'Jibjab', 'Kazoo',
  'Lumpy', 'Mochi', 'Nibbles', 'Oodle', 'Pompom', 'Quokka', 'Rumble', 'Scooter', 'Tofu', 'Umbo',
  'Vroom', 'Wiggles', 'Yoyo', 'Zonk', 'Bingo', 'Chomp', 'Dumpling', 'Fuzzball', 'Gobble', 'Honk',
  'Jellybean', 'Kibble', 'Lollipop', 'Mumble', 'Noggin', 'Tumbleweed', 'Ruckus', 'Sprinkles', 'Tumble', 'Waddle',
  'Zigzag', 'Blip', 'Bobble', 'Gloop', 'Fiddlesticks', 'Glorp', 'Hiccup', 'Jinx', 'Klonk', 'Moxie',
  'Nimbus', 'Pixel', 'Ripple', 'Squeak', 'Turnip', 'Wonton', 'Zeppelin', 'Bonbon', 'Cricket', 'Dynamo',
  'Teapot', 'Gherkin', 'Hootenanny', 'Jamboree', 'Kerfuffle', 'Lugnut', 'Marbles', 'Nacho', 'Pretzel', 'Razzle',
  'Shmoo', 'Tickles', 'Widget', 'Yeti', 'Pogo', 'Boop', 'Cheddar', 'Dazzle', 'Fudge', 'Gumdrop',
  'Hotdog', 'Jitterbug', 'Kumquat', 'Lambchop', 'Meatball', 'Nutmeg', 'Pancake', 'Rascal', 'Wombat', 'Truffle',
  'Wasabi', 'Zucchini', 'Burrito', 'Clank', 'Dongle', 'Fritter', 'Grommet', 'Hubbub', 'Jalopy', 'Kiwi',
  'Lasagna', 'Mango', 'Nubbin', 'Pebbles', 'Rutabaga', 'Sputnik', 'Tamale', 'Whirligig', 'Yodel', 'Zesty',
  'Bramble', 'Churro', 'Parsnip', 'Fondue', 'Gadget', 'Hullabaloo', 'Jabber', 'Kettle', 'Lozenge', 'Mothball',
  'Nimble', 'Pistachio', 'Ravioli', 'Scramble', 'Thimble', 'Waffleiron', 'Zoink', 'Bagel', 'Cobble', 'Doohickey',
  'Fiddle', 'Gizzard', 'Humbug', 'Jumbo', 'Knickknack', 'Lentil', 'Mustard', 'Noodlehead', 'Pumpernickel', 'Rhubarb',
  'Skedaddle', 'Teacup', 'Wafflecone', 'Ziti', 'Blimp', 'Crouton', 'Plunk', 'Fajita', 'Gnocchi', 'Hamhock',
  'Jiggles', 'Kipper', 'Limbo', 'Mayo', 'Sprout', 'Paprika', 'Quesadilla', 'Rigatoni', 'Sasquatch', 'Tapioca',
  'Whoopsie', 'Zorbo', 'Brisket', 'Cupcake', 'Dimsum', 'Flounder', 'Gubbins', 'Honeydew', 'Jujube', 'Kerplunk',
] as const;

/** A handle nobody in the room has; falls back to numbered ones if the room is huge. */
export function pickHandle(taken: ReadonlySet<string>): string {
  const isFree = (handle: string) => !taken.has(handle.toLowerCase());
  const free = HANDLES.filter(isFree);
  if (free.length > 0) return free[randomInt(free.length)]!;
  for (let n = 2; ; n++) {
    const handle = `${HANDLES[randomInt(HANDLES.length)]}${n}`;
    if (isFree(handle)) return handle;
  }
}
