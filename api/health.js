// GET /api/health — public status for the frontend pill. Never leaks secrets.
const { configuredProviders } = require('./_lib/providers');

module.exports = (req, res) => {
  const pool = configuredProviders();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    ok: true,
    service: 'FF Like India',
    region: 'IND',
    poolOnline: pool.length > 0,
    providersConfigured: pool.length,
    providers: pool.map((p) => p.name),
    time: new Date().toISOString(),
  });
};
