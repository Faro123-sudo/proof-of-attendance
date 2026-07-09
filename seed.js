/**
 * Seed script — creates demo data for development.
 * Usage: npm run seed
 */
require('dotenv').config();
const initSqlJs = require('sql.js');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.resolve(process.env.DB_PATH || './attendance.db');
const KEY_DIR = path.resolve(process.env.KEY_DIR || './keys');

if (!fs.existsSync(KEY_DIR)) {
  fs.mkdirSync(KEY_DIR, { recursive: true });
}

function saveDB(db) {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}

function generateKeyPair(userId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  fs.writeFileSync(path.join(KEY_DIR, `user_${userId}_pub.pem`), publicKey);
  fs.writeFileSync(path.join(KEY_DIR, `user_${userId}_priv.pem`), privateKey);
}

function signData(data, userId) {
  const p = path.join(KEY_DIR, `user_${userId}_priv.pem`);
  if (!fs.existsSync(p)) return null;
  const key = fs.readFileSync(p, 'utf8');
  const s = crypto.createSign('SHA256');
  s.update(data);
  s.end();
  return s.sign(key, 'hex');
}

function computeHash(data) {
  return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

async function seed() {
  console.log('Seeding database...');

  const SQL = await initSqlJs();
  const db = new SQL.Database();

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

  const password_hash = await bcrypt.hash('demo1234', 10);

  // Mentor
  db.run('INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)',
    ['ade_tailor', 'Ade the Tailor', 'mentor', password_hash]);
  generateKeyPair(1);

  // Mentees
  db.run('INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)',
    ['chidi_app', 'Chidi Apprentice', 'mentee', password_hash]);
  generateKeyPair(2);

  db.run('INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)',
    ['amina_learner', 'Amina Learner', 'mentee', password_hash]);
  generateKeyPair(3);

  const sessions = [
    { mentor: 1, mentee: 2, topic: 'Pattern Drafting — Shirt Making', dur: 120, notes: 'Basic body measurements and pattern drafting for a standard shirt', date: '2026-06-10' },
    { mentor: 1, mentee: 2, topic: 'Fabric Cutting & Layout', dur: 90, notes: 'Grain lines, layout optimization, cutting techniques', date: '2026-06-14' },
    { mentor: 1, mentee: 2, topic: 'Sewing Machine Operations', dur: 150, notes: 'Thread tension, stitch types, machine maintenance', date: '2026-06-18' },
    { mentor: 1, mentee: 2, topic: 'Customer Consultation', dur: 60, notes: 'How to take measurements, style recommendations, pricing', date: '2026-06-22' },
    { mentor: 1, mentee: 3, topic: 'Introduction to Tailoring', dur: 100, notes: 'Tools, terminology, basic stitches', date: '2026-06-20' },
    { mentor: 1, mentee: 3, topic: 'Taking Body Measurements', dur: 80, notes: 'Standard measurement points, recording, sizing', date: '2026-06-25' },
  ];

  let prevHashes = {};

  for (const s of sessions) {
    const key = `${s.mentor}-${s.mentee}`;
    const previous_hash = prevHashes[key] || null;
    const data = { mentor_id: s.mentor, mentee_id: s.mentee, topic: s.topic, duration_minutes: s.dur, notes: s.notes, session_date: s.date, previous_hash };
    const chain_hash = computeHash(data);

    // id is auto-increment starting from 1
    const existingIds = db.exec("SELECT COUNT(*) AS c FROM sessions")[0].values[0][0];
    const sessionId = existingIds + 1;

    db.run(`INSERT INTO sessions (mentor_id, mentee_id, topic, duration_minutes, notes, session_date, previous_hash, chain_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.mentor, s.mentee, s.topic, s.dur, s.notes, s.date, previous_hash, chain_hash]);

    const sigData = `session_${sessionId}_${chain_hash}`;

    // Mentor signs
    const mSig = signData(sigData, s.mentor);
    // Mentee confirms half of them
    const shouldConfirm = Math.random() > 0.33;

    if (shouldConfirm) {
      const cSig = signData(sigData, s.mentee);
      db.run(`UPDATE sessions SET mentor_confirmed = 1, mentor_confirmed_at = datetime('now'), mentor_signature = ?,
        mentee_confirmed = 1, mentee_confirmed_at = datetime('now'), mentee_signature = ? WHERE id = ?`,
        [mSig, cSig, sessionId]);
    } else {
      db.run(`UPDATE sessions SET mentor_confirmed = 1, mentor_confirmed_at = datetime('now'), mentor_signature = ? WHERE id = ?`,
        [mSig, sessionId]);
    }

    prevHashes[key] = chain_hash;
  }

  saveDB(db);

  console.log('Seed complete!');
  console.log('');
  console.log('Demo accounts (password for all: demo1234):');
  console.log('  Mentor: ade_tailor (Ade the Tailor)');
  console.log('  Mentee: chidi_app (Chidi Apprentice)');
  console.log('  Mentee: amina_learner (Amina Learner)');
  console.log('');
  console.log(`Created ${sessions.length} sessions (some confirmed, some pending).`);
}

seed().catch(err => {
  console.error('Seed failed:', err);
  process.exit(1);
});
