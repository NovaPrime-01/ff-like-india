// GET /api/health — public status for the frontend pill. Never leaks secrets.
const { configuredProviders, FALLBACK_NODES } = require('./_lib/providers');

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
    fallbackNodes: FALLBACK_NODES.length,
    time: new Date().toISOString(),
  });
};
