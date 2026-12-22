const fs = require("fs");
const app = fs.readFileSync("app.js", "utf8");
function ok(condition, message) { if (!condition) throw new Error(`FAIL: ${message}`); console.log(`PASS: ${message}`); }
ok(/function attendanceHistorySnapshot\(enrollment, shift, course, venue\)/.test(app), "attendance records have a historical class-context snapshot helper");
ok(/courseNameSnapshot: String\(course\?\.name \|\| \"\"\)/.test(app), "course name is captured for historical attendance");
ok(/venueNameSnapshot: String\(venue\?\.name \|\| \"\"\)/.test(app), "venue name is captured for historical attendance");
ok(/shiftNameSnapshot: String\(shift\?\.name \|\| \"\"\)/.test(app), "shift name is captured for historical attendance");
ok(/attendanceHistorySnapshot\(targetEnrollment,selected,selectedCourse,selectedVenue\)/.test(app), "manual attendance saves historical class context");
ok(/attendanceHistorySnapshot\(enrollment,shift,course,venue\)/.test(app), "automatic and new-student attendance saves historical class context");
ok(/a\.courseNameSnapshot\|\|co\?\.name/.test(app) && /a\.venueNameSnapshot\|\|venueById/.test(app) && /a\.shiftNameSnapshot\|\|sh\?\.name/.test(app), "student profile prefers saved historical labels over current catalog names");
console.log("ALL ATTENDANCE HISTORY STATIC CHECKS PASSED");

ok(/function enrollmentActiveOnDate\(enrollment, dateKey, course = null\)/.test(app), "enrollment history can be evaluated on a specific Jalali date");
ok(/if\(end && date>end\) return false/.test(app) && /course && !courseAllowsEnrollmentOnDate\(course,dateKey\)/.test(app), "attendance eligibility respects enrollment and course end dates");
ok(/const activeEnrollments = enrollments;/.test(app), "attendance roster considers historical enrollment rows before date filtering");
ok(/Keep enrollment rows and their original course\/shift IDs intact/.test(app), "deleting a course or shift no longer detaches historical enrollment references");
