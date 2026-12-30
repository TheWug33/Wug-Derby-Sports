/**
 * NFL PLAYOFF CHALLENGE - private entry storage for wugderbysports.com
 *
 * SETUP (once, on a computer):
 *   1. Make a new blank Google Sheet. Extensions > Apps Script. Paste this whole file in and save.
 *   2. Choose "setup" in the function menu, press Run, and approve the permission request.
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Deploy.
 *   4. Copy the web app URL (it ends in /exec).
 *
 * Do NOT use File > Share > Publish to web on this Sheet. Emails live here and must stay private.
 *
 * Config tab:  entriesOpen  TRUE shows the entry form to everyone. FALSE keeps "Coming Soon".
 *              deadline     Entries and edits are refused from this moment on.
 *              testCode     Lets you use the form before it opens (?preview=CODE).
 * Players tab: position, name, team, salary, active. Don't rename a player once entries exist.
 * Entries tab: mark "paid" yourself. To reset a PIN, clear pinHash on all of that person's rows;
 *              the next PIN they type becomes the new one.
 */

var CAP = 300;
var MAX_ENTRIES = 2;
var SLOTS = [['QB','QB'],['RB1','RB'],['RB2','RB'],['WR1','WR'],['WR2','WR'],['TE','TE'],['K','K'],['DEF','DEF']];
var ENTRY_HEADERS = ['created','updated','name','teamName','email','entryNumber','paid','salary']
  .concat(SLOTS.map(function (s) { return s[0]; })).concat(['entryId','pinHash']);
var PLAYER_HEADERS = ['position','name','team','salary','active'];

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  makeTab_(ss, 'Entries', ENTRY_HEADERS, []);
  makeTab_(ss, 'Players', PLAYER_HEADERS, LAST_YEAR_POOL.map(function (r) { return r.concat(['TRUE']); }));
  makeTab_(ss, 'Config', ['setting','value'], [
    ['entriesOpen', 'FALSE'],
    ['deadline', '2027-01-16T16:30:00-05:00'],
    ['testCode', 'test-' + Utilities.getUuid().slice(0, 8)]
  ]);
  secret_();
}

// Never touches a tab that already exists, so running setup twice can't erase entries.
function makeTab_(ss, name, headers, rows) {
  if (ss.getSheetByName(name)) return;
  var sh = ss.insertSheet(name);
  var all = [headers].concat(rows);
  sh.getRange(1, 1, Math.max(all.length, 500), headers.length).setNumberFormat('@');
  sh.getRange(1, 1, all.length, headers.length).setValues(all);
  sh.setFrozenRows(1);
}

function doGet(e) { return respond_(function () { return pool_((e && e.parameter) || {}); }); }

function doPost(e) {
  return respond_(function () {
    var req = JSON.parse(e.postData.contents);
    if (req.action === 'lookup') return withLock_(function () { return lookup_(req); });
    if (req.action === 'save') return withLock_(function () { return save_(req); });
    fail_('Unknown request.');
  });
}

function pool_(p) {
  var cfg = config_();
  var entries = readTab_('Entries').rows;
  var out = {
    open: cfg.open, testMode: isTest_(cfg, p.code), deadline: cfg.deadlineText,
    cap: CAP, maxEntries: MAX_ENTRIES, entryCount: entries.length, players: players_()
  };
  // Rosters stay hidden until entries close. Emails and PINs are never sent.
  if (cfg.closed) {
    out.entries = entries.map(function (r) {
      return { name: r.name, teamName: r.teamName, entryNumber: Number(r.entryNumber), roster: rosterOf_(r) };
    });
  }
  return out;
}

function lookup_(req) {
  mayEnter_(req);
  var email = email_(req.email);
  var tab = readTab_('Entries');
  var mine = signIn_(tab, email, req.pin);
  return { entries: mine.map(privateView_) };
}

