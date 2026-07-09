# Proof of Attendance

A lightweight web app for cryptographically chained, dual-confirmed proof of learning — designed for informal education, apprenticeships, and skill-transfer in the informal economy.

**The problem:** Community tutoring, apprenticeships, and informal skill-transfer have zero record-keeping. A young person can spend 2 years learning tailoring from a master and have no verifiable record when applying for a job or loan.

**The solution:** A lightweight app where mentors and mentees jointly log sessions. Both parties must cryptographically confirm each session, preventing one-sided fake claims. Sessions are chained via SHA-256 hashes, creating a tamper-evident, portable "informal transcript."

---

## Features

- **Dual-confirmation logging** — both mentor and mentee must confirm each session with their ECDSA P-256 cryptographic signature
- **Tamper-evident chain** — each session's SHA-256 hash includes the previous session's hash, forming a verifiable blockchain per mentor-mentee pair
- **Portable transcripts** — export a JSON transcript of all confirmed sessions with cryptographic integrity hash
- **On-chain verification** — verify individual sessions or entire learning chains via a public API
- **JWT authentication** — secure login with bcrypt password hashing
- **Dashboard analytics** — session counts, hours logged, pending confirmations

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment (optional — defaults work out of the box)
cp .env.example .env
# Edit .env if needed (JWT_SECRET, PORT, etc.)

# 3. Start the server
npm start

# 4. Open http://localhost:3000 in your browser
```

## Seed with demo data

```bash
npm run seed
```

This creates demo accounts:
| Role   | Username        | Display Name     | Password  |
|--------|-----------------|------------------|-----------|
| Mentor | `ade_tailor`    | Ade the Tailor   | `demo1234`|
| Mentee | `chidi_app`     | Chidi Apprentice | `demo1234`|
| Mentee | `amina_learner` | Amina Learner    | `demo1234`|

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│                    Browser (SPA)                │
│  Login · Dashboard · Sessions · Transcript ·    │
│  Verification                                   │
└──────────────────────┬──────────────────────────┘
                       │ REST API (JSON)
┌──────────────────────▼──────────────────────────┐
│              Node.js + Express Server            │
│  · JWT auth middleware                           │
│  · bcrypt password hashing                       │
│  · Rate limiting                                 │
│  · Request logging (morgan)                      │
├─────────────────────────────────────────────────┤
│  Database Layer (sql.js / SQLite via WASM)       │
│  · users table                                   │
│  · sessions table (hash-chained)                 │
├─────────────────────────────────────────────────┤
│  Crypto Layer (Node crypto)                      │
│  · ECDSA P-256 key generation per user           │
│  · SHA-256 chain hashing                         │
│  · Digital signatures on each session            │
└─────────────────────────────────────────────────┘
```

### How the Chain Works

1. A mentor creates a session. The server computes a SHA-256 hash of `{mentor_id, mentee_id, topic, duration, notes, date, previous_hash}`.
2. The mentor's session is immediately signed with their ECDSA private key (auto-confirmed).
3. The mentee independently confirms by signing the same data with their own key.
4. The next session includes the previous session's hash — forming a chain.
5. Any alteration of a past session breaks the chain, making tampering detectable.

### API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/api/auth/register` | No | Create account (returns JWT) |
| POST | `/api/auth/login` | No | Login (returns JWT + sessions) |
| GET | `/api/auth/me` | Yes | Current user info |
| GET | `/api/users` | Optional | List all users |
| GET | `/api/users/:id` | Optional | Get user by ID |
| POST | `/api/sessions` | Yes (mentor) | Create session |
| GET | `/api/sessions` | Yes | List sessions (filterable) |
| GET | `/api/sessions/:id` | No | Get session details |
| POST | `/api/sessions/:id/confirm` | Yes | Confirm a session |
| GET | `/api/transcript/:userId` | No | Get confirmed transcript |
| GET | `/api/transcript/:userId/export` | No | Export transcript as JSON |
| GET | `/api/verify/session/:id` | No | Verify session integrity |
| GET | `/api/verify/chain/:mentorId/:menteeId` | No | Verify full chain |
| GET | `/api/health` | No | Server health check |

---

## Project Structure

```
├── server.js          # Express server, API routes, crypto
├── seed.js            # Demo data seeder
├── .env               # Environment variables
├── .env.example       # Environment variable template
├── package.json
├── README.md
├── public/
│   ├── index.html     # SPA HTML shell
│   ├── style.css      # Application styles
│   └── app.js         # Frontend application logic
├── keys/              # Per-user ECDSA key pairs (auto-generated)
└── attendance.db      # SQLite database (auto-created)
```

---

## Security Notes

- **JWT tokens** expire after 7 days. In production, set a strong `JWT_SECRET` in `.env`.
- **ECDSA P-256 keys** are generated per user on registration and stored in the `keys/` directory.
- **bcrypt** with 10 salt rounds is used for password hashing.
- **Rate limiting** (30 requests per 15 min) is applied to auth endpoints.
- In a production deployment, consider:
  - Moving keys to a hardware security module or vault
  - Using HTTPS (required for production)
  - Adding database encryption
  - Implementing session revocation

---

## Development

```bash
# Watch mode (restarts on file changes)
npm run dev

# Seed demo data
npm run seed
```

Requires Node.js 18+.

---

## License

MIT
