export type Shape = 'none' | 'cube' | 'liquid' | 'cross' | 'slab' | 'topslab' | 'layer' | 'post' | 'torch' | 'pane';
export interface Info { shape: Shape; opaque: boolean; color: [number, number, number]; tint?: 'grass' | 'foliage' | 'water'; pattern: string }

const DYES: [string, number][] = [['light_blue', 0x3ab3da], ['light_gray', 0x9d9d97], ['white', 0xdfe3e4], ['orange', 0xf0761c], ['magenta', 0xbd44b3], ['yellow', 0xf8c527], ['lime', 0x70b919], ['pink', 0xed8dac], ['gray', 0x3e4447], ['cyan', 0x158991], ['purple', 0x792aac], ['blue', 0x35399d], ['brown', 0x724728], ['green', 0x546d1b], ['red', 0xa12722], ['black', 0x17181c]];
const WOODS: [string, number][] = [['dark_oak', 0x432b14], ['pale_oak', 0xe3dbd8], ['oak', 0xa2824f], ['spruce', 0x735431], ['birch', 0xc0af79], ['jungle', 0xa07350], ['acacia', 0xa85a32], ['mangrove', 0x753630], ['cherry', 0xe2b2ac], ['bamboo', 0xc1ad50], ['crimson', 0x653046], ['warped', 0x2b6863]];
const RULES: [RegExp, number, string?][] = [
  [/^grass_block/, 0x8eb95a], [/^dirt_path/, 0x947a41], [/farmland/, 0x6d4a2d], [/dirt|^mud$|rooted/, 0x86603f], [/podzol/, 0x5a3f18], [/mycelium/, 0x6f6265], [/moss/, 0x596d2d],
  [/red_sand/, 0xbe6621], [/sandstone/, 0xd8cb9b, 'brick'], [/sand|end_stone/, 0xdbd3a0], [/gravel/, 0x837f7e], [/snow|powder/, 0xf4fbfb], [/ice/, 0x91b4fe], [/clay/, 0xa1a6b3],
  [/netherrack|crimson_nylium/, 0x6f3534], [/warped_nylium|warped_wart/, 0x16777b], [/soul/, 0x513e32], [/basalt|blackstone/, 0x35323a], [/nether_brick/, 0x2c161a, 'brick'], [/magma/, 0x8e3f1f],
  [/glowstone|shroomlight|lantern|torch|froglight/, 0xf9d77a], [/lava|fire/, 0xd96415], [/obsidian/, 0x100c1c], [/bedrock/, 0x555555], [/deepslate|tuff/, 0x505052], [/purpur/, 0xa97ca9, 'brick'],
  [/quartz|diorite|calcite|bone/, 0xd9d6d1], [/granite/, 0x956755], [/andesite/, 0x888889], [/mossy/, 0x6f7b60, 'brick'], [/cobble/, 0x7f7f7f, 'brick'], [/brick/, 0x96614f, 'brick'], [/prismarine/, 0x639c97, 'brick'],
  [/copper/, 0xc06c50], [/iron/, 0xdcdcdc], [/gold/, 0xf6d03e], [/diamond/, 0x62ede4], [/emerald/, 0x2acb58], [/lapis/, 0x1f4390], [/redstone/, 0xaf1805], [/coal/, 0x222222],
  [/pumpkin|jack/, 0xc67616], [/melon/, 0x6f911f], [/hay/, 0xa68b0d], [/mushroom/, 0x977251], [/cactus/, 0x567f2b], [/sugar_cane/, 0x94c065], [/amethyst/, 0x8662bf], [/stone|furnace|anvil|piston|observer|dispenser|dropper|rail/, 0x7d7d7d],
  [/chest|barrel|crafting|bookshelf|lectern|composter|ladder|scaffold/, 0x97713c, 'planks'],
];
const FLOWERS: [RegExp, number][] = [[/poppy|rose|red_tulip/, 0xc4261f], [/dandelion|sunflower/, 0xf2d22c], [/cornflower|orchid/, 0x4a78d8], [/allium|lilac|peony/, 0xb976d8], [/wheat|carrot|potato|beetroot/, 0xb5a64a]];
const rgb = (n: number): [number, number, number] => [n >> 16 & 255, n >> 8 & 255, n & 255];
const cache = new Map<string, Info>();

