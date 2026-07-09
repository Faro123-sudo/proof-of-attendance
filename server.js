require('dotenv').config();
const express = require('express');
const initSqlJs = require('sql.js');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const cors = require('cors');

const app = express();
const PORT = parseInt(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-production';
const DB_PATH = path.resolve(process.env.DB_PATH || './attendance.db');
const KEY_DIR = path.resolve(process.env.KEY_DIR || './keys');

if (!fs.existsSync(KEY_DIR)) {
  fs.mkdirSync(KEY_DIR, { recursive: true });
}

let db;

function saveDB() {
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function exec(sql, params = []) {
  db.run(sql, params);
  saveDB();
}

function queryOne(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function insert(sql, params = []) {
  db.run(sql, params);
  const id = db.exec("SELECT last_insert_rowid() AS id")[0].values[0][0];
  saveDB();
  return id;
}

async function initDB() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT CHECK(role IN ('mentor','mentee')) NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mentor_id INTEGER NOT NULL,
    mentee_id INTEGER NOT NULL,
    topic TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    notes TEXT DEFAULT '',
    session_date TEXT NOT NULL,
    previous_hash TEXT,
    chain_hash TEXT NOT NULL,
    mentor_confirmed INTEGER DEFAULT 0,
    mentee_confirmed INTEGER DEFAULT 0,
    mentor_confirmed_at TEXT,
    mentee_confirmed_at TEXT,
    mentor_signature TEXT,
    mentee_signature TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (mentor_id) REFERENCES users(id),
    FOREIGN KEY (mentee_id) REFERENCES users(id)
  )`);
  db.run("CREATE INDEX IF NOT EXISTS idx_sessions_mentor ON sessions(mentor_id)");
  db.run("CREATE INDEX IF NOT EXISTS idx_sessions_mentee ON sessions(mentee_id)");
  db.run("CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(session_date)");
  db.run("CREATE INDEX IF NOT EXISTS idx_sessions_chain ON sessions(mentor_id, mentee_id, id)");
  saveDB();
}

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(morgan('dev'));
app.use(express.static(path.join(__dirname, 'public')));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many attempts, try again later' }
});

function generateKeyPair(userId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  fs.writeFileSync(path.join(KEY_DIR, `user_${userId}_pub.pem`), publicKey);
  fs.writeFileSync(path.join(KEY_DIR, `user_${userId}_priv.pem`), privateKey);
}

function loadPrivateKey(userId) {
  const p = path.join(KEY_DIR, `user_${userId}_priv.pem`);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

function loadPublicKey(userId) {
  const p = path.join(KEY_DIR, `user_${userId}_pub.pem`);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

function signData(data, userId) {
  const key = loadPrivateKey(userId);
  if (!key) return null;
  const s = crypto.createSign('SHA256');
  s.update(data);
  s.end();
  return s.sign(key, 'hex');
}

function verifySignature(data, signature, userId) {
  const key = loadPublicKey(userId);
  if (!key) return false;
  const v = crypto.createVerify('SHA256');
  v.update(data);
  v.end();
  return v.verify(key, signature, 'hex');
}

function computeHash(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

function getSessionDetail(id) {
  return queryOne(`SELECT s.*, u1.display_name AS mentor_name, u2.display_name AS mentee_name
    FROM sessions s JOIN users u1 ON s.mentor_id = u1.id JOIN users u2 ON s.mentee_id = u2.id WHERE s.id = ?`, [id]);
}

function sanitizeUser(u) {
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role, created_at: u.created_at };
}

function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    req.user = jwt.verify(header.split(' ')[1], JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function optionalAuth(req, res, next) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try { req.user = jwt.verify(header.split(' ')[1], JWT_SECRET); } catch {}
  }
  next();
}

app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const { username, display_name, password, role } = req.body;
    if (!username || !display_name || !password || !role) {
      return res.status(400).json({ error: 'username, display_name, password, and role are required' });
    }
    if (typeof username !== 'string' || username.length < 2 || username.length > 30) {
      return res.status(400).json({ error: 'Username must be 2-30 characters' });
    }
    if (typeof display_name !== 'string' || display_name.length < 1 || display_name.length > 100) {
      return res.status(400).json({ error: 'Display name must be 1-100 characters' });
    }
    if (typeof password !== 'string' || password.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }
    if (!['mentor', 'mentee'].includes(role)) {
      return res.status(400).json({ error: 'Role must be "mentor" or "mentee"' });
    }
    const existing = queryOne('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    const password_hash = await bcrypt.hash(password, 10);
    const userId = insert(
      'INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)',
      [username.trim(), display_name.trim(), role, password_hash]
    );
    generateKeyPair(userId);
    const token = jwt.sign({ id: userId, username, role }, JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({
      token,
      user: { id: userId, username, display_name: display_name.trim(), role },
      message: 'Account created. Cryptographic key pair generated.'
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required' });
    }
    const user = queryOne('SELECT * FROM users WHERE username = ?', [username]);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    const sessions = queryAll(`SELECT s.*, u1.display_name AS mentor_name, u2.display_name AS mentee_name
      FROM sessions s JOIN users u1 ON s.mentor_id = u1.id JOIN users u2 ON s.mentee_id = u2.id
      WHERE s.mentor_id = ? OR s.mentee_id = ? ORDER BY s.created_at DESC`, [user.id, user.id]);
    res.json({ token, user: sanitizeUser(user), sessions });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.get('/api/auth/me', auth, (req, res) => {
  const user = queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(sanitizeUser(user));
});

app.get('/api/users', optionalAuth, (req, res) => {
  const users = queryAll('SELECT id, username, display_name, role, created_at FROM users ORDER BY display_name ASC');
  res.json(users);
});

app.get('/api/users/:id', optionalAuth, (req, res) => {
  const user = queryOne('SELECT * FROM users WHERE id = ?', [parseInt(req.params.id)]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(sanitizeUser(user));
});

app.post('/api/sessions', auth, (req, res) => {
  try {
    const { mentee_id, topic, duration_minutes, notes, session_date } = req.body;
    const mentor_id = req.user.id;
    if (req.user.role !== 'mentor') {
      return res.status(403).json({ error: 'Only mentors can create sessions' });
    }
    if (!mentee_id || !topic || !duration_minutes || !session_date) {
      return res.status(400).json({ error: 'mentee_id, topic, duration_minutes, and session_date are required' });
    }
    if (typeof topic !== 'string' || topic.length < 1 || topic.length > 200) {
      return res.status(400).json({ error: 'Topic must be 1-200 characters' });
    }
    if (typeof duration_minutes !== 'number' || duration_minutes < 1 || duration_minutes > 1440) {
      return res.status(400).json({ error: 'Duration must be 1-1440 minutes' });
    }
    const mentee = queryOne('SELECT * FROM users WHERE id = ? AND role = ?', [mentee_id, 'mentee']);
    if (!mentee) return res.status(400).json({ error: 'Mentee not found' });
    const last = queryOne(`SELECT chain_hash FROM sessions
      WHERE mentor_id = ? AND mentee_id = ? ORDER BY id DESC LIMIT 1`, [mentor_id, mentee_id]);
    const previous_hash = last ? last.chain_hash : null;
    const sessionData = { mentor_id, mentee_id, topic, duration_minutes, notes: notes || '', session_date, previous_hash };
    const chain_hash = computeHash(sessionData);
    const sessionId = insert(`INSERT INTO sessions
      (mentor_id, mentee_id, topic, duration_minutes, notes, session_date, previous_hash, chain_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [mentor_id, mentee_id, topic, duration_minutes, notes || '', session_date, previous_hash, chain_hash]);
    const sigData = `session_${sessionId}_${chain_hash}`;
    const signature = signData(sigData, mentor_id);
    exec('UPDATE sessions SET mentor_confirmed = 1, mentor_confirmed_at = datetime(\'now\'), mentor_signature = ? WHERE id = ?', [signature, sessionId]);
    res.status(201).json(getSessionDetail(sessionId));
  } catch (err) {
    console.error('Create session error:', err);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

app.get('/api/sessions', auth, (req, res) => {
  const { status, mentor, mentee, search, limit } = req.query;
  let sql = `SELECT s.*, u1.display_name AS mentor_name, u2.display_name AS mentee_name
    FROM sessions s JOIN users u1 ON s.mentor_id = u1.id JOIN users u2 ON s.mentee_id = u2.id WHERE 1=1`;
  const params = [];
  if (status === 'pending') {
    sql += ' AND (s.mentor_confirmed = 0 OR s.mentee_confirmed = 0)';
  } else if (status === 'confirmed') {
    sql += ' AND s.mentor_confirmed = 1 AND s.mentee_confirmed = 1';
  }
  if (mentor) { sql += ' AND s.mentor_id = ?'; params.push(parseInt(mentor)); }
  if (mentee) { sql += ' AND s.mentee_id = ?'; params.push(parseInt(mentee)); }
  if (search) { sql += ' AND (s.topic LIKE ? OR s.notes LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
  sql += ' ORDER BY s.created_at DESC';
  if (limit) { sql += ' LIMIT ?'; params.push(parseInt(limit)); }
  res.json(queryAll(sql, params));
});

app.get('/api/sessions/:id', (req, res) => {
  const session = getSessionDetail(parseInt(req.params.id));
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json(session);
});

app.post('/api/sessions/:id/confirm', auth, (req, res) => {
  try {
    const sessionId = parseInt(req.params.id);
    const session = queryOne('SELECT * FROM sessions WHERE id = ?', [sessionId]);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.mentor_id !== req.user.id && session.mentee_id !== req.user.id) {
      return res.status(403).json({ error: 'You are not part of this session' });
    }
    if (req.user.role === 'mentor' && session.mentor_confirmed) {
      return res.status(400).json({ error: 'Already confirmed as mentor' });
    }
    if (req.user.role === 'mentee' && session.mentee_confirmed) {
      return res.status(400).json({ error: 'Already confirmed as mentee' });
    }
    const sigData = `session_${sessionId}_${session.chain_hash}`;
    const signature = signData(sigData, req.user.id);
    if (req.user.role === 'mentor') {
      exec('UPDATE sessions SET mentor_confirmed = 1, mentor_confirmed_at = datetime(\'now\'), mentor_signature = ? WHERE id = ?', [signature, sessionId]);
    } else {
      exec('UPDATE sessions SET mentee_confirmed = 1, mentee_confirmed_at = datetime(\'now\'), mentee_signature = ? WHERE id = ?', [signature, sessionId]);
    }
    res.json(getSessionDetail(sessionId));
  } catch (err) {
    console.error('Confirm error:', err);
    res.status(500).json({ error: 'Confirmation failed' });
  }
});

app.get('/api/transcript/:userId', (req, res) => {
  const user = queryOne('SELECT * FROM users WHERE id = ?', [parseInt(req.params.userId)]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const sessions = queryAll(`SELECT s.*, u1.display_name AS mentor_name, u2.display_name AS mentee_name
    FROM sessions s JOIN users u1 ON s.mentor_id = u1.id JOIN users u2 ON s.mentee_id = u2.id
    WHERE (s.mentor_id = ? OR s.mentee_id = ?) AND s.mentor_confirmed = 1 AND s.mentee_confirmed = 1
    ORDER BY s.session_date ASC`, [user.id, user.id]);
  const totalMinutes = sessions.reduce((s, x) => s + x.duration_minutes, 0);
  res.json({
    user: sanitizeUser(user),
    total_sessions: sessions.length,
    total_hours: Math.round(totalMinutes / 60 * 10) / 10,
    sessions: sessions.map(s => ({
      id: s.id, topic: s.topic, duration_minutes: s.duration_minutes, notes: s.notes,
      session_date: s.session_date, mentor: s.mentor_name, mentee: s.mentee_name,
      chain_hash: s.chain_hash, previous_hash: s.previous_hash,
      mentor_signature: s.mentor_signature, mentee_signature: s.mentee_signature,
      mentor_confirmed_at: s.mentor_confirmed_at, mentee_confirmed_at: s.mentee_confirmed_at
    })),
    generated_at: new Date().toISOString()
  });
});

app.get('/api/transcript/:userId/export', (req, res) => {
  const user = queryOne('SELECT * FROM users WHERE id = ?', [parseInt(req.params.userId)]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const sessions = queryAll(`SELECT s.*, u1.display_name AS mentor_name, u2.display_name AS mentee_name
    FROM sessions s JOIN users u1 ON s.mentor_id = u1.id JOIN users u2 ON s.mentee_id = u2.id
    WHERE (s.mentor_id = ? OR s.mentee_id = ?) AND s.mentor_confirmed = 1 AND s.mentee_confirmed = 1
    ORDER BY s.session_date ASC`, [user.id, user.id]);
  const totalMinutes = sessions.reduce((s, x) => s + x.duration_minutes, 0);
  const transcript = {
    transcript_version: "2.0",
    system: { name: "Proof of Attendance", url: "https://github.com/your-org/proof-of-attendance" },
    issued_at: new Date().toISOString(),
    recipient: sanitizeUser(user),
    summary: {
      total_sessions: sessions.length,
      total_hours: Math.round(totalMinutes / 60 * 10) / 10,
      date_range: sessions.length ? { from: sessions[0].session_date, to: sessions[sessions.length - 1].session_date } : null
    },
    sessions: sessions.map(s => ({
      id: s.id, topic: s.topic, duration_minutes: s.duration_minutes, notes: s.notes,
      date: s.session_date, mentor: s.mentor_name, mentee: s.mentee_name,
      chain_hash: s.chain_hash, previous_hash: s.previous_hash,
      mentor_signature: s.mentor_signature, mentee_signature: s.mentee_signature
    }))
  };
  transcript.integrity_hash = computeHash(transcript);
  res.json(transcript);
});

app.get('/api/verify/session/:id', (req, res) => {
  const session = getSessionDetail(parseInt(req.params.id));
  if (!session) return res.status(404).json({ error: 'Session not found' });
  const vd = { mentor_id: session.mentor_id, mentee_id: session.mentee_id,
    topic: session.topic, duration_minutes: session.duration_minutes, notes: session.notes,
    session_date: session.session_date, previous_hash: session.previous_hash };
  const hashValid = computeHash(vd) === session.chain_hash;
  let mSig = false, cSig = false;
  if (session.mentor_signature) mSig = verifySignature(`session_${session.id}_${session.chain_hash}`, session.mentor_signature, session.mentor_id);
  if (session.mentee_signature) cSig = verifySignature(`session_${session.id}_${session.chain_hash}`, session.mentee_signature, session.mentee_id);
  let chainValid = true;
  if (session.previous_hash) {
    const prev = queryOne('SELECT chain_hash FROM sessions WHERE id = (SELECT MAX(id) FROM sessions WHERE id < ? AND mentor_id = ? AND mentee_id = ?)', [session.id, session.mentor_id, session.mentee_id]);
    if (prev && prev.chain_hash !== session.previous_hash) chainValid = false;
  }
  res.json({
    session: { id: session.id, topic: session.topic, date: session.session_date, mentor: session.mentor_name, mentee: session.mentee_name, confirmed: session.mentor_confirmed && session.mentee_confirmed },
    checks: { hash_integrity: hashValid, mentor_signature: mSig, mentee_signature: cSig, chain_link: chainValid, passed: hashValid && chainValid }
  });
});

app.get('/api/verify/chain/:mentorId/:menteeId', (req, res) => {
  const sessions = queryAll('SELECT * FROM sessions WHERE mentor_id = ? AND mentee_id = ? ORDER BY id ASC', [parseInt(req.params.mentorId), parseInt(req.params.menteeId)]);
  const blocks = [];
  let broken = false;
  for (const s of sessions) {
    const vd = { mentor_id: s.mentor_id, mentee_id: s.mentee_id,
      topic: s.topic, duration_minutes: s.duration_minutes, notes: s.notes,
      session_date: s.session_date, previous_hash: s.previous_hash };
    const hashValid = computeHash(vd) === s.chain_hash;
    const linkOk = !s.previous_hash || blocks.length === 0 || s.previous_hash === blocks[blocks.length - 1].chain_hash;
    if (!linkOk) broken = true;
    blocks.push({ id: s.id, chain_hash: s.chain_hash, previous_hash: s.previous_hash, hash_ok: hashValid, link_ok: linkOk });
  }
  res.json({
    mentor_id: parseInt(req.params.mentorId), mentee_id: parseInt(req.params.menteeId),
    total: sessions.length, intact: !broken && blocks.every(b => b.hash_ok), blocks
  });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok', version: '2.0.0',
    uptime: process.uptime(),
    users: queryOne('SELECT COUNT(*) AS count FROM users').count,
    sessions: queryOne('SELECT COUNT(*) AS count FROM sessions').count
  });
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

initDB().then(() => {
  app.listen(PORT, () => {
    console.log(`Proof of Attendance v2 running on http://localhost:${PORT}`);
    console.log(`  DB: ${DB_PATH}`);
    console.log(`  Keys: ${KEY_DIR}`);
    console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
  });
});
