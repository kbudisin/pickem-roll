# Pick'em Roll — NBA Fantasy Basketball

Full-stack web application for NBA fantasy basketball. Build your dream team, compete in leagues, and track live NBA games with real-time scoring.

## Features

- **Fantasy Teams** — Draft NBA players within a $100M budget, manage a 10-player roster (5 starters, 1 sixth man, 4 bench)
- **Live Scoring** — Real-time fantasy points calculated from actual NBA game stats via ESPN API
- **League System** — Create or join private/public leagues, compete in weekly rounds, chat with league members
- **Dashboard** — Track today's games, view box scores, monitor your players' performance
- **Schedule & Standings** — Browse NBA schedule by date, view global and league standings
- **Captain System** — Designate a captain for 1.5x point multiplier
- **Automated Rounds** — Weekly rounds with averaged fantasy points per game, automatic finalization

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Angular 19, TypeScript, SCSS |
| Backend | Node.js, Express.js |
| Database | PostgreSQL (Supabase) |
| Auth | Supabase Auth (JWT) |
| Real-time | Supabase Realtime (WebSocket) |
| Data Source | ESPN API |
| Scheduling | node-cron |

## Project Structure

```
├── client/                 # Angular 19 SPA
│   └── src/app/
│       ├── core/           # Services, guards, interceptors
│       ├── features/       # Page components (dashboard, leagues, etc.)
│       └── shared/         # Shared components, utils, constants
├── server/                 # Express REST API
│   └── src/
│       ├── routes/         # API route handlers
│       ├── services/       # Business logic, ESPN integration, scoring
│       ├── middleware/      # Auth middleware
│       └── tests/          # Unit tests
└── supabase/
    └── migrations/         # Database schema (11 migrations)
```

## Scoring System

| Stat | Points |
|------|--------|
| Points (PTS) | +1.0 |
| Offensive Rebound | +1.5 |
| Defensive Rebound | +1.25 |
| Assist | +1.75 |
| Steal | +2.0 |
| Block | +2.0 |
| Turnover | -1.5 |
| Missed FG | -0.75 |
| Missed FT | -1.0 |
| Double-double | +5 bonus |
| Triple-double | +10 bonus |
| 3PM (3+) | +1 to +10 tiered bonus |
| Team Win | +5% total FP |

**Slot Multipliers:** Captain 1.5x, Starter 1.0x, Sixth Man 0.75x, Bench 0.5x

## Getting Started

### Prerequisites

- Node.js 18+
- npm
- [Supabase](https://supabase.com) project

### Database Setup

Run the SQL migrations in order from `supabase/migrations/` in your Supabase SQL Editor (001 through 010).

### Server

```bash
cd server
npm install
cp .env.example .env
# Edit .env with your Supabase credentials
npm start
```

### Client

```bash
cd client
npm install
cp src/environments/environment.example.ts src/environments/environment.ts
cp src/environments/environment.prod.example.ts src/environments/environment.prod.ts
# Edit environment files with your API URL and Supabase credentials
ng serve
```

The app runs at `http://localhost:4200` with the API at `http://localhost:3000`.

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/players` | List all NBA players with stats |
| GET | `/api/games/scoreboard/:date` | Games for a specific date |
| GET | `/api/games/:id/boxscore` | Box score for a game |
| POST | `/api/fantasy-teams` | Create a fantasy team |
| GET | `/api/fantasy-teams/my-team` | Get current user's team |
| POST | `/api/fantasy-teams/transfer` | Transfer a player |
| POST | `/api/leagues` | Create a league |
| POST | `/api/leagues/join` | Join a league |
| GET | `/api/leagues/:id` | League details with standings |
| GET | `/api/standings` | Global standings |
| GET | `/api/rounds/current` | Current round info |
| GET | `/api/dashboard` | Dashboard data (team, games, scores) |

All endpoints except players and games require JWT authentication.

## Automated Tasks

| Schedule | Task |
|----------|------|
| Every 30s (during games) | Poll live scores, update fantasy points |
| 11:00 AM ET | Check today's NBA schedule |
| 6:00 PM ET | Re-check schedule before tip-off |
| 3:00 AM | Generate upcoming weekly rounds |
| 4:00 AM | Sync player stats and season averages |

## Screenshots

### Landing Page
![Landing](screenshots/00-landing.jpg)

### Dashboard
![Dashboard](screenshots/01-dashboard-v2.png)

### My Team
![My Team](screenshots/06-my-team.png)

### Captain Selection
![Captain](screenshots/07-captain-select.png)

### Box Score & Fantasy Points
| Box Score | Fantasy Points Breakdown |
|-----------|-------------------------|
| ![Box Score](screenshots/02-boxscore.png) | ![FP Breakdown](screenshots/03-fantasy-points.png) |

### Teams & Players
![Players](screenshots/08-players.png)

### NBA Teams
![Teams](screenshots/09-nba-teams.png)

### Team Detail
![Team Detail](screenshots/10-team-detail.png)

### Schedule
![Schedule](screenshots/11-schedule.png)

### Leagues
![Leagues](screenshots/12-leagues.png)

### Rules
![Rules](screenshots/13-rules.png)

## License

This project was built as a diploma thesis at TVZ (Tehnicko veleuciliste u Zagrebu).
