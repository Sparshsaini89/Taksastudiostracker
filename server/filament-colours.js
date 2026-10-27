// Starter filament colour library.
// Bambu Lab entries are copied from the colour table shipped with Bambu Studio
// (resources/profiles/BBL/filament/filaments_color_codes.json, English names, first colour
// for multi-colour spools) and are marked verified. Other brands get a short list of basic
// colours whose swatches are approximate screen colours, marked unverified: check them
// against your spool and edit as needed.
const B = (material, rows) => rows.map(([name, hex, multi]) => ({ brand: 'Bambu Lab', material, name, hex, multi: !!multi }));
export const VERIFIED_SOURCE = 'Bambu Studio colour table (filaments_color_codes.json)';
export const BAMBU = [
  ...B('PLA Basic', [['Orange', '#FF6A13'], ['Pumpkin Orange', '#FF9016'], ['Blue Gray', '#5B6579'], ['Cobalt Blue', '#0056B8'], ['Turquoise', '#00B1B7'], ['Cyan', '#0086D6'], ['Blue', '#0A2989'], ['Gray', '#8E9089'], ['Silver', '#A6A9AA'], ['Light Gray', '#D1D3D5'], ['Dark Gray', '#545454'], ['Mistletoe Green', '#3F8E43'], ['Bright Green', '#BECF00'], ['Bambu Green', '#00AE42'], ['Black', '#000000'], ['Arctic Whisper', '#9CDBD9', 1], ['Solar Breeze', '#E94B3C', 1], ['Ocean to Meadow', '#307FE2', 1], ['Pink Citrus', '#F78F77', 1], ['Mint Lime', '#B6FF43', 1], ['Blueberry Bubblegum', '#6FCAEF', 1], ['Dusk Glare', '#CE4406', 1], ['Cotton Candy Cloud', '#E7C1D5', 1], ['Brown', '#9D432C'], ['Cocoa Brown', '#6F5034'], ['Beige', '#F7E6DE'], ['Pink', '#F55A74'], ['Indigo Purple', '#482960'], ['Purple', '#5E43B7'], ['Magenta', '#EC008C'], ['Red', '#C12E1F'], ['Maroon Red', '#9D2235'], ['Hot Pink', '#F5547C'], ['Jade White', '#FFFFFF'], ['Yellow', '#F4EE2A'], ['Sunflower Yellow', '#FEC600'], ['Bronze', '#847D48'], ['Gold', '#E4BD68']]),
  ...B('PLA Matte', [['Mandarin Orange', '#F99963'], ['Sky Blue', '#56B7E6'], ['Marine Blue', '#0078BF'], ['Ice Blue', '#A3D8E1'], ['Dark Blue', '#042F56'], ['Nardo Gray', '#757575'], ['Ash Gray', '#9B9EA0'], ['Apple Green', '#C2E189'], ['Grass Green', '#61C680'], ['Dark Green', '#68724D'], ['Charcoal', '#000000'], ['Dark Chocolate', '#4D3324'], ['Latte Brown', '#D3B7A7'], ['Dark Brown', '#7D6556'], ['Caramel', '#AE835B'], ['Sakura Pink', '#E8AFCF'], ['Lilac Purple', '#AE96D4'], ['Scarlet Red', '#DE4343'], ['Terracotta', '#B15533'], ['Plum', '#950051'], ['Dark Red', '#BB3D43'], ['Ivory White', '#FFFFFF'], ['Bone White', '#CBC6B8'], ['Lemon Yellow', '#F7D959'], ['Desert Tan', '#E8DBB7']]),
  ...B('PLA Silk', [['Blue', '#147BD1'], ['Silver', '#EAECEB'], ['Green', '#4CE4A0'], ['Copper', '#5E4B3C'], ['Pink', '#EEB1C1'], ['Purple', '#854CE4'], ['Gilded Rose', '#FF9425', 1], ['Midnight Blaze', '#0047BB', 1], ['Neon City', '#0047BB', 1], ['Blue Hawaii', '#418FDE', 1], ['Velvet Eclipse (Black-Red)', '#000000', 1], ['White', '#FFFFFF'], ['Gold', '#E5B03D'], ['South Beach', '#F772A4', 1], ['Aurora Purple', '#7F3696', 1], ['Dawn Radiance', '#EC984C', 1], ['Mystic Magenta', '#720062', 1], ['Phantom Blue', '#00629B', 1]]),
  ...B('PLA Silk+', [['Baby Blue', '#A8C6EE'], ['Blue', '#008BDA'], ['Titan Gray', '#5F6367'], ['Silver', '#C8C8C8'], ['Candy Green', '#018814'], ['Mint', '#96DCB9'], ['Purple', '#8671CB'], ['Candy Red', '#D02727'], ['Rose Gold', '#BA9594'], ['Pink', '#F7ADA6'], ['White', '#FFFFFF'], ['Champagne', '#F3CFB2'], ['Gold', '#F4A925']]),
  ...B('PETG HF', [['Orange', '#F75403'], ['Blue', '#002E96'], ['Lake Blue', '#1F79E5'], ['Gray', '#ADB1B2'], ['Dark Gray', '#515151'], ['Green', '#00AE42'], ['Lime Green', '#6EE53C'], ['Forest Green', '#39541A'], ['Black', '#000000'], ['Peanut Brown', '#875718'], ['Red', '#BC0900'], ['White', '#FFFFFF'], ['Yellow', '#FFD00B'], ['Cream', '#F9DFB9']]),
  ...B('PETG Basic', [['Black', '#000000'], ['White', '#FFFFFF'], ['Gray', '#7F7E83'], ['Yellow', '#FCE300'], ['Red', '#D6001C'], ['Reflex Blue', '#001489'], ['Dark Brown', '#4F2C1D'], ['Green', '#009639'], ['Orange', '#FF671F'], ['Pine Green', '#034638'], ['Navy Blue', '#0086D6'], ['Misty Blue', '#688197'], ['Dark Beige', '#DBC8B6'], ['Purple', '#8A75D1'], ['Sunflower Yellow', '#FFB81C'], ['Bright Green', '#97D700'], ['Hot Pink', '#F277C6']]),
  ...B('ABS', [['Orange', '#FF6A13'], ['Blue', '#0A2CA5'], ['Azure', '#489FDF'], ['Navy Blue', '#0C2340'], ['Mint', '#7AE1BF'], ['Silver', '#87909A'], ['Bambu Green', '#00AE42'], ['Olive', '#789D4A'], ['Black', '#000000'], ['Lavender', '#7248BD'], ['Purple', '#AF1685'], ['Red', '#D32941'], ['White', '#FFFFFF'], ['Yellow', '#FCE900'], ['Tangerine Yellow', '#FFC72C'], ['Beige', '#DFD1A7']]),
  ...B('TPU 95A HF', [['Blue', '#0072CE'], ['Gray', '#898D8D'], ['Black', '#101820'], ['Red', '#C8102E'], ['White', '#FFFFFF'], ['Yellow', '#F3E600']]),
];
export const OTHER_BRANDS = ['eSUN', 'SUNLU', 'Creality', 'Polymaker', 'Hatchbox', 'Prusament', 'Elegoo', 'Overture'];
// Approximate swatches for basic PLA colours of the other brands.
export const BASIC = [['Black', '#111111'], ['White', '#F5F5F5'], ['Grey', '#8C8C8C'], ['Red', '#C62828'], ['Blue', '#1565C0'], ['Green', '#2E7D32'], ['Yellow', '#F9D71C'], ['Orange', '#EF6C00']];
export const FAMILIES = ['black', 'white', 'grey', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'brown', 'beige', 'transparent', 'metallic', 'multicolour', 'specialty'];
export const FINISHES = ['standard', 'matte', 'silk', 'glossy', 'metallic', 'translucent', 'glow', 'marble', 'multicolour', 'specialty'];