function save_(req) {
  mayEnter_(req);
  var email = email_(req.email);
  var name = text_(req.name, 60), teamName = text_(req.teamName, 40);
  if (!name) fail_('Please enter your name.');
  if (!teamName) fail_('Please enter a team name.');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(req.entryId || ''))) fail_('Something went wrong. Please reload and try again.');

  var tab = readTab_('Entries');
  var mine = signIn_(tab, email, req.pin);
  var checked = checkRoster_(req.roster);

  var row = null;
  tab.rows.forEach(function (r) { if (r.entryId === req.entryId) row = r; });
  if (row && row.email !== email) fail_('That entry belongs to someone else.');
  if (!row && mine.length >= MAX_ENTRIES) fail_('You already have ' + MAX_ENTRIES + ' entries, which is the limit.');
  tab.rows.forEach(function (r) {
    if (r.entryId !== req.entryId && r.teamName.toLowerCase() === teamName.toLowerCase()) fail_('That team name is taken. Please pick another.');
  });

  var now = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd HH:mm:ss');
  var rec = row || { created: now, email: email, paid: '', entryId: req.entryId, entryNumber: nextNumber_(mine) };
  rec.updated = now; rec.name = name; rec.teamName = teamName; rec.salary = checked.salary;
  rec.pinHash = hash_(email, req.pin);
  SLOTS.forEach(function (s) { rec[s[0]] = checked.roster[s[0]]; });

  var values = [tab.headers.map(function (h) { return rec[h] === undefined ? '' : String(rec[h]); })];
  var range = tab.sheet.getRange(row ? row._row : tab.sheet.getLastRow() + 1, 1, 1, tab.headers.length);
  range.setNumberFormat('@');
  range.setValues(values);
  SpreadsheetApp.flush();
  return { entry: privateView_(rec) };
}

function checkRoster_(roster) {
  roster = roster || {};
  var byId = {}, used = {}, clean = {}, salary = 0;
  players_().forEach(function (p) { byId[p.id] = p; });
  SLOTS.forEach(function (s) {
    var id = String(roster[s[0]] || '');
    if (!id) fail_('Your team needs a player in all 8 spots.');
    var p = Object.prototype.hasOwnProperty.call(byId, id) ? byId[id] : null;
    if (!p || !p.active) fail_(id + ' is not available. Please pick someone else.');
    if (p.pos !== s[1]) fail_(p.name + ' can\'t be used at ' + s[1] + '.');
    if (used[id]) fail_(p.name + ' is on your team twice.');
    used[id] = true; clean[s[0]] = id; salary += p.salary;
  });
  if (salary > CAP) fail_('Your team costs $' + salary + ', which is over the $' + CAP + ' cap.');
  return { roster: clean, salary: salary };
}

/* ---------- sign-in ---------- */

// Returns this person's rows. A wrong PIN is refused, and 6 wrong tries pause that email for 15 minutes.
function signIn_(tab, email, pin) {
  pin = String(pin || '');
  if (!/^\d{4,8}$/.test(pin)) fail_('Your PIN must be 4 to 8 digits.');
  var mine = tab.rows.filter(function (r) { return r.email === email; });
  var saved = mine.filter(function (r) { return r.pinHash; });
  if (!saved.length) return mine;
  var cache = CacheService.getScriptCache(), key = 'tries:' + hash_(email, '').slice(0, 40);
  var tries = Number(cache.get(key) || 0);
  if (tries >= 6) fail_('Too many wrong PINs. Please wait 15 minutes, or ask Scott to reset it.');
  var h = hash_(email, pin);
  if (!saved.every(function (r) { return r.pinHash === h; })) {
    cache.put(key, String(tries + 1), 900);
    fail_('That PIN doesn\'t match this email.');
  }
  cache.remove(key);
  return mine;
}

function hash_(email, pin) {
  return Utilities.base64Encode(Utilities.computeHmacSha256Signature(email + ':' + pin, secret_()));
}

function secret_() {
  var props = PropertiesService.getScriptProperties(), s = props.getProperty('pinSecret');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('pinSecret', s); }
  return s;
}

/* ---------- reading the Sheet ---------- */

function readTab_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) fail_('The pool isn\'t set up yet.');
  var data = sheet.getDataRange().getDisplayValues();
  var headers = data[0].map(function (h) { return h.trim(); });
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    if (!data[i].join('').trim()) continue;
    var o = { _row: i + 1 };
    headers.forEach(function (h, j) { o[h] = String(data[i][j]).trim(); });
    if (name === 'Entries') o.email = o.email.toLowerCase();
    rows.push(o);
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