export function info(name: string): Info {
  let r = cache.get(name); if (r) return r;
  const [id, variant] = name.split('@');
  const dye = DYES.find(([d]) => id.startsWith(d + '_')), wood = WOODS.find(([w]) => id.startsWith(w + '_') || id.startsWith('stripped_' + w + '_'));
  let color = 0x8a8a8a, pattern = 'noise', tint: Info['tint'], shape: Shape = 'cube', opaque = true;
  const rule = RULES.find(([re]) => re.test(id)); if (rule) { color = rule[1]; pattern = rule[2] ?? 'noise'; }
  if (wood) { color = wood[1]; pattern = /(_log|_wood|_stem|hyphae)$/.test(id) ? 'bark' : 'planks'; }
  if (dye && /wool|concrete|terracotta|glass|carpet|bed$|shulker|candle|banner/.test(id)) { color = dye[1]; pattern = 'noise'; }
  else if (id.includes('terracotta')) color = 0x985e43;
  if (id === 'grass_block') tint = 'grass';
  if (/leaves|vine$/.test(id)) { color = /cherry/.test(id) ? 0xe7a9c3 : /azalea/.test(id) ? 0x5e7a2d : 0x6fae3a; tint = /cherry|azalea/.test(id) ? undefined : 'foliage'; pattern = 'leaves'; opaque = false; }
  if (id === 'air' || id === 'cave_air' || id === 'void_air' || id === 'barrier' || id === 'light' || id === 'structure_void') { shape = 'none'; opaque = false; }
  else if (id === 'water' || id === 'bubble_column') { shape = 'liquid'; color = 0xffffff; tint = 'water'; opaque = false; pattern = 'water'; }
  else if (/^(short_grass|grass|fern|tall_grass|large_fern|dead_bush|bush|seagrass|tall_seagrass|kelp|kelp_plant|sugar_cane|wheat|carrots|potatoes|beetroots|dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|sweet_berry_bush|cobweb|nether_wart|.*_tulip|.*_sapling|.*_roots|.*_fungus|(brown|red)_mushroom|cave_vines.*|.*_vines(_plant)?)$/.test(id)) {
    shape = 'cross'; opaque = false; pattern = 'plant';
    const f = FLOWERS.find(([re]) => re.test(id));
    if (f) color = f[1]; else if (/grass|fern|kelp|cane|sapling|vine/.test(id)) { color = 0x79b34a; if (/^(short_|tall_)?grass$|fern/.test(id)) tint = 'grass'; }
  }
  else if (/torch$|lantern$|candle$|_rod$/.test(id) && !/sea_lantern|jack/.test(id)) { shape = 'torch'; opaque = false; }
  else if (/_slab$/.test(id)) { if (variant !== 'double') { shape = variant === 'top' ? 'topslab' : 'slab'; opaque = false; } }
  else if (/_stairs$|_bed$/.test(id)) { shape = 'slab'; opaque = false; }
  else if (/carpet$|^snow$|pressure_plate$|rail$|lily_pad|redstone_wire|_trapdoor$/.test(id)) { shape = 'layer'; opaque = false; }
  else if (/_fence$|_wall$|chain$|_sign$|_head$|_skull$|button$|lever/.test(id)) { shape = 'post'; opaque = false; }
  else if (/pane$|bars$|_door$|fence_gate$|ladder/.test(id)) { shape = 'pane'; opaque = false; }
  else if (/glass$/.test(id)) { opaque = false; pattern = 'glass'; if (!dye) color = 0xbfe0ea; }
  r = { shape, opaque, color: rgb(color), tint, pattern }; cache.set(name, r); return r;
}

export function biomeTint(biome: string, kind: 'grass' | 'foliage' | 'water'): [number, number, number] {
  const water = /swamp/.test(biome) ? 0x617b64 : /frozen|cold|snowy/.test(biome) ? 0x3d57d6 : /lukewarm|warm/.test(biome) ? 0x43a5d9 : 0x3f76e4;
  if (kind === 'water') return rgb(water);
  const c = /desert|savanna|badlands/.test(biome) ? [0xbfb755, 0xaea42a] : /jungle/.test(biome) ? [0x59c93c, 0x30bb0b] : /swamp/.test(biome) ? [0x6a7039, 0x6a7039] : /snowy|frozen|taiga/.test(biome) ? [0x80b497, 0x60a17b] : /dark_forest/.test(biome) ? [0x507a32, 0x4c7a2a] : [0x91bd59, 0x77ab2f];
  return rgb(c[kind === 'grass' ? 0 : 1]);
}
/** Candidate vanilla texture file names for a block, best first. */
export function textureNames(name: string, face: 'top' | 'side'): string[] {
  const id = name.split('@')[0];
  if (id === 'water') return ['water_still'];
  if (id === 'lava') return ['lava_still'];
  const base = id.replace(/_(slab|stairs|wall|fence|fence_gate|pressure_plate|button)$/, '');
  const list = face === 'top' ? [id + '_top', id] : [id + '_side', id];
  if (base !== id) list.push(base, base + '_planks', base + 's', base + '_block_side', base + '_top');
  list.push(id.replace(/_wood$/, '_log').replace(/_carpet$/, '_wool'), id + '_top', id + '_front', id + '_stage7', id.replace(/_pane$/, ''));
  return list;
}
