// Generic 500 handler — logs the real error server-side,
// returns a generic message so internal details never reach the client.
function serverError(res, err, context = 'API') {
  console.error(`[${context}]`, err?.message || err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

module.exports = { serverError };
