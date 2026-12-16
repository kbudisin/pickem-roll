require('dotenv').config();
const express     = require('express');
const cors        = require('cors');
const helmet      = require('helmet');
const compression = require('compression');
const rateLimit   = require('express-rate-limit');
const cron        = require('node-cron');
const { startLivePolling }  = require('./services/live-polling.service');
const { runStatsSeed, recalcFantasyPpg } = require('./services/seed.service');
const { generateUpcomingRounds } = require('./services/round-generator.service');
const { SEASON } = require('./config/constants');

const app  = express();
const PORT = process.env.PORT || 3000;

// ─── Middleware ───────────────────────────────────────────────
app.use(helmet());
app.use(compression());
app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:4200' }));
app.use(express.json({ limit: '10kb' }));
app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests — slow down' },
}));

// ─── Routes ──────────────────────────────────────────────────
app.use('/api/dashboard',     require('./routes/dashboard.routes'));
app.use('/api/players',       require('./routes/players.routes'));
app.use('/api/leagues',       require('./routes/leagues.routes'));
app.use('/api/fantasy-teams', require('./routes/fantasy-teams.routes'));
app.use('/api/standings',     require('./routes/standings.routes'));
app.use('/api/games',         require('./routes/games.routes'));
app.use('/api/seed',          require('./routes/seed.routes'));
app.use('/api/rounds',        require('./routes/rounds.routes'));

// ─── Health check ─────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Start server ─────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`Pick'em Roll server running on port ${PORT}`);

  // Live game polling — every 2 min during game hours
  startLivePolling();

  // Recalc fantasy_ppg from actual game data on startup
  recalcFantasyPpg(SEASON).catch(err =>
    console.error('[Startup] recalcFantasyPpg failed:', err.message)
  );

  // Generate upcoming rounds on startup (in case cron was missed while server was off)
  generateUpcomingRounds().then(result => {
    if (result) console.log('[Startup] Round generation:', result);
  }).catch(err =>
    console.error('[Startup] generateUpcomingRounds failed:', err.message)
  );

  // Daily stats update — every day at 04:00 AM
  // Updates fantasy_ppg and season averages for all players
  cron.schedule('0 4 * * *', async () => {
    console.log('[Cron] Daily stats update starting...');
    try {
      await runStatsSeed(SEASON);
      await recalcFantasyPpg(SEASON);
      console.log('[Cron] Daily stats update complete');
    } catch (err) {
      console.error('[Cron] Daily stats update failed:', err.message);
    }
  });

  console.log('[Cron] Daily stats update scheduled at 04:00 AM');

  // Auto-generate upcoming rounds — every day at 03:00 AM
  cron.schedule('0 3 * * *', async () => {
    console.log('[Cron] Round generation starting...');
    try {
      const result = await generateUpcomingRounds();
      console.log('[Cron] Round generation complete:', result);
    } catch (err) {
      console.error('[Cron] Round generation failed:', err.message);
    }
  });

  console.log('[Cron] Round generation scheduled at 03:00 AM');
});
