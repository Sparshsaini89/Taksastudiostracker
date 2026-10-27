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
    ['green', 'green'], ['mint', 'green'], ['olive', 'green'], ['lime', 'green'], ['jade', 'white'], ['blue', 'blue'], ['cyan', 'blue'], ['turquoise', 'blue'], ['azure', 'blue'],
    ['transparent', 'transparent'], ['clear', 'transparent'], ['arctic', 'transparent'], ['natural', 'beige'], ['skin', 'beige'], ['apricot', 'orange'], ['khaki', 'brown'],
    ['wood', 'brown'], ['ruby', 'red'], ['wine', 'red'], ['navy', 'blue'], ['lagoon', 'blue'], ['neptune', 'blue'], ['nebula', 'purple'], ['obsidian', 'black'],
    ['molten', 'orange'], ['comet', 'grey'], ['titan', 'grey'], ['midnight', 'black'], ['lilac', 'purple'], ['violet', 'purple'], ['mauve', 'purple'], ['magenta', 'pink']];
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

// ---------------------------------------------------------------- Numakers (India)
// Colour names per product line are from the Numakers product catalogue (india.numakers.com).
// PLA+ HEX codes are the ones Numakers publishes next to each colour on its PLA+ product page,
// so those entries are verified. Other lines reuse the PLA+ code when the colour name is the
// same, otherwise get an approximate screen colour; both are marked approximate.
const NUMAKERS_PLA_PLUS = {
  'Pure White': '#F1ECE1', 'Cool White': '#EEF3F8', 'Bone White': '#ACA79D', 'Ivory White': '#E6D2B5', Transparent: '#F5F5F5', 'Light Beige': '#D7CAAB',
  Apricot: '#E6BAA8', 'Lemon Yellow': '#F9A800', 'Fluorescent Yellow': '#FFF600', 'Bahama Yellow': '#FFCC33', 'Fluorescent Orange': '#FF4D08', 'Outrageous Orange': '#E25303',
  'Terracotta Orange': '#D67842', 'Rust Copper': '#8D4931', 'Nuclear Red': '#BB1E10', 'Imperial Red': '#6E0B05', 'Cotton Candy Pink': '#F2B3C0', 'Atomic Pink': '#D8A0A6',
  Magenta: '#CC3366', 'Mauve Purple': '#844C82', 'Lavender Violet': '#76689A', 'Thanos Purple': '#6843B4', 'Cobalt Blue': '#041732', 'Royal Blue': '#00387B',
  'Light Blue': '#007CB0', 'Water Blue': '#1A7585', 'Lagoon Blue': '#048B8C', 'Teal Blue': '#7EBAB5', 'Fluorescent Green': '#00B51B', 'Ryobix Green': '#CCDA46',
  'Grass Green': '#61993B', 'Forest Green': '#008351', 'Army Green': '#50533C', 'Military Khaki': '#755F3E', 'Beige Brown': '#986E52', 'Chocolate Brown': '#4C2B20',
  'Simply Silver': '#8B97A3', 'Light Gray': '#8C969D', 'Dark Gray': '#52595D', 'Midnight Gray': '#383F44', 'Pitch Black': '#0E0E10',
};
// [material, finish, [name | [name, approximate hex], …]]; a bare name uses the PLA+ code of the same name.
const NUMAKERS_LINES = [
  ['PLA', 'standard', ['Pure White', ['Ivory', '#E6D2B5'], 'Transparent', 'Apricot', 'Lemon Yellow', 'Fluorescent Yellow', 'Bahama Yellow', 'Fluorescent Orange', 'Outrageous Orange', 'Rust Copper', 'Nuclear Red', 'Atomic Pink', 'Magenta', 'Lavender Violet', 'Thanos Purple', 'Royal Blue', 'Light Blue', 'Lagoon Blue', 'Fluorescent Green', 'Ryobix Green', 'Grass Green', 'Forest Green', 'Army Green', 'Beige Brown', 'Chocolate Brown', 'Simply Silver', 'Light Gray', 'Dark Gray', 'Midnight Gray', 'Pitch Black']],
  ['PETG-HS', 'standard', ['Pitch Black', 'Pure White', 'Lemon Yellow', 'Mauve Purple', 'Nuclear Red', 'Outrageous Orange', 'Royal Blue', 'Light Gray', 'Grass Green', 'Transparent', 'Atomic Pink', 'Forest Green', 'Light Blue', 'Midnight Gray', 'Simply Silver', 'Thanos Purple', 'Army Green']],
  ['ABS', 'standard', ['Pitch Black', 'Pure White', 'Lemon Yellow', ['Apple Red', '#C1121F'], ['Burnt Orange', '#CC5500'], 'Royal Blue', 'Light Gray', 'Grass Green', ['Natural', '#EDE6D6']]],
  ['ASA', 'standard', ['Pitch Black', 'Pure White', 'Lemon Yellow', ['Apple Red', '#C1121F'], ['Burnt Orange', '#CC5500'], 'Royal Blue', 'Light Gray', 'Grass Green']],
  ['PLA Matte', 'matte', [['Ruby Red', '#9B111E'], ['Sakura Pink', '#F2B8C6'], ['Skin', '#E8C4A8'], ['Sunshine Yellow', '#FFD23F'], ['Mint Green', '#A8E6CF'], ['Ice Blue', '#A5D8E6'], ['Olive Green', '#6B7A3A'], ['Navy Blue', '#1F2A44'], ['Moon Gray', '#A7A9AC'], ['Lilac Purple', '#B8A2D1'], ['Beige', '#E6D5B8'], ['White', '#F2F2F2'], ['Black', '#1C1C1C']]],
  ['PLA Silk', 'silk', [['Gold', '#D4AF37'], ['Enchanted Gold', '#C9A23F'], ['Silver', '#C0C0C0'], ['Copper', '#B87333'], ['Bronze', '#B08D57'], ['Molten Sol', '#E8762C'], ['Forest Green', '#0B6E4F'], ['Blue', '#1F5FBF'], ['Purple', '#7B3FA0'], ['Obsidian Night', '#1B1B2F']]],
  ['PLA Silk (New)', 'silk', [['Silk Copper', '#B87333'], ['Silk Orange', '#F28C28'], ['Silk Red', '#C8102E'], ['Silk Yellow', '#F5D33F'], ['Silk Molten Gold', '#E1A53A'], ['Silk Antique Gold', '#B8954A'], ['Silk Mint Green', '#98E2C6'], ['Silk Christmas Green', '#1E7B3C'], ['Silk Blue', '#1F6FD6'], ['Silk Lagoon', '#0E8C8C'], ['Silk Deep Blue', '#12307A'], ['Silk Lilac', '#C3A6E0'], ['Silk Purple', '#7B3FA0'], ['Silk Pale Lavender', '#DCCFF0'], ['Silk Petal Pink', '#F6C6D0'], ['Silk Pink', '#F28FB0'], ['Silk White', '#F4F4F4'], ['Silk Silver', '#C8C8C8'], ['Silk Black', '#1A1A1A']]],
  ['Dual/Tri-Color Silk PLA', 'multicolour', [['Copper-Silver-Gold', '#B87333'], ['Blue-Green-Gold', '#1F5FBF'], ['Black-Purple-Gold', '#1A1A1A'], ['Black-Purple-Orange', '#1A1A1A'], ['Silver-Purple-Blue', '#C0C0C0'], ['Green-Magenta-Blue', '#1E8E3E'], ['Red-Yellow-Blue', '#C0392B'], ['Red-Orange-Gold', '#C0392B'], ['Red-Blue-White', '#C0392B'], ['Black-Gold', '#1A1A1A'], ['Blue-Magenta', '#1F5FBF'], ['Purple-Black', '#6A3D9A'], ['Red-Black', '#C0392B'], ['Red-Gold', '#C0392B']]],
  ['PLA Metallic', 'metallic', [['Sunset Bronze', '#B4783A'], ['Burnished Copper', '#A0522D'], ['Tungsten Brown', '#5C4A3D'], ['Burnt Copper', '#8B4513'], ['Titanium Blue', '#3E5F8A'], ['Ferrous Green', '#3C6E47']]],
  ['PLA Glow in the Dark', 'glow', [['Green', '#9EF01A'], ['Orange', '#FFB347'], ['Pink', '#FF9ECF'], ['Blue', '#7EC8E3'], ['Aqua Blue', '#7FFFD4']]],
  ['PLA Starlight', 'specialty', [['Nebula', '#3B2A5C'], ['Comet', '#4A4F5A'], ['Titan', '#6E6A64'], ['Midnight', '#141B2D'], ['Neptune', '#1F3F7A']]],
  ['PLA Stone', 'specialty', [['White', '#E8E4DC']]],
  ['PLA Wood', 'specialty', [['Wood', '#A67B5B']]],
  ['PLA-CF', 'matte', [['Black', '#1A1A1A'], ['Wine Red', '#722F37'], ['Lemongrass Green', '#A3B86C'], ['Denim Blue', '#3B5B7E']]],
  ['PETG CF', 'matte', [['Black', '#1A1A1A'], ['Volcanic Rock Gray', '#4A4A4A'], ['Tactical Green', '#4B5320'], ['Denim Blue', '#3B5B7E'], ['Purple', '#5E3A87']]],
  ['PETG Translucent', 'translucent', [['Blue', '#2F6FD6'], ['Ice Blue', '#A8D8EA'], ['Arctic', '#DDEFF5'], ['Pink', '#F4A7C0'], ['Hot Pink', '#FF4FA3'], ['Red', '#D7263D'], ['Orange', '#F28C28'], ['Green', '#2FA84F'], ['Yellow', '#F7E03C'], ['Ice Blue Glitter', '#A8D8EA'], ['Arctic Glitter', '#DDEFF5'], ['Pink Glitter', '#F4A7C0'], ['Orange Glitter', '#F28C28'], ['Green Glitter', '#2FA84F']]],
  ['TPU 95A', 'standard', [['White', '#F2F2F2'], ['Yellow', '#F7D200'], ['Red', '#C8102E'], 'Royal Blue', 'Light Blue', ['Green', '#2FA84F'], 'Light Gray', ['Black', '#1A1A1A'], ['Black-White-Red-Light Blue', '#1A1A1A']]],
];
const NM_VERIFIED = 'Numakers PLA+ product page colour code (india.numakers.com)';
export function numakersColours() {
  const rows = Object.entries(NUMAKERS_PLA_PLUS).map(([name, hex]) => ({ brand: 'Numakers', material: 'PLA+', name, hex, family: guessFamily(name, false), finish: 'standard', verified: 1, source: NM_VERIFIED, notes: null }));
  for (const [material, finish, list] of NUMAKERS_LINES) {
    for (const item of list) {
      const [name, own] = Array.isArray(item) ? item : [item, null];
      const multi = finish === 'multicolour' || name.split('-').length > 2;
      rows.push({
        brand: 'Numakers', material, name, hex: own || NUMAKERS_PLA_PLUS[name], family: guessFamily(name, multi), finish: multi ? 'multicolour' : finish,
        verified: 0,
        source: own ? 'Numakers colour name; swatch is an approximate screen colour' : 'Numakers PLA+ code for the same colour name (approximate for this material)',
        notes: multi ? 'Multi-colour spool: swatch shows the first colour.' : null,
      });
    }
  }
  return rows;
}

// Colour sets added to the library once each (tracked in settings), so new sets reach
// existing databases without re-adding anything that was deleted.
export const COLOUR_SETS = [
  { id: 'starter-v1', rows: () => starterColours() },
  { id: 'numakers-v1', rows: () => numakersColours() },
];
