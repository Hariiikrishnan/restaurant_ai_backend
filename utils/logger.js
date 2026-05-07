/**
 * utils/logger.js
 *
 * Structured JSON logger built on winston.
 * All modules import this — no console.log allowed in production code.
 *
 * Log levels: error | warn | info | debug
 */

'use strict';

const { createLogger, format, transports } = require('winston');

// Safely read env without importing config/env.js to avoid circular deps
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const NODE_ENV = process.env.NODE_ENV || 'development';

const { combine, timestamp, errors, json, colorize, printf } = format;

// Human-readable format for development
const devFormat = combine(
  colorize(),
  timestamp({ format: 'HH:mm:ss' }),
  errors({ stack: true }),
  printf(({ level, message, timestamp: ts, stack, ...meta }) => {
    let line = `${ts} [${level}] ${message}`;
    if (Object.keys(meta).length) line += ` ${JSON.stringify(meta)}`;
    if (stack) line += `\n${stack}`;
    return line;
  })
);

// Structured JSON format for production (ingested by log aggregators)
const prodFormat = combine(
  timestamp(),
  errors({ stack: true }),
  json()
);

const logger = createLogger({
  level: LOG_LEVEL,
  format: NODE_ENV === 'production' ? prodFormat : devFormat,
  defaultMeta: { service: 'review-automation' },
  transports: [
    new transports.Console(),
    // Add file/cloud transports here for production:
    // new transports.File({ filename: 'logs/error.log', level: 'error' }),
  ],
  exitOnError: false,
});

module.exports = logger;
