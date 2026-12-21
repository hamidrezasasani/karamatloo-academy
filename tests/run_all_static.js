const { spawnSync } = require('child_process');
const path = require('path');
const root = __dirname;
const jobs = [
  ['IndexedDB v9 migration', '../tests_migration_v9_static.js'],
  ['Sync V2 client invariants', '../tests_sync_v2_static.js'],
  ['Local cursor invariants', 'test_pending_ack_static.js']
];
for (const [label, file] of jobs) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, [path.join(root, file), ...(file.includes('pending_ack') ? [path.join(root, '../database.js')] : [])], { encoding: 'utf8' });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status || 1);
}
for (const file of ['../app.js', '../database.js', '../service-worker.js', '../tests_migration_v9_static.js', '../tests_sync_v2_static.js', 'run_all_static.js', 'test_pending_ack_static.js']) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
  if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(result.status || 1); }
}
console.log('\nPASS: all client static tests and JavaScript syntax checks');
