const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
const db = fs.readFileSync('database.js', 'utf8');
function ok(condition, message) { if (!condition) throw new Error(`FAIL: ${message}`); console.log(`PASS: ${message}`); }
ok((app.match(/function renderApp\(restoreScrollY = null\)/g) || []).length === 1, 'the app has one active renderApp implementation');
ok(/async function uploadManagerPhotoToGoogleDrive\(/.test(app) && /Karamatloo_Manager_Profile_Photos/.test(app), 'manager profile photos upload to a dedicated Drive folder');
ok(/photoDriveFileId:saved\.fileId/.test(app) && /photoDriveSyncPending:false/.test(app), 'manager photo Drive reference and sync state are saved locally');
ok(/data-account-action="savePhotoToDrive"/.test(app) && /saveCurrentManagerPhotoToDrive\(\)/.test(app), 'existing manager photos can be manually uploaded or retried from the account menu');
ok(/photoDriveSyncPending:true/.test(app) && /const driveResult=await saveCurrentManagerPhotoToDrive/.test(app), 'manager photo remains locally saved if Drive upload is unavailable');
ok(/SYNCABLE_STORES = new Set\(\["students"/.test(db) && !/SYNCABLE_STORES = new Set\(\[[^\]]*"users"/.test(db), 'manager profile photo metadata is not sent through the Sync V2 business data tables');
ok(/home-stats-grid/.test(app) && /todayPresentCount/.test(app) && /todayAbsentCount/.test(app), 'home page shows daily shift, student, attendance and absence summaries');
ok(fs.existsSync('.nomedia') && fs.existsSync('icons/.nomedia'), 'root and icon-folder media scanner exclusions are included');
console.log('ALL HOME AND MANAGER MEDIA STATIC CHECKS PASSED');
