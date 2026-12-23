// Smoke test: run after every merge from upstream (npm test).
// Checks that the PoB internals the bridge relies on still behave as expected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PoB } from '../src/pob.js';

const pob = new PoB();
const results = [];
async function step(name, cmd, params, check) {
  const res = await pob.call(cmd, params);
  try {
    assert.ok(res.ok, res.error);
    if (check) check(res.result);
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}: ${e.message}`);
  }
  return res.result;
}

try {
  await pob.start();
  await step('new build', 'new_build', {}, (r) => assert.ok(r.class));
  await step('set class', 'set_class', { class: 'Witch', ascendancy: 'Elementalist' },
    (r) => assert.equal(r.ascendancy, 'Elementalist'));
  await step('set level', 'set_level', { level: 90 }, (r) => assert.ok(r.changes.Life.after > r.changes.Life.before));
  await step('add skill', 'add_skill_group', { gems: ['Fireball'], set_main: true },
    (r) => assert.ok(r.changes.TotalDPS.after > 0));
  const nodes = await step('search nodes', 'search_nodes', { query: 'fire', type: 'Notable', limit: 1 },
    (r) => assert.ok(r.nodes.length === 1));
  await step('alloc node', 'alloc_nodes', { nodes: [nodes.nodes[0].id] }, (r) => assert.equal(r.failed.length, 0));
  const base = await step('search base', 'search_item_bases', { query: 'Hubris Circlet', type: 'Helmet', limit: 1 },
    (r) => assert.ok(r.bases.length === 1));
  await step('add item', 'add_item', { text: `Rarity: RARE\nTest Crown\n${base.bases[0].name}\n+80 to maximum Life` },
    (r) => assert.equal(r.item.slot, 'Helmet'));
  await step('config', 'set_config', { values: { enemyFireResist: 90 } }, (r) => assert.ok(r.changes.TotalDPS));
  await step('what if', 'what_if', { mods: '100% increased Fire Damage' }, (r) => assert.ok(r.changes.TotalDPS.after > r.changes.TotalDPS.before));
  await step('custom mods', 'set_custom_mods', { text: '+50 to maximum Life' }, (r) => assert.ok(r.changes.Life.after > r.changes.Life.before));
  await step('clear custom mods', 'set_custom_mods', { text: '' }, (r) => assert.ok(r.changes.Life.after < r.changes.Life.before));
  const before = await step('stats', 'get_stats', { keys: ['Life', 'TotalDPS'] }, (r) => assert.ok(r.sidebar.length > 5));
  const saved = await step('export code', 'save_build', {}, (r) => assert.ok(r.code.length > 100));
  await step('reload code', 'load_build', { code: saved.code }, (r) => assert.equal(r.class, 'Witch'));
  await step('round trip stats', 'get_stats', { keys: ['Life', 'TotalDPS'] },
    (r) => assert.deepEqual(r.values, before.values));
  await step('eval lua', 'eval_lua', { code: 'return build.characterLevel' }, (r) => assert.equal(r.results[0], 90));
  await step('what if stats', 'what_if', { mods: '+50 to maximum Life', stats: ['Life', 'TotalDPS', 'NoSuchStat'] }, (r) => {
    assert.ok(r.changes.Life.diff > 0);
    assert.equal(r.changes.TotalDPS.diff, 0);
    assert.deepEqual(r.unknownStats, ['NoSuchStat']);
  });
  await step('compare item', 'compare_item', { text: `Rarity: RARE\nTest Crown\n${base.bases[0].name}\n+120 to maximum Life`, stats: ['Life'] },
    (r) => assert.ok(r.slots[0].slot === 'Helmet' && r.slots[0].changes.Life.diff > 0));
  await step('search gems', 'search_gems', { query: 'fireball' }, (r) => assert.ok(r.gems.some((g) => g.name === 'Fireball')));
  await step('snapshot', 'snapshot_build', { name: 't' }, (r) => assert.equal(r.snapshots.length, 1));
  await step('change after snapshot', 'set_level', { level: 50 });
  await step('restore snapshot', 'restore_snapshot', { name: 't' }, (r) => assert.equal(r.level, 90));
  await step('jewel sockets', 'list_jewel_sockets', { include_unallocated: true, limit: 1 }, (r) => assert.ok(r.total > 0));

  // --- PoE1 specifics
  const classes = await step('secondary ascendancies', 'list_classes', {}, (r) => assert.ok(r.secondaryAscendancies.length > 0));
  await step('set secondary ascendancy', 'set_class', { class: 'Witch', secondary_ascendancy: classes.secondaryAscendancies[0].name },
    (r) => assert.equal(r.secondaryAscendancy, classes.secondaryAscendancies[0].name));
  await step('clear secondary ascendancy', 'set_class', { class: 'Witch', secondary_ascendancy: 'None' }, (r) => assert.equal(r.secondaryAscendancy, 'None'));

  // The mastery on the wheel around a life notable
  const masteries = await step('search masteries', 'search_nodes', { query: 'Life Mastery', type: 'Mastery', limit: 5 },
    (r) => assert.ok(r.nodes[0].masteryEffects.length > 1));
  const lifeMastery = (await pob.call('eval_lua', { code: `
    local best
    for _, m in pairs(build.spec.nodes) do
      if m.type == "Mastery" and m.dn == "Life Mastery" then
        for _, o in ipairs(m.linked) do
          if o.type == "Notable" and (not best or o.pathDist < best[3]) then best = { m.id, o.id, o.pathDist } end
        end
      end
    end
    return best[1], best[2]` })).result.results;
  await step('alloc life notable', 'alloc_nodes', { nodes: [lifeMastery[1]] }, (r) => assert.equal(r.failed.length, 0));
  await step('mastery without effect is refused', 'alloc_nodes', { nodes: [lifeMastery[0]] },
    (r) => assert.ok(r.failed[0].masteryEffects.length > 1));
  await step('alloc mastery', 'alloc_nodes', { nodes: [{ node: lifeMastery[0], effect: '+30 to maximum Life' }] }, (r) => {
    assert.equal(r.failed.length, 0);
    assert.ok(r.changes.Life.after - r.changes.Life.before >= 30);
  });
  const other = masteries.nodes[0].masteryEffects.find((e) => !e.stats.join().includes('+30 to maximum Life'));
  await step('change mastery effect', 'alloc_nodes', { nodes: [{ node: lifeMastery[0], effect: other.effect }] },
    (r) => assert.equal(r.allocated[0].note, 'effect changed'));
  const withMastery = await step('export with mastery', 'save_build', {});
  await step('reload with mastery', 'load_build', { code: withMastery.code });
  await step('mastery survives reload', 'list_allocated_nodes', {},
    (r) => assert.equal(r.nodes.find((n) => n.id === lifeMastery[0])?.masteryEffect, other.effect));
  await step('dealloc mastery', 'dealloc_nodes', { nodes: [lifeMastery[0]] }, (r) => assert.equal(r.failed.length, 0));

  await step('bandit', 'set_config', { values: { bandit: 'Alira' } }, (r) => assert.ok(r.changes.FireResist.after > r.changes.FireResist.before));
  await step('add flask', 'add_item', { text: 'Rarity: NORMAL\nRuby Flask', slot: 'Flask 1' }, (r) => assert.equal(r.item.slot, 'Flask 1'));
  await step('deactivate flask', 'set_flask_active', { slot: 'Flask 1', active: false });
  await step('activate flask', 'set_flask_active', { slot: 'Flask 1' }, (r) => assert.ok(r.changes.FireResist.after > r.changes.FireResist.before));
  await step('deactivate flask again', 'set_flask_active', { slot: 'Flask 1', active: false });
  await step('compare flask', 'compare_item', { text: 'Rarity: NORMAL\nSapphire Flask', slot: 'Flask 1', stats: ['FireResist', 'ColdResist'] },
    (r) => assert.ok(r.slots[0].changes.FireResist.diff < 0 && r.slots[0].changes.ColdResist.diff > 0));
  await step('flask still inactive', 'list_items', {}, (r) => assert.equal(r.activeFlasks['Flask 1'], false));

  await step('named custom mod group', 'set_custom_mods', { group: 'Second', text: '+30 to maximum Life' }, (r) => {
    assert.equal(r.customMods.length, 2);
    assert.ok(r.changes.Life.after > r.changes.Life.before);
  });
  await step('what if keeps groups', 'what_if', { mods: '+10 to maximum Life' });
  await step('groups unchanged', 'list_config', {}, (r) => assert.equal(r.customMods.length, 2));

  await step('swap weapon', 'add_item', { text: 'Rarity: NORMAL\nDriftwood Wand', slot: 'Weapon 1 Swap' });
  await step('weapon set 2', 'set_active_weapon_set', { set: 2 });
  await step('weapon set 2 active', 'get_build_info', {}, (r) => assert.equal(r.activeWeaponSet, 2));
  await step('weapon set 1', 'set_active_weapon_set', { set: 1 });

  const socket = (await pob.call('list_jewel_sockets', { include_unallocated: true, limit: 1 })).result.sockets[0];
  await step('alloc jewel socket', 'alloc_nodes', { nodes: [socket.nodeId] }, (r) => assert.equal(r.failed.length, 0));
  await step('compare jewel', 'compare_item', { text: 'Rarity: RARE\nTest Jewel\nCrimson Jewel\n7% increased maximum Life', slot: socket.slot, stats: ['Life'] },
    (r) => assert.ok(r.slots[0].changes.Life.diff > 0));
  await step('compare tree jewel', 'compare_item', { unique: 'Intuitive Leap, Viridian Jewel', slot: socket.slot, stats: ['Life'] });

  // The app's clipboard must not win over the given gems
  await pob.call('eval_lua', { code: 'origPaste = Paste; Paste = function() return "Arc 1/0 1" end' });
  await step('skill group ignores clipboard', 'add_skill_group', { gems: ['Ice Nova'] }, (r) => assert.equal(r.unknownGems.length, 0));
  await step('skill group has given gem', 'list_skills', {}, (r) => assert.equal(r.groups.at(-1).gems[0].name, 'Ice Nova'));
  await pob.call('eval_lua', { code: 'Paste = origPaste' });

  // Loading another build must never write the previous build back into its file (dev mode auto-save)
  const tmpFile = path.join(os.tmpdir(), `pob-mcp-smoke-${process.pid}.xml`).replaceAll('\\', '/');
  await step('save temp build', 'save_build', { path: tmpFile });
  const original = fs.readFileSync(tmpFile, 'utf8');
  await step('load temp build', 'load_build', { path: tmpFile });
  await step('change temp build', 'set_level', { level: 10 });
  await step('switch build', 'new_build', {});
  results.push(fs.readFileSync(tmpFile, 'utf8') === original ? 'ok   no auto-save on build switch' : 'FAIL no auto-save on build switch: file was overwritten');
  fs.rmSync(tmpFile, { force: true });
} finally {
  pob.stop();
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