// Best-guess colour family from a name (only used when seeding).
export function guessFamily(name, multi) {
  if (multi) return 'multicolour';
  const n = name.toLowerCase();
  const words = [['rose gold', 'metallic'], ['gold', 'metallic'], ['bronze', 'metallic'], ['copper', 'metallic'], ['silver', 'metallic'], ['champagne', 'metallic'],
    ['black', 'black'], ['charcoal', 'black'], ['white', 'white'], ['ivory', 'white'], ['cream', 'beige'], ['beige', 'beige'], ['tan', 'beige'], ['latte', 'brown'],
    ['gray', 'grey'], ['grey', 'grey'], ['brown', 'brown'], ['chocolate', 'brown'], ['caramel', 'brown'], ['terracotta', 'brown'], ['peanut', 'brown'],
    ['pink', 'pink'], ['magenta', 'pink'], ['sakura', 'pink'], ['plum', 'purple'], ['purple', 'purple'], ['lilac', 'purple'], ['lavender', 'purple'],
    ['red', 'red'], ['maroon', 'red'], ['scarlet', 'red'], ['orange', 'orange'], ['tangerine', 'orange'], ['yellow', 'yellow'],
    ['green', 'green'], ['mint', 'green'], ['olive', 'green'], ['lime', 'green'], ['jade', 'white'], ['blue', 'blue'], ['cyan', 'blue'], ['turquoise', 'blue'], ['azure', 'blue']];
  for (const [w, f] of words) if (n.includes(w)) return f;
  return 'specialty';
}
export function guessFinish(material, multi) {
  const m = material.toLowerCase();
  if (multi) return 'multicolour';
  if (m.includes('silk')) return 'silk';
  if (m.includes('matte')) return 'matte';
  return 'standard';
}

// Rows for the first start: Bambu Lab (verified) plus basic PLA colours of the other brands (approximate).
export function starterColours() {
  const bambu = BAMBU.map((c) => ({ brand: c.brand, material: c.material, name: c.name, hex: c.hex, family: guessFamily(c.name, c.multi), finish: guessFinish(c.material, c.multi), verified: 1, source: VERIFIED_SOURCE, notes: c.multi ? 'Multi-colour spool: swatch shows the first colour.' : null }));
  const others = OTHER_BRANDS.flatMap((brand) => BASIC.map(([name, hex]) => ({ brand, material: 'PLA', name, hex, family: guessFamily(name, false), finish: 'standard', verified: 0, source: 'Starter list (approximate screen colour)', notes: null })));
  return [...bambu, ...others];
}