function players_() {
  return readTab_('Players').rows.map(function (r) {
    return {
      id: r.name + ' (' + r.team + ')', pos: r.position.toUpperCase(), name: r.name, team: r.team,
      salary: Number(r.salary.replace(/[$,]/g, '')), active: r.active.toUpperCase() !== 'FALSE'
    };
  }).filter(function (p) { return p.name && p.salary > 0; });
}

function config_() {
  var c = {};
  readTab_('Config').rows.forEach(function (r) { c[r.setting] = r.value; });
  var t = new Date(c.deadline).getTime();
  return {
    open: String(c.entriesOpen).toUpperCase() === 'TRUE',
    deadlineText: c.deadline, testCode: c.testCode,
    closed: !(Date.now() < t) && !isNaN(t), badDeadline: isNaN(t)
  };
}

function isTest_(cfg, code) { return !!cfg.testCode && String(code || '') === cfg.testCode; }

function mayEnter_(req) {
  var cfg = config_();
  if (cfg.badDeadline) fail_('The deadline isn\'t set correctly. Please let Scott know.');
  if (cfg.closed) fail_('Entries are closed. The first game has kicked off.');
  if (!cfg.open && !isTest_(cfg, req.code)) fail_('Entries aren\'t open yet.');
}

/* ---------- helpers ---------- */

