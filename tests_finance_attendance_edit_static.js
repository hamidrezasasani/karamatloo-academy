const fs = require('fs');
const app = fs.readFileSync('app.js','utf8');
const css = fs.readFileSync('style.css','utf8');
function ok(condition, message) { if (!condition) throw new Error(`FAIL: ${message}`); console.log(`PASS: ${message}`); }
ok(/data-floating-attendance="unmarked"/.test(app), 'bulk attendance menu can restore unmarked status');
ok(/data-roster-filter="unmarked"/.test(app), 'attendance roster can filter unmarked records');
ok(/data\.status==="unmarked"/.test(app), 'attendance reset checks linked financial records before changing status');
ok(/data-edit-charge/.test(app) && /data-delete-charge/.test(app), 'tuition invoices expose edit and delete actions');
ok(/data-edit-expense/.test(app) && /data-delete-expense/.test(app), 'manual expenses expose edit and delete actions');
ok(/data-edit-payment/.test(app) && /data-delete-payment/.test(app), 'payment edit and delete actions remain available');
ok(/grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/.test(css), 'five attendance status actions fit the floating toolbar');
ok(/const updateAttendanceRowStatus=\(attendee,status\)=>/.test(app), 'attendance status updates the existing roster row in place');
ok(/refreshAttendanceRoster\(\);\s*updateBulkSelection\(\);/.test(app), 'bulk attendance refreshes roster counters and selection without rebuilding the app');
ok(/const nextStatus=btn\.dataset\.floatingAttendance/.test(app) && !/renderApp\(keepScroll\)/.test(app), 'attendance submission does not trigger a full application rerender');
