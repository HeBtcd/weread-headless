export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class WereadError extends Error {
  constructor(code, message, { status = undefined, details = undefined } = {}) {
    super(message || code);
    this.name = 'WereadError';
    this.code = code;
    this.status = status;
    this.details = details;
  }

  toJSON() {
    return {
      ok: false,
      code: this.code,
      message: this.message,
      ...(this.status !== undefined ? { status: this.status } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}