function rosterOf_(r) { var o = {}; SLOTS.forEach(function (s) { o[s[0]] = r[s[0]]; }); return o; }
function privateView_(r) {
  return { entryId: r.entryId, name: r.name, teamName: r.teamName, entryNumber: Number(r.entryNumber),
    paid: /^(true|yes|y|x|paid)$/i.test(r.paid || ''), salary: Number(r.salary), roster: rosterOf_(r) };
}
function nextNumber_(mine) { return mine.some(function (r) { return Number(r.entryNumber) === 1; }) ? 2 : 1; }
function email_(v) {
  v = String(v || '').trim().toLowerCase();
  if (v.length > 120 || !/^[^\s@=+][^\s@]*@[^\s@]+\.[^\s@]+$/.test(v)) fail_('Please enter a valid email.');
  return v;
}
// Leading = + - @ ' are dropped so nothing typed into the form can run as a Sheet formula.
function text_(v, max) { return String(v || '').replace(/[\x00-\x1f]/g, ' ').replace(/^[\s=+\-@']+/, '').trim().slice(0, max); }
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail_('The site is busy. Please try again.');
  try { return fn(); } finally { lock.releaseLock(); }
}
function fail_(msg) { var e = new Error(msg); e.shown = true; throw e; }
function respond_(fn) {
  var out;
  try { out = fn(); out.ok = true; }
  catch (err) {
    if (!err.shown) console.error(err);
    out = { ok: false, error: err.shown ? err.message : 'Something went wrong. Please try again.' };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* Last year's players, for testing only. Replace the Players tab once this year's field is set. */
var LAST_YEAR_POOL = [
  ["QB", "Josh Allen", "BUF", 60],
  ["QB", "Drake Maye", "NE", 59],
  ["QB", "Matthew Stafford", "LAR", 58],
  ["QB", "Trevor Lawrence", "JAX", 55],
  ["QB", "Jalen Hurts", "PHI", 55],
  ["QB", "Bo Nix", "DEN", 52],
  ["QB", "Caleb Williams", "CHI", 50],
  ["QB", "Brock Purdy", "SF", 48],
  ["QB", "Sam Darnold", "SEA", 46],
  ["QB", "Justin Herbert", "LAC", 46],
  ["QB", "CJ Stroud", "HOU", 43],
  ["QB", "Jordan Love", "GB", 41],
  ["QB", "Bryce Young", "CAR", 40],
  ["QB", "Aaron Rodgers", "PIT", 39],
  ["QB", "Malik Willis", "GB", 24],
  ["QB", "Davis Mills", "HOU", 24],
  ["QB", "Mitchell Trubisky", "BUF", 20],
  ["QB", "Andy Dalton", "CAR", 20],
  ["QB", "Ty Bagent", "CHI", 20],
  ["QB", "Jarrett Stidham", "DEN", 20],
  ["QB", "Clayton Tune", "GB", 20],
  ["QB", "Nick Mullens", "JAX", 20],
  ["QB", "Trey Lance", "LAC", 20],
  ["QB", "Jimmy Garoppolo", "LAR", 20],
  ["QB", "Stetson Bennett", "LAR", 20],
  ["QB", "Joshua Dobbs", "NE", 20],
  ["QB", "Tanner McKee", "PHI", 20],
  ["QB", "Mason Rudolph", "PIT", 20],
  ["QB", "Will Howard", "PIT", 20],
  ["QB", "Jalen Milroe", "SEA", 20],
  ["QB", "Drew Lock", "SEA", 20],
  ["QB", "Mac Jones", "SF", 20],
  ["QB", "Sam Howell", "PHI", 20],
  ["QB", "Graham Mertz", "HOU", 20],
  ["RB", "Christian McCaffrey", "SF", 62],
  ["RB", "James Cook", "BUF", 58],
  ["RB", "Saquon Barkley", "PHI", 56],
  ["RB", "Kyren Williams", "LAR", 51],
  ["RB", "TreVeyon Henderson", "NE", 49],
  ["RB", "Travis Etienne Jr.", "JAX", 48],
  ["RB", "Josh Jacobs", "GB", 47],
  ["RB", "RJ Harvey", "DEN", 45],
  ["RB", "Kenneth Walker III", "SEA", 43],
  ["RB", "D'Andre Swift", "CHI", 40],
  ["RB", "Omarion Hampton", "LAC", 40],
  ["RB", "Jaylen Warren", "PIT", 37],
  ["RB", "Rhamondre Stevenson", "NE", 37],
  ["RB", "Kenneth Gainwell", "PIT", 35],
  ["RB", "Zach Charbonnet", "SEA", 34],
  ["RB", "Woody Marks", "HOU", 34],
  ["RB", "Rico Dowdle", "CAR", 33],
  ["RB", "Emanuel Wilson", "GB", 32],
  ["RB", "Blake Corum", "LAR", 32],
  ["RB", "Kyle Monangai", "CHI", 29],
  ["RB", "JK Dobbins", "DEN", 28],
  ["RB", "Brian Robinson Jr.", "SF", 28],
  ["RB", "Tank Bigsby", "PHI", 27],
  ["RB", "Nick Chubb", "HOU", 27],
  ["RB", "Kimani Vidal", "LAC", 25],
  ["RB", "Bhayshul Tuten", "JAX", 25],
  ["RB", "Chuba Hubbard", "CAR", 23],
  ["RB", "Ty Johnson", "BUF", 21],
  ["RB", "Terrell Jennings", "NE", 21],
  ["RB", "Chris Brooks", "GB", 19],
  ["RB", "Ray Davis", "BUF", 19],
  ["RB", "Will Shipley", "PHI", 18],
  ["RB", "Jawhar Jordan", "HOU", 18],
  ["RB", "Jaleel McLaughlin", "DEN", 18],
  ["RB", "Roschon Johnson", "CHI", 14],
  ["RB", "Tyler Badie", "DEN", 14],
  ["RB", "Isaac Guerendo", "SF", 14],
  ["RB", "Jarquez Hunter", "LAR", 14],
  ["RB", "Elijah Mitchell", "NE", 10],
  ["RB", "Kyle Juszczyuk", "SF", 10],
  ["RB", "Ronnie Rivers", "LAR", 10],
  ["RB", "Travis Homer", "CHI", 10],
  ["RB", "Dare Ogunbowale", "HOU", 10],
  ["RB", "Trevor Etienne", "CAR", 10],
  ["RB", "Jordan James", "SF", 10],
  ["RB", "Damien Martinez", "GB", 10],
  ["RB", "AJ Dillon", "PHI", 10],
  ["RB", "MarShawn Lloyd", "GB", 10],
  ["RB", "LeQuint Allen", "JAX", 10],
  ["RB", "Hassan Haskins", "LAC", 10],
  ["RB", "Jaret Patterson", "LAC", 10],
  ["RB", "D'Ernest Johnson", "NE", 10],
  ["RB", "Kaleb Johnson", "PIT", 10],
  ["RB", "George Holani", "SEA", 10],
  ["RB", "British Brooks", "HOU", 10],
  ["WR", "Puka Nacua", "LAR", 63],
  ["WR", "Jaxon Smith-Njigba", "SEA", 60],
  ["WR", "Nico Collins", "HOU", 58],
  ["WR", "AJ Brown", "PHI", 57],
  ["WR", "Davante Adams", "LAR", 54],
  ["WR", "Stefon Diggs", "NE", 53],
  ["WR", "Courtland Sutton", "DEN", 53],
  ["WR", "Tetairoa McMillan", "CAR", 50],
  ["WR", "Devonta Smith", "PHI", 50],
  ["WR", "Ladd McConkey", "LAC", 46],
  ["WR", "Jauan Jennings", "SF", 45],
  ["WR", "Jakobi Meyers", "JAX", 45],
  ["WR", "DK Metcalf", "PIT", 43],
  ["WR", "Rome Odunze", "CHI", 42],
  ["WR", "Parker Washington", "JAX", 41],
  ["WR", "Luther Burden III", "CHI", 40],
  ["WR", "Quentin Johnston", "LAC", 39],
  ["WR", "Troy Franklin", "DEN", 37],
  ["WR", "Ricky Pearsall", "SF", 37],
  ["WR", "Christian Watson", "GB", 35],
  ["WR", "Khalil Shakir", "BUF", 35],
  ["WR", "Rashid Shaheed", "SEA", 34],
  ["WR", "Brian Thomas Jr.", "JAX", 34],
  ["WR", "DJ Moore", "CHI", 34],
  ["WR", "Jalen Coker", "CAR", 33],
  ["WR", "Romeo Doubs", "GB", 30],
  ["WR", "Kayshon Boutte", "NE", 28],
  ["WR", "Keenan Allen", "LAC", 28],
  ["WR", "Jayden Higgins", "HOU", 27],
  ["WR", "Jayden Reed", "GB", 27],
  ["WR", "Kyle Williams", "NE", 25],
  ["WR", "Cooper Kupp", "SEA", 25],
  ["WR", "Matthew Golden", "GB", 24],
  ["WR", "Pat Bryant", "DEN", 24],
  ["WR", "Xavier Hutchinson", "HOU", 23],
  ["WR", "Adam Thielen", "PIT", 22],
  ["WR", "Jahan Dotson", "PHI", 22],
  ["WR", "Keon Coleman", "BUF", 21],
  ["WR", "Kendrick Bourne", "SF", 21],
  ["WR", "Dontayvion Wicks", "GB", 21],
  ["WR", "DeMario Douglas", "NE", 21],
  ["WR", "Marvin Mims Jr.", "DEN", 21],
  ["WR", "Brandin Cooks", "BUF", 20],
  ["WR", "Olamide Zaccheaus", "CHI", 20],
  ["WR", "Joshua Palmer", "BUF", 20],
  ["WR", "Mack Hollins", "NE", 20],
  ["WR", "Calvin Austin III", "PIT", 20],
  ["WR", "Justin Watson", "HOU", 20],
  ["WR", "Jaylin Noel", "HOU", 18],
  ["WR", "KeAndre Lambert-Smith", "LAC", 17],
  ["WR", "Gabe Davis", "BUF", 15],
  ["WR", "Demarcus Robinson", "SF", 14],
  ["WR", "Xavier Legette", "JAX", 14],
  ["WR", "Efton Chism III", "NE", 14],
  ["WR", "Marquez Valdes-Scantling", "PIT", 14],
  ["WR", "Curtis Samuel", "BUF", 14],
  ["WR", "Tre' Harris", "LAC", 14],
  ["WR", "Skyy Moore", "SF", 14],
  ["WR", "Tutu Atwell", "LAR", 14],
  ["WR", "Jahdae Walker", "CHI", 14],
  ["WR", "Darius Cooper", "PHI", 14],
  ["WR", "Tim Patrick", "JAX", 14],
  ["WR", "Tyrell Shavers", "BUF", 14],
  ["WR", "Christian Kirk", "HOU", 14],
  ["WR", "Lil' Jordan Humphrey", "DEN", 13],
  ["WR", "Devin Duvernay", "CHI", 13],
  ["WR", "Braxton Berrios", "HOU", 13],
  ["WR", "Scotty Miller", "PIT", 13],
  ["WR", "Xavier Smith", "LAR", 13],
  ["WR", "Konata Mumpfield", "LAR", 12],
  ["WR", "Jimmy Horn Jr.", "CAR", 12],
  ["WR", "Jordan Whittington", "LAR", 12],
  ["WR", "Jake Bobo", "SEA", 12],
  ["WR", "Derius Davis", "LAC", 12],
  ["WR", "Jordan Watkins", "SF", 12],
  ["WR", "Savion Williams", "GB", 12],
  ["WR", "Hunter Renfrow", "CAR", 10],
  ["WR", "David Moore", "CAR", 10],
  ["WR", "Brycen Tremayne", "CAR", 10],
  ["WR", "Tory Horton", "SEA", 10],
  ["WR", "Ben Skowronek", "PIT", 10],
  ["WR", "Roman Wilson", "PIT", 10],
  ["WR", "Britain Covey", "PHI", 10],
  ["TE", "George Kittle", "SF", 50],
  ["TE", "Hunter Henry", "NE", 42],
  ["TE", "Dalton Kincaid", "BUF", 40],
  ["TE", "Dallas Goedert", "PHI", 40],
  ["TE", "Colston Loveland", "CHI", 39],
  ["TE", "Dalton Schultz", "HOU", 36],
  ["TE", "Brenton Strange", "JAX", 34],
  ["TE", "Colby Parkinson", "LAR", 32],
  ["TE", "Pat Freiermuth", "PIT", 30],
  ["TE", "Tyler Higbee", "LAR", 30],
  ["TE", "Evan Engram", "DEN", 26],
  ["TE", "Oronde Gadsden II", "LAC", 24],
  ["TE", "AJ Barner", "SEA", 24],
  ["TE", "Dawson Knox", "BUF", 24],
  ["TE", "Jonnu Smith", "PIT", 22],
  ["TE", "Luke Musgrave", "GB", 22],
  ["TE", "Cole Kmet", "CHI", 20],
  ["TE", "Tommy Tremble", "CAR", 16],
  ["TE", "Jake Tonges", "SF", 14],
  ["TE", "Austin Hooper", "NE", 14],
  ["TE", "Terrance Ferguson", "LAR", 13],
  ["TE", "Grant Calcaterra", "PHI", 13],
  ["TE", "Cade Stover", "HOU", 12],
  ["TE", "Adam Trautman", "DEN", 12],
  ["TE", "Jackson Hawes", "BUF", 12],
  ["TE", "Mitchell Evans", "CAR", 10],
  ["TE", "Ross Dwelley", "SF", 10],
  ["TE", "Johnny Mundt", "JAX", 10],
  ["TE", "Quintin Morris", "JAX", 10],
  ["TE", "Will Dissly", "SEA", 10],
  ["TE", "Lucas Krull", "DEN", 10],
  ["TE", "John FitzPatrick", "GB", 10],
  ["TE", "Harrison Bryant", "HOU", 10],
  ["TE", "Davis Allen", "LAR", 10],
  ["TE", "Elijah Arroyo", "SEA", 10],
  ["TE", "Luke Farrell", "SF", 10],
  ["K", "Jason Myers", "SEA", 30],
  ["K", "Ka'imi Fairbairn", "HOU", 27],
  ["K", "Matt Prater", "BUF", 25],
  ["K", "Harrison Mevis", "LAR", 24],
  ["K", "Andy Borregales", "NE", 24],
  ["K", "Jake Elliot", "PHI", 23],
  ["K", "Cam Little", "JAX", 23],
  ["K", "Cameron Dicker", "LAC", 23],
  ["K", "Eddy Pineiro", "SF", 22],
  ["K", "Cairo Santos", "CHI", 22],
  ["K", "Wil Lutz", "DEN", 22],
  ["K", "Chris Boswell", "PIT", 22],
  ["K", "Brandon McManus", "GB", 20],
  ["K", "Ryan Fitzgerald", "CAR", 19],
  ["DEF", "Seattle", "SEA", 28],
  ["DEF", "Denver", "DEN", 27],
  ["DEF", "Houston", "HOU", 26],
  ["DEF", "New England", "NE", 25],
  ["DEF", "LA Rams", "LAR", 25],
  ["DEF", "Jacksonville", "JAX", 23],
  ["DEF", "Philadelphia", "PHI", 23],
  ["DEF", "Pittsburgh", "PIT", 21],
  ["DEF", "LA Chargers", "LAC", 19],
  ["DEF", "Buffalo", "BUF", 19],
  ["DEF", "Chicago", "CHI", 18],
  ["DEF", "San Francisco", "SF", 17],
  ["DEF", "Green Bay", "GB", 16],
  ["DEF", "Carolina", "CAR", 16]
];
