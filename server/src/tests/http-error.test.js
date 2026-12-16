const { serverError } = require('../utils/http-error');

describe('serverError', () => {
  let res;
  let consoleSpy;

  beforeEach(() => {
    res = {
      statusCode: null,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(data) { this.body = data; return this; },
    };
    consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  test('returns 500 status', () => {
    serverError(res, new Error('DB connection failed'), 'Test');
    expect(res.statusCode).toBe(500);
  });

  test('returns generic message — never leaks real error', () => {
    serverError(res, new Error('password hash mismatch at row 42'), 'Auth');
    expect(res.body.error).toBe('Something went wrong. Please try again.');
    expect(JSON.stringify(res.body)).not.toContain('password');
    expect(JSON.stringify(res.body)).not.toContain('hash');
    expect(JSON.stringify(res.body)).not.toContain('row 42');
  });

  test('logs real error with context to console', () => {
    serverError(res, new Error('ECONNREFUSED'), 'Supabase');
    expect(consoleSpy).toHaveBeenCalledWith('[Supabase]', 'ECONNREFUSED');
  });

  test('handles error without message property', () => {
    serverError(res, 'raw string error', 'API');
    expect(res.statusCode).toBe(500);
    expect(consoleSpy).toHaveBeenCalledWith('[API]', 'raw string error');
  });

  test('handles null/undefined error', () => {
    serverError(res, null, 'API');
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toBe('Something went wrong. Please try again.');
  });

  test('uses default context when not provided', () => {
    serverError(res, new Error('test'));
    expect(consoleSpy).toHaveBeenCalledWith('[API]', 'test');
  });
});
