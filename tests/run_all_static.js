const { spawnSync } = require('child_process');
const path = require('path');
const root = __dirname;
const jobs = [
  ['IndexedDB v9 migration', '../tests_migration_v9_static.js'],
  ['Sync V2 client invariants', '../tests_sync_v2_static.js'],
  ['Local cursor invariants', 'test_pending_ack_static.js'],
  ['Attendance and finance edit invariants', '../tests_finance_attendance_edit_static.js'],
  ['Historical attendance context invariants', '../tests_attendance_history_static.js'],
  ['Dated enrollment transfer invariants', '../tests_enrollment_transfer_static.js'],
  ['Home dashboard and manager media invariants', '../tests_home_media_static.js'],
  ['Finance deduplication and sync indicator v3.0.11', '../tests_finance_sync_indicator_v311_static.js'],
  ['Finance deduplication runtime scenarios v3.0.11', '../tests_finance_dedupe_runtime_v311.js'],
  ['Historical duplicate invoice cleanup v3.0.12', '../tests_finance_duplicate_cleanup_v312.js']
];
for (const [label, file] of jobs) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, [path.join(root, file), ...(file.includes('pending_ack') ? [path.join(root, '../database.js')] : [])], { encoding: 'utf8' });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status || 1);
}
for (const file of ['../app.js', '../database.js', '../service-worker.js', '../tests_migration_v9_static.js', '../tests_sync_v2_static.js', '../tests_finance_attendance_edit_static.js', '../tests_attendance_history_static.js', '../tests_enrollment_transfer_static.js', '../tests_home_media_static.js', '../tests_finance_sync_indicator_v311_static.js', '../tests_finance_dedupe_runtime_v311.js', '../tests_finance_duplicate_cleanup_v312.js', 'run_all_static.js', 'test_pending_ack_static.js']) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
  if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(result.status || 1); }
}
console.log('\nPASS: all client static tests and JavaScript syntax checks');
