export interface Config { source?: string; api?: string; terrain?: string }
let config: Config = {};
try { config = await (await fetch('./config.json', { cache: 'no-cache' })).json(); } catch { /* demo only */ }
// The real server map by default; ?demo opens the artificial 3D demo world.
if (config.source && !new URLSearchParams(location.search).has('demo')) (await import('./live.ts')).start(config);
else await import('./main.ts');
export {};
